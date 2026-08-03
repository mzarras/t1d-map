/**
 * Build step: load runs + glucose from the configured source adapters, join
 * glucose onto each GPS track by time, aggregate, and bake the static GeoJSON
 * the site reads from public/data/.
 *
 *   npm run build:data
 *
 * Sources are chosen in mapsite.config.ts (or mapsite.config.local.ts, which
 * is gitignored — use it for private sources like a personal API). This file is
 * completely source-agnostic; see scripts/sources/types.ts for the contract.
 */

import 'dotenv/config';
import { writeFile, mkdir } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  interpolateGlucoseOntoSamples,
  buildPolylineSegments,
  type InterpolatedSample,
  type WorkoutSample,
} from './lib/glucoseMapInterpolation';
import {
  METERS_PER_MILE, r5, binKey, haversineMeters, sampleSlopes, pickSpots, geocode, sleep,
  type BinStat, type Spot,
} from './lib/aggregate';
import type { MapsiteConfig, Run, GlucoseReading, RunSource, GlucoseSource } from './sources/types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'public/data');
// Where step 8 writes. Module-level (rather than threaded through every writer)
// so writeFeatures() can see it; buildData() sets it once per invocation, which
// is what lets the daily-refresh Lambda bake into its own scratch directory.
let OUT_DIR = DEFAULT_OUT_DIR;
const HEATMAP_SAMPLE_STRIDE = 3;
const WINDOW_MS = 2 * 60 * 60 * 1000; // glucose ±2h around each run

// Physiologically plausible CGM range. Anything outside is a sensor artefact or
// a unit-conversion mistake upstream, and would drag every average with it.
const GLUCOSE_MIN = 20;
const GLUCOSE_MAX = 600;

// A GPS sample stands for the time since the previous one, so stats are
// weighted by seconds-on-the-road rather than by sample count (otherwise a
// 1s-cadence watch outvotes a 10s-cadence one 10× over the same stretch).
// Capped so a pause or a dropout can't let one sample dominate.
const MAX_SAMPLE_WEIGHT_S = 30;

// CloudFront silently stops compressing a response once it passes 10,000,000
// bytes, so a baked collection that drifts over that line goes from ~1MB gzip
// to the full raw payload for every visitor. Each collection is capped below
// that with room to spare; growth costs resolution, never compression.
const MAX_GLUCOSE_POINTS_BYTES = 8_500_000;

type Feature = { type: 'Feature'; geometry: any; properties: Record<string, unknown> };
const featureCollection = (features: Feature[]) => ({ type: 'FeatureCollection' as const, features });

/** `keep` of `features`, spread evenly across the array and kept in order. */
const thin = (features: Feature[], keep: number) =>
  features.filter((_, i) => Math.floor((i * keep) / features.length) < Math.floor(((i + 1) * keep) / features.length));

/**
 * Serialize a FeatureCollection and write it, thinning first if it would blow
 * past `maxBytes`. The stride is chosen from the overshoot rather than by
 * halving, so a file 5% too big loses ~5% of its points; the loop repeats if
 * the estimate lands short. No randomness — the same input bakes the same file.
 * Returns how many features actually got written.
 */
async function writeFeatures(file: string, features: Feature[], maxBytes = MAX_GLUCOSE_POINTS_BYTES): Promise<number> {
  let kept = features;
  let json = JSON.stringify(featureCollection(kept));
  while (Buffer.byteLength(json) > maxBytes && kept.length > 1) {
    // 0.98 leaves headroom for the collection's fixed overhead and for
    // features being unequal in size, so this usually converges in one pass.
    const target = Math.max(1, Math.floor((kept.length * maxBytes * 0.98) / Buffer.byteLength(json)));
    kept = thin(features, target);
    json = JSON.stringify(featureCollection(kept));
  }
  if (kept.length < features.length) {
    console.warn(
      `  ! ${file} over the ${(maxBytes / 1e6).toFixed(1)}MB compression ceiling — ` +
      `thinned to ${kept.length} of ${features.length} features (${(Buffer.byteLength(json) / 1e6).toFixed(1)}MB)`,
    );
  }
  await writeFile(resolve(OUT_DIR, file), json);
  return kept.length;
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

function validateConfig(cfg: unknown, name: string): MapsiteConfig {
  const hint = `See mapsite.config.ts for the expected shape.`;
  if (cfg == null || typeof cfg !== 'object') {
    throw new Error(`${name}: default export is ${cfg === undefined ? 'undefined' : String(cfg)}, expected a config object. ${hint}`);
  }
  const c = cfg as Partial<MapsiteConfig>;
  for (const field of ['runs', 'glucose'] as const) {
    if (!Array.isArray(c[field])) {
      throw new Error(`${name}: config.${field} must be an array of source adapters (got ${typeof c[field]}). ${hint}`);
    }
  }
  const badRun = (c.runs as RunSource[]).findIndex((s) => !s || typeof s.loadRuns !== 'function');
  if (badRun >= 0) throw new Error(`${name}: config.runs[${badRun}] is not a run source — it has no loadRuns(). ${hint}`);
  const badGlucose = (c.glucose as GlucoseSource[]).findIndex((s) => !s || typeof s.loadGlucose !== 'function');
  if (badGlucose >= 0) throw new Error(`${name}: config.glucose[${badGlucose}] is not a glucose source — it has no loadGlucose(). ${hint}`);
  return cfg as MapsiteConfig;
}

async function loadConfig(): Promise<MapsiteConfig> {
  for (const name of ['mapsite.config.local.ts', 'mapsite.config.ts']) {
    const p = resolve(ROOT, name);
    if (!existsSync(p)) continue;
    console.log(`  config: ${name}`);
    const mod = (await import(pathToFileURL(p).href)) as Record<string, unknown>;
    if (mod.default === undefined) {
      const named = Object.keys(mod).filter((k) => k !== 'default');
      throw new Error(
        `${name} has no default export.` +
        (named.length ? ` It exports: ${named.join(', ')}.` : '') +
        ` Add \`export default config;\` — the build reads the default export only.`,
      );
    }
    return validateConfig(mod.default, name);
  }
  throw new Error('No mapsite.config.ts found at project root');
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/**
 * Run every source, keeping the failures from taking the build down with them.
 * A flaky Nightscout site should cost you its readings, not your whole map.
 */
async function loadFrom<S extends { name: string }, T>(
  sources: S[],
  kind: string,
  load: (s: S) => Promise<T[]>,
): Promise<{ items: T[]; failed: number }> {
  const results = await Promise.all(
    sources.map(async (s) => {
      try {
        return { items: await load(s), ok: true };
      } catch (err) {
        console.warn(`  ! ${kind} source "${s.name}" failed: ${(err as Error).message}`);
        console.warn(`  ! continuing without it — it contributes 0 ${kind} readings`);
        return { items: [] as T[], ok: false };
      }
    }),
  );
  return { items: results.flatMap((r) => r.items), failed: results.filter((r) => !r.ok).length };
}

/** Drop unusable samples, sort by time, and make startTime consistent with them. */
function normalizeRun(run: Run): Run | null {
  const timed = run.samples
    .filter((s) => s && Number.isFinite(s.lat) && Number.isFinite(s.lng))
    .map((s) => ({ s, ms: new Date(s.time).getTime() }))
    .filter((x) => Number.isFinite(x.ms))
    .sort((a, b) => a.ms - b.ms);
  if (timed.length < 2) return null;

  const samples = timed.map((x) => x.s);
  const declared = new Date(run.startTime).getTime();
  // startTime is the base the interpolator measures offsets from; it must not
  // sit after the first sample.
  const startTime = Number.isFinite(declared) && declared <= timed[0].ms ? run.startTime : samples[0].time;
  return { ...run, startTime, samples };
}

/** Index of the first element with ms >= target. */
function lowerBoundMs(arr: { ms: number }[], target: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].ms < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Seconds of run time each sample stands for, capped at MAX_SAMPLE_WEIGHT_S. */
function sampleWeights(samples: InterpolatedSample[]): number[] {
  const n = samples.length;
  const w = new Array<number>(n).fill(0);
  if (n === 0) return w;
  for (let i = 0; i < n; i++) {
    // The first sample borrows the following interval so it isn't weightless.
    const dtMs = i > 0
      ? samples[i].absoluteTimeMs - samples[i - 1].absoluteTimeMs
      : (n > 1 ? samples[1].absoluteTimeMs - samples[0].absoluteTimeMs : 1000);
    if (!Number.isFinite(dtMs) || dtMs <= 0) { w[i] = 0; continue; }
    w[i] = Math.min(dtMs / 1000, MAX_SAMPLE_WEIGHT_S);
  }
  return w;
}

// ---------------------------------------------------------------------------

export interface BuildOptions {
  /** Sources to build from. Omit to load mapsite.config[.local].ts from the repo root. */
  config?: MapsiteConfig;
  /** Directory the baked files land in. Defaults to public/data/. */
  outDir?: string;
}

export async function buildData(options: BuildOptions = {}) {
  console.log('▸ mapsite build');
  OUT_DIR = options.outDir ?? DEFAULT_OUT_DIR;
  const config = options.config ?? (await loadConfig());

  // 1. Load runs from every run source, then normalize: samples sorted by time,
  //    runs sorted by start. Nothing downstream re-sorts.
  const loadedRuns = await loadFrom(config.runs, 'run', (s) => s.loadRuns());
  const runs: Run[] = loadedRuns.items
    .map(normalizeRun)
    .filter((r): r is Run => r != null)
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  if (runs.length === 0) throw new Error('No runs with GPS found from the configured sources.');

  // 2. Loaded date span → glucose query range (± window).
  let minStart = Infinity;
  let maxEnd = -Infinity;
  for (const run of runs) {
    minStart = Math.min(minStart, new Date(run.startTime).getTime());
    maxEnd = Math.max(maxEnd, new Date(run.samples[run.samples.length - 1].time).getTime());
  }
  const range = { start: new Date(minStart - WINDOW_MS), end: new Date(maxEnd + WINDOW_MS) };

  // 3. Load + sort glucose from every glucose source.
  const loadedGlucose = await loadFrom(config.glucose, 'glucose', (s) => s.loadGlucose(range));
  let implausible = 0;
  const glucose: (GlucoseReading & { ms: number })[] = loadedGlucose.items
    .filter((r) => {
      if (!r || !r.time || !Number.isFinite(r.value)) return false;
      if (r.value < GLUCOSE_MIN || r.value > GLUCOSE_MAX) { implausible++; return false; }
      return true;
    })
    .map((r) => ({ ...r, ms: new Date(r.time).getTime() }))
    .filter((r) => Number.isFinite(r.ms))
    .sort((a, b) => a.ms - b.ms);
  if (implausible > 0) {
    console.warn(`  ! dropped ${implausible} glucose readings outside ${GLUCOSE_MIN}–${GLUCOSE_MAX} mg/dL`);
  }
  if (glucose.length === 0) {
    console.warn('  ! no glucose readings loaded — the map will render routes with no color');
  }
  const failedSources = loadedRuns.failed + loadedGlucose.failed;
  console.log(
    `  loaded ${runs.length} runs, ${glucose.length} glucose readings` +
    (failedSources ? ` (${failedSources} source${failedSources === 1 ? '' : 's'} failed — see warnings above)` : ''),
  );

  // 4. Per-run: join glucose, color by zone, accumulate effect bins + heatmap points.
  const lineFeatures: Feature[] = [];
  const pointFeatures: Feature[] = [];
  const bins = new Map<string, BinStat>();
  const runProcessed: { pts: { lng: number; lat: number; bin: string }[] }[] = [];
  let totalMeters = 0;
  let withGlucose = 0;
  let contributingRuns = 0;
  // Time-weighted global glucose accumulators (seconds as the weight).
  let statW = 0;
  let statSumG = 0;
  let statInRangeW = 0;

  for (const run of runs) {
    const startMs = new Date(run.startTime).getTime();
    const endMs = new Date(run.samples[run.samples.length - 1].time).getTime();
    const samples: WorkoutSample[] = run.samples.map((s) => ({
      t: (new Date(s.time).getTime() - startMs) / 1000,
      lat: s.lat,
      lng: s.lng,
    }));

    // Glucose within this run's window, in the shape the interpolator expects.
    // `glucose` is sorted, so binary-search the start instead of rescanning it all.
    const from = lowerBoundMs(glucose, startMs - WINDOW_MS);
    const until = endMs + WINDOW_MS;
    const windowGlucose: { timestamp: string; glucoseValue: number }[] = [];
    for (let i = from; i < glucose.length && glucose[i].ms <= until; i++) {
      windowGlucose.push({ timestamp: glucose[i].time, glucoseValue: glucose[i].value });
    }

    const interpolated = interpolateGlucoseOntoSamples(samples, windowGlucose, run.startTime);
    const segments = buildPolylineSegments(interpolated);
    if (segments.length === 0) continue;
    contributingRuns++;

    const weights = sampleWeights(interpolated);

    const dateLabel = run.startTime.slice(0, 10);
    for (const seg of segments) {
      if (seg.coordinates.length < 2) continue;
      lineFeatures.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: seg.coordinates.map((c) => [r5(c.longitude), r5(c.latitude)]) },
        properties: { zone: seg.zone ?? 'null', runId: run.id, date: dateLabel },
      });
    }

    // Heatmap points are a visual sample of the track (strided to keep the file
    // small); the headline stats below are computed from every sample instead.
    for (let s = 0; s < interpolated.length; s += HEATMAP_SAMPLE_STRIDE) {
      const sample = interpolated[s];
      if (sample.glucoseValue == null || sample.lat == null || sample.lng == null) continue;
      pointFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [r5(sample.lng), r5(sample.lat)] },
        properties: { glucose: Math.round(sample.glucoseValue) },
      });
    }

    const slopes = sampleSlopes(interpolated);
    let cumMeters = 0;
    const runPts: { lng: number; lat: number; bin: string }[] = [];
    for (let s = 0; s < interpolated.length; s++) {
      const cur = interpolated[s];
      if (cur.lat == null || cur.lng == null) continue;
      const prev = interpolated[s - 1];
      if (s > 0 && prev.lat != null && prev.lng != null) {
        cumMeters += haversineMeters(prev.lng!, prev.lat!, cur.lng, cur.lat);
      }
      const w = weights[s];
      const key = binKey(cur.lat, cur.lng);
      let b = bins.get(key);
      if (!b) {
        b = { key, lat: cur.lat, lng: cur.lng, runs: new Set(), wG: 0, sumG: 0, inRangeW: 0, wS: 0, sumS: 0, wMile: 0, sumMile: 0 };
        bins.set(key, b);
      }
      b.runs.add(run.id);
      b.wMile += w;
      b.sumMile += w * (cumMeters / METERS_PER_MILE);
      if (cur.glucoseValue != null) {
        b.wG += w;
        b.sumG += w * cur.glucoseValue;
        const inRange = cur.glucoseValue >= 70 && cur.glucoseValue <= 180;
        if (inRange) b.inRangeW += w;
        statW += w;
        statSumG += w * cur.glucoseValue;
        if (inRange) statInRangeW += w;
      }
      if (slopes[s] != null) { b.wS += w; b.sumS += w * slopes[s]!; }
      runPts.push({ lng: cur.lng, lat: cur.lat, bin: key });
    }
    runProcessed.push({ pts: runPts });

    totalMeters += cumMeters;
    if (interpolated.some((s) => s.glucoseValue != null)) withGlucose++;
  }

  const skippedRuns = runs.length - contributingRuns;

  // 5. Aggregate stats (time-weighted, so cadence differences don't skew them).
  const avgGlucose = statW ? Math.round(statSumG / statW) : 0;
  const timeInRange = statW ? Math.round((statInRangeW / statW) * 100) : 0;
  const stats = {
    runCount: contributingRuns,
    totalMiles: +(totalMeters / METERS_PER_MILE).toFixed(1),
    avgGlucose,
    timeInRange,
    glucosePoints: pointFeatures.length,
    dateRange: { start: new Date(minStart).toISOString().slice(0, 10), end: new Date(maxEnd).toISOString().slice(0, 10) },
    generatedAt: new Date().toISOString(),
  };

  // 6. Glucose-effect network: each ~33m cell drawn once with its cross-run
  //    aggregates. Each cell's line reaches one point into the next cell so
  //    adjacent cells share a boundary vertex and the network draws unbroken —
  //    same overlap trick buildPolylineSegments uses for the zone segments.
  const effectFeatures: Feature[] = [];
  const emitted = new Set<string>();
  const xy = (p: { lng: number; lat: number }): [number, number] => [r5(p.lng), r5(p.lat)];

  for (const rp of runProcessed) {
    const pts = rp.pts;
    let i = 0;
    while (i < pts.length) {
      const key = pts[i].bin;
      let j = i;
      while (j + 1 < pts.length && pts[j + 1].bin === key) j++;

      if (!emitted.has(key)) {
        const coords: [number, number][] = [];
        for (let k = i; k <= j; k++) coords.push(xy(pts[k]));
        if (j + 1 < pts.length) {
          coords.push(xy(pts[j + 1])); // share the boundary with the next cell
        } else if (coords.length < 2 && i > 0) {
          // Last cell of the run with a single point: borrow the point behind
          // it so the cell still renders (and still shares a boundary).
          coords.unshift(xy(pts[i - 1]));
        }
        if (coords.length >= 2) {
          const b = bins.get(key)!;
          effectFeatures.push({
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: coords },
            properties: {
              effect: b.wS ? +(b.sumS / b.wS).toFixed(2) : null,
              level: b.wG ? Math.round(b.sumG / b.wG) : null,
              tir: b.wG ? Math.round((b.inRangeW / b.wG) * 100) : null,
              passes: b.runs.size,
              mileIn: b.wMile ? +(b.sumMile / b.wMile).toFixed(1) : 0,
            },
          });
          emitted.add(key);
        }
      }
      i = j + 1;
    }
  }
  const confidentBins = [...bins.values()].filter((b) => b.runs.size >= 3).length;

  // 7. Rank notable spots (cells run ≥4×) for the best/worst cards. Only cells
  //    that actually got drawn are eligible — a card must point at a road the
  //    map renders.
  const candidates: Spot[] = [...bins.values()]
    .filter((b) => emitted.has(b.key) && b.runs.size >= 4 && b.wG > 0)
    .map((b) => ({
      lat: r5(b.lat),
      lng: r5(b.lng),
      tir: Math.round((b.inRangeW / b.wG) * 100),
      level: Math.round(b.sumG / b.wG),
      effect: b.wS ? +(b.sumS / b.wS).toFixed(2) : 0,
      passes: b.runs.size,
      mileIn: b.wMile ? +(b.sumMile / b.wMile).toFixed(1) : 0,
    }));
  // Time-in-range decides; passes/effect only break ties, so a heavily-run cell
  // can't outrank a genuinely better one on volume alone.
  const tiebreak = (n: number) => Math.min(Math.max(Math.round(n), 0), 99);
  const best = pickSpots(candidates, (s) => s.tir * 10000 + tiebreak(s.passes), 3, []);
  const watch = pickSpots(candidates, (s) => (100 - s.tir) * 10000 + tiebreak(Math.abs(s.effect) * 10), 3, best);

  if (config.geocodeSpots !== false) {
    for (const s of [...best, ...watch]) {
      s.name = await geocode(s.lat, s.lng);
      await sleep(1100); // Nominatim asks for ≤1 req/sec
    }
  }
  const geocoded = [...best, ...watch].filter((s) => s.name).length;

  // 8. Write.
  await mkdir(OUT_DIR, { recursive: true });
  await writeFeatures('runs.geojson', lineFeatures);
  const writtenPoints = await writeFeatures('glucose-points.geojson', pointFeatures);
  await writeFeatures('effect.geojson', effectFeatures);
  // stats reports what shipped, not what was computed before any thinning.
  stats.glucosePoints = writtenPoints;
  await writeFile(resolve(OUT_DIR, 'spots.json'), JSON.stringify({ best, watch }, null, 2));
  await writeFile(resolve(OUT_DIR, 'stats.json'), JSON.stringify(stats, null, 2));

  console.log('');
  console.log(
    `  ✓ ${contributingRuns} runs (${withGlucose} with glucose), ${lineFeatures.length} colored segments` +
    (skippedRuns ? ` · ${skippedRuns} run${skippedRuns === 1 ? '' : 's'} skipped (no usable track)` : ''),
  );
  console.log(`  ✓ ${writtenPoints} glucose points, ${effectFeatures.length} effect cells (${confidentBins} run ≥3×)`);
  console.log(`  ✓ ${best.length} best + ${watch.length} watch spots (${geocoded} named)`);
  console.log(`  ✓ ${stats.totalMiles} mi · avg ${avgGlucose} mg/dL · ${timeInRange}% in range`);
  console.log(`  ✓ wrote ${OUT_DIR}/`);
  return stats;
}

// CLI entry (`npm run build:data`). Guarded so that importing this module —
// which is what the daily-refresh Lambda in infra/lambda does, to call
// buildData() with its own config and output directory — doesn't kick off a
// second build as a side effect.
function entryUrl(): string {
  // realpath so a symlinked bin (npm/npx) still compares equal; it throws if
  // argv[1] isn't a real path, which is a "not the CLI" answer, not an error.
  try {
    return process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : '';
  } catch {
    return '';
  }
}

// The second test matters: a bundler rewrites this module's import.meta.url to
// the bundle's own, so running any bundle that merely *contains* this file
// would otherwise satisfy the first test and kick off a stray build.
const entry = entryUrl();
if (import.meta.url === entry && /\/build\.tsx?$/.test(entry)) {
  buildData().catch((err) => {
    console.error('\n✗ Build failed:', err.message);
    process.exit(1);
  });
}

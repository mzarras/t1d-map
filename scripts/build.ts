/**
 * Build step: load runs + glucose from the configured source adapters, join
 * them by time, and bake public/data/runs.json for the site.
 *
 *   npm run build:data
 *
 * Sources are chosen in mapsite.config.ts (or mapsite.config.local.ts, which is
 * gitignored). See scripts/sources/types.ts for the contract.
 */

import 'dotenv/config';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { buildTrack, fuelFor, packData, sunAt, type RunRecord, type SiteData } from './lib/track';
import { cluster, groupRoutes, hideEnds, placeName, weatherFor, type Cache, type Weather } from './lib/enrich';
import { METERS_PER_MILE } from './lib/aggregate';
import type { MapsiteConfig, Run, GlucoseReading, RunSource, GlucoseSource } from './sources/types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'public/data');
const WINDOW_MS = 2 * 60 * 60 * 1000; // glucose ±2h around each run

// Physiologically plausible CGM range. Anything outside is a sensor artefact or
// a unit-conversion mistake upstream, and would drag every average with it.
const GLUCOSE_MIN = 20;
const GLUCOSE_MAX = 600;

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

// ---------------------------------------------------------------------------

export interface BuildOptions {
  /** Sources to build from. Omit to load mapsite.config[.local].ts from the repo root. */
  config?: MapsiteConfig;
  /** Directory the baked files land in. Defaults to public/data/. */
  outDir?: string;
  /** Place names and weather already looked up. Defaults to data-in/enrich-cache.json. */
  cacheFile?: string;
}

export async function buildData(options: BuildOptions = {}) {
  console.log('▸ mapsite build');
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

  // 4. Join glucose onto each run. A run with no CGM coverage still counts:
  //    totals should match the watch.
  const { items: treatmentsRaw } = await loadFrom(config.treatments ?? [], 'treatment', (t) => t.loadTreatments(range));
  const treatments = treatmentsRaw
    .map((t) => ({ ...t, ms: Date.parse(t.time) }))
    .filter((t) => Number.isFinite(t.ms))
    .sort((a, b) => a.ms - b.ms);
  const loggingSince = treatments[0]?.ms ?? Infinity;

  const ms = (r: Run) => Date.parse(r.startTime);
  const endMs = (r: Run) => Date.parse(r.samples[r.samples.length - 1].time);
  const tracks = runs.map((r) => {
    const near: typeof glucose = [];
    for (let i = lowerBoundMs(glucose, ms(r) - WINDOW_MS); i < glucose.length && glucose[i].ms <= endMs(r) + WINDOW_MS; i++) near.push(glucose[i]);
    return buildTrack(r, near);
  });

  // 5. Context across runs. Order matters: routes are matched on the full
  //    traces, and only then is anything near home blanked out.
  const cacheFile = options.cacheFile ?? resolve(ROOT, 'data-in/enrich-cache.json');
  const cache: Cache = existsSync(cacheFile) ? JSON.parse(await readFile(cacheFile, 'utf8')) : {};
  const starts = runs.map((r) => r.samples[0]);
  const place = cluster(starts, 40_000);
  const routes = groupRoutes(tracks);
  const zones = hideEnds(tracks, config.hideHomeM ?? 300);

  const names = config.geocodeSpots !== false;
  const places: SiteData['places'] = [];
  const weather: (Weather | null)[] = [];
  for (const [p, c] of place.centers.entries()) {
    const here = runs.filter((_, i) => place.of[i] === p);
    places.push({ name: (names && (await placeName(c, 10, cache))) || `Place ${p + 1}` });
    const day = (t: number, off: number) => new Date(Math.min(t + off, Date.now())).toISOString().slice(0, 10);
    weather.push(config.weather === false ? null : await weatherFor(c, day(ms(here[0]), -864e5), day(endMs(here[here.length - 1]), 864e5), cache));
  }
  const routeInfo: SiteData['routes'] = [];
  for (const g of routes.members) {
    const t = tracks[g[0]];
    // Name it after wherever it gets furthest from the start.
    const s = starts[g[0]];
    let far = 0;
    let at = -1;
    t.lng.forEach((x, i) => { if (x == null) return; const d = Math.hypot(x - s.lng, t.lat[i]! - s.lat); if (d > far) { far = d; at = i; } });
    const miles = +(g.reduce((sum, i) => sum + tracks[i].mi.at(-1)!, 0) / g.length).toFixed(1);
    const via = names && at >= 0 ? await placeName({ lng: t.lng[at]!, lat: t.lat[at]! }, 17, cache) : null;
    routeInfo.push({ name: via ? `${miles} mi via ${via.replace(/ (Northeast|Northwest|Southeast|Southwest)$/, '')}` : `${miles} mi route`, miles });
  }
  await writeFile(cacheFile, JSON.stringify(cache)).catch(() => {}); // a cache is optional

  // 6. Assemble.
  const records: RunRecord[] = runs.map((r, i) => {
    const wx = weather[place.of[i]];
    const tz = wx?.timezone;
    // Without a known zone, solar time is close enough for a date and an hour.
    const local = new Date(tz ? ms(r) : ms(r) + (starts[i].lng / 15) * 36e5);
    const part = (o: Intl.DateTimeFormatOptions, l = 'en-CA') => local.toLocaleString(l, { ...o, timeZone: tz ?? 'UTC' });
    const date = part({ year: 'numeric', month: '2-digit', day: '2-digit' });
    const t = tracks[i];
    return {
      id: i,
      date,
      hour: Number(part({ hour: '2-digit', hourCycle: 'h23' }, 'en-GB')),
      title: r.title,
      miles: +((r.distanceM ?? t.mi.at(-1)! * METERS_PER_MILE) / METERS_PER_MILE).toFixed(3),
      minutes: +((r.movingS ?? (endMs(r) - ms(r)) / 1000) / 60).toFixed(1),
      hr: r.avgHr,
      climbFt: r.ascentM == null ? undefined : Math.round(r.ascentM * 3.28084),
      tempF: wx?.hours[Math.round((ms(r) + endMs(r)) / 2 / 36e5)],
      place: place.of[i],
      route: routes.of[i],
      sun: [...sunAt(ms(r), starts[i].lat, starts[i].lng), ...sunAt(endMs(r), starts[i].lat, starts[i].lng)] as RunRecord['sun'],
      fuel: ms(r) >= loggingSince ? fuelFor(r, treatments) : null,
      track: t,
    };
  });

  // 7. Headline stats, weighted by time so a slow mile counts for more than a fast one.
  let w = 0; let sum = 0; let inRange = 0;
  for (const t of tracks) for (let i = 1; i < t.min.length; i++) {
    const g = t.g[i];
    if (g == null) continue;
    const dt = Math.min(t.min[i] - t.min[i - 1], 0.5);
    w += dt; sum += dt * g; if (g >= 70 && g <= 180) inRange += dt;
  }
  const stats = {
    runCount: records.length,
    totalMiles: +records.reduce((n, r) => n + r.miles, 0).toFixed(1),
    avgGlucose: w ? Math.round(sum / w) : 0,
    timeInRange: w ? Math.round((inRange / w) * 100) : 0,
    dateRange: { start: records[0].date, end: records[records.length - 1].date },
    generatedAt: new Date().toISOString(),
  };

  // 8. Write.
  const outDir = options.outDir ?? DEFAULT_OUT_DIR;
  await mkdir(outDir, { recursive: true });
  const json = JSON.stringify(packData({ generatedAt: stats.generatedAt, places, routes: routeInfo, runs: records }));
  await writeFile(resolve(outDir, 'runs.json'), json);
  await writeFile(resolve(outDir, 'stats.json'), JSON.stringify(stats, null, 2));
  console.log(`  ✓ ${stats.runCount} runs, ${stats.totalMiles} mi · avg ${stats.avgGlucose} mg/dL · ${stats.timeInRange}% in range`);
  console.log(`  ✓ ${places.length} places, ${routeInfo.length} repeated routes, ${zones} shared start zone(s), every start and end hidden`);
  console.log(`  ✓ wrote ${outDir}/runs.json (${(json.length / 1e6).toFixed(2)} MB)`);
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

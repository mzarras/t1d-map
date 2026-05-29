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
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  interpolateGlucoseOntoSamples,
  buildPolylineSegments,
  type WorkoutSample,
} from './lib/glucoseMapInterpolation';
import {
  METERS_PER_MILE, r5, binKey, haversineMeters, sampleSlopes, pickSpots, geocode, sleep,
  type BinStat, type Spot,
} from './lib/aggregate';
import type { MapsiteConfig, Run, GlucoseReading } from './sources/types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT_DIR = resolve(ROOT, 'public/data');
const HEATMAP_SAMPLE_STRIDE = 3;
const WINDOW_MS = 2 * 60 * 60 * 1000; // glucose ±2h around each run

type Feature = { type: 'Feature'; geometry: any; properties: Record<string, unknown> };
const featureCollection = (features: Feature[]) => ({ type: 'FeatureCollection' as const, features });

async function loadConfig(): Promise<MapsiteConfig> {
  for (const name of ['mapsite.config.local.ts', 'mapsite.config.ts']) {
    const p = resolve(ROOT, name);
    if (existsSync(p)) {
      console.log(`  config: ${name}`);
      return (await import(pathToFileURL(p).href)).default as MapsiteConfig;
    }
  }
  throw new Error('No mapsite.config.ts found at project root');
}

async function main() {
  console.log('▸ mapsite build');
  const config = await loadConfig();

  // 1. Load runs from every run source.
  const runs: Run[] = (await Promise.all(config.runs.map((s) => s.loadRuns())))
    .flat()
    .filter((r) => r.samples.length >= 2);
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
  const glucose: (GlucoseReading & { ms: number })[] = (
    await Promise.all(config.glucose.map((s) => s.loadGlucose(range)))
  )
    .flat()
    .filter((r) => r && r.time && Number.isFinite(r.value) && r.value > 0)
    .map((r) => ({ ...r, ms: new Date(r.time).getTime() }))
    .sort((a, b) => a.ms - b.ms);
  console.log(`  loaded ${runs.length} runs, ${glucose.length} glucose readings`);

  // 4. Per-run: join glucose, color by zone, accumulate effect bins + heatmap points.
  const lineFeatures: Feature[] = [];
  const pointFeatures: Feature[] = [];
  const allGlucose: number[] = [];
  const bins = new Map<string, BinStat>();
  const runProcessed: { pts: { lng: number; lat: number; bin: string }[] }[] = [];
  let totalMeters = 0;
  let withGlucose = 0;

  for (const run of runs) {
    const startMs = new Date(run.startTime).getTime();
    const endMs = new Date(run.samples[run.samples.length - 1].time).getTime();
    const samples: WorkoutSample[] = run.samples.map((s) => ({
      t: (new Date(s.time).getTime() - startMs) / 1000,
      lat: s.lat,
      lng: s.lng,
    }));

    // Glucose within this run's window, in the shape the interpolator expects.
    const windowGlucose = glucose
      .filter((g) => g.ms >= startMs - WINDOW_MS && g.ms <= endMs + WINDOW_MS)
      .map((g) => ({ timestamp: g.time, glucoseValue: g.value }));

    const interpolated = interpolateGlucoseOntoSamples(samples, windowGlucose, run.startTime);
    const segments = buildPolylineSegments(interpolated);
    if (segments.length === 0) continue;

    const dateLabel = run.startTime.slice(0, 10);
    for (const seg of segments) {
      if (seg.coordinates.length < 2) continue;
      lineFeatures.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: seg.coordinates.map((c) => [r5(c.longitude), r5(c.latitude)]) },
        properties: { zone: seg.zone ?? 'null', runId: run.id, date: dateLabel },
      });
    }

    for (let s = 0; s < interpolated.length; s += HEATMAP_SAMPLE_STRIDE) {
      const sample = interpolated[s];
      if (sample.glucoseValue == null || sample.lat == null || sample.lng == null) continue;
      allGlucose.push(sample.glucoseValue);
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
      const key = binKey(cur.lat, cur.lng);
      let b = bins.get(key);
      if (!b) {
        b = { lat: cur.lat, lng: cur.lng, runs: new Set(), nG: 0, sumG: 0, inRange: 0, nS: 0, sumS: 0, nMile: 0, sumMile: 0 };
        bins.set(key, b);
      }
      b.runs.add(run.id);
      b.nMile++;
      b.sumMile += cumMeters / METERS_PER_MILE;
      if (cur.glucoseValue != null) {
        b.nG++;
        b.sumG += cur.glucoseValue;
        if (cur.glucoseValue >= 70 && cur.glucoseValue <= 180) b.inRange++;
      }
      if (slopes[s] != null) { b.nS++; b.sumS += slopes[s]!; }
      runPts.push({ lng: cur.lng, lat: cur.lat, bin: key });
    }
    runProcessed.push({ pts: runPts });

    totalMeters += cumMeters;
    if (interpolated.some((s) => s.glucoseValue != null)) withGlucose++;
  }

  // 5. Aggregate stats.
  const avgGlucose = allGlucose.length ? Math.round(allGlucose.reduce((a, b) => a + b, 0) / allGlucose.length) : 0;
  const inRange = allGlucose.filter((v) => v >= 70 && v <= 180).length;
  const timeInRange = allGlucose.length ? Math.round((inRange / allGlucose.length) * 100) : 0;
  const stats = {
    runCount: runs.length,
    totalMiles: +(totalMeters / METERS_PER_MILE).toFixed(1),
    avgGlucose,
    timeInRange,
    glucosePoints: allGlucose.length,
    dateRange: { start: new Date(minStart).toISOString().slice(0, 10), end: new Date(maxEnd).toISOString().slice(0, 10) },
    generatedAt: new Date().toISOString(),
  };

  // 6. Glucose-effect network: each ~33m cell drawn once with its cross-run aggregates.
  const effectFeatures: Feature[] = [];
  const emitted = new Set<string>();
  for (const rp of runProcessed) {
    let curBin: string | null = null;
    let coords: [number, number][] = [];
    const flush = () => {
      if (curBin && !emitted.has(curBin) && coords.length >= 2) {
        const b = bins.get(curBin)!;
        effectFeatures.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: coords },
          properties: {
            effect: b.nS ? +(b.sumS / b.nS).toFixed(2) : null,
            level: b.nG ? Math.round(b.sumG / b.nG) : null,
            tir: b.nG ? Math.round((b.inRange / b.nG) * 100) : null,
            passes: b.runs.size,
            mileIn: b.nMile ? +(b.sumMile / b.nMile).toFixed(1) : 0,
          },
        });
        emitted.add(curBin);
      }
      coords = [];
    };
    for (const p of rp.pts) {
      const c: [number, number] = [r5(p.lng), r5(p.lat)];
      if (p.bin !== curBin) { flush(); curBin = p.bin; coords = [c]; }
      else coords.push(c);
    }
    flush();
  }
  const confidentBins = [...bins.values()].filter((b) => b.runs.size >= 3).length;

  // 7. Rank notable spots (cells run ≥4×) for the best/worst cards.
  const candidates: Spot[] = [...bins.values()]
    .filter((b) => b.runs.size >= 4 && b.nG > 0)
    .map((b) => ({
      lat: r5(b.lat),
      lng: r5(b.lng),
      tir: Math.round((b.inRange / b.nG) * 100),
      level: Math.round(b.sumG / b.nG),
      effect: b.nS ? +(b.sumS / b.nS).toFixed(2) : 0,
      passes: b.runs.size,
      mileIn: b.nMile ? +(b.sumMile / b.nMile).toFixed(1) : 0,
    }));
  const best = pickSpots(candidates, (s) => s.tir * 100 + s.passes, 3, []);
  const watch = pickSpots(candidates, (s) => (100 - s.tir) * 100 + Math.abs(s.effect) * 10, 3, best);

  if (config.geocodeSpots !== false) {
    for (const s of [...best, ...watch]) {
      s.name = await geocode(s.lat, s.lng);
      await sleep(1100); // Nominatim asks for ≤1 req/sec
    }
  }
  const geocoded = [...best, ...watch].filter((s) => s.name).length;

  // 8. Write.
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(resolve(OUT_DIR, 'runs.geojson'), JSON.stringify(featureCollection(lineFeatures)));
  await writeFile(resolve(OUT_DIR, 'glucose-points.geojson'), JSON.stringify(featureCollection(pointFeatures)));
  await writeFile(resolve(OUT_DIR, 'effect.geojson'), JSON.stringify(featureCollection(effectFeatures)));
  await writeFile(resolve(OUT_DIR, 'spots.json'), JSON.stringify({ best, watch }, null, 2));
  await writeFile(resolve(OUT_DIR, 'stats.json'), JSON.stringify(stats, null, 2));

  console.log('');
  console.log(`  ✓ ${runs.length} runs (${withGlucose} with glucose), ${lineFeatures.length} colored segments`);
  console.log(`  ✓ ${pointFeatures.length} glucose points, ${effectFeatures.length} effect cells (${confidentBins} run ≥3×)`);
  console.log(`  ✓ ${best.length} best + ${watch.length} watch spots (${geocoded} named)`);
  console.log(`  ✓ ${stats.totalMiles} mi · avg ${avgGlucose} mg/dL · ${timeInRange}% in range`);
  console.log(`  ✓ wrote ${OUT_DIR}/`);
}

main().catch((err) => {
  console.error('\n✗ Build failed:', err.message);
  process.exit(1);
});

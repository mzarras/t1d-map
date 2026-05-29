/**
 * Synthetic demo data — deterministic, so the project works the moment you
 * clone it (`npm install && npm run build:data && npm run dev`) with no real
 * health data. Generates overlapping running loops near downtown Atlanta with
 * a glucose pattern that has both temporal and spatial structure, so every
 * view (routes, heatmap, glucose effect) has something to show.
 *
 * This is fake data. Swap in real adapters via mapsite.config.ts.
 */

import type { RunSource, GlucoseSource, Run, GlucoseReading } from './types';

// Deterministic PRNG so the committed demo dataset is stable across rebuilds.
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CENTER = { lat: 33.786, lng: -84.3733 };
const LOOPS = [
  { dx: 0.0, dy: 0.0, r: 0.011, k: 0.6 },
  { dx: -0.008, dy: -0.006, r: 0.008, k: 1.2 },
  { dx: 0.006, dy: -0.01, r: 0.009, k: 0.9 },
  { dx: 0.004, dy: 0.008, r: 0.007, k: 1.5 },
];
const RUN_COUNT = 40;
const FIRST_DAY = Date.UTC(2025, 0, 5, 13, 0, 0); // 2025-01-05, morning
const DAY = 86400000;

function buildSampleData(): { runs: Run[]; glucose: GlucoseReading[] } {
  const rand = mulberry32(20260529);
  const runs: Run[] = [];
  const glucose: GlucoseReading[] = [];

  for (let i = 0; i < RUN_COUNT; i++) {
    const loop = LOOPS[i % LOOPS.length];
    const startMs = FIRST_DAY + i * 4 * DAY + Math.floor(rand() * 90) * 60000;
    const durationMin = 38 + Math.floor(rand() * 22);
    const steps = durationMin * 20; // ~3s cadence
    const cx = CENTER.lng + loop.dx + (rand() - 0.5) * 0.001;
    const cy = CENTER.lat + loop.dy + (rand() - 0.5) * 0.001;
    const startGlucose = 120 + Math.floor(rand() * 70); // 120–190 to start
    const drift = -0.5 - rand(); // mg/dL per min, sugar tends to fall while running

    const samples: Run['samples'] = [];
    for (let s = 0; s <= steps; s++) {
      const frac = s / steps;
      const angle = frac * Math.PI * 2;
      const lng = cx + loop.r * Math.cos(angle) * 1.25 + 0.0012 * Math.sin(angle * 3);
      const lat = cy + loop.r * Math.sin(angle) + 0.0009 * Math.cos(angle * 2);
      samples.push({ time: new Date(startMs + (durationMin * 60000 * frac)).toISOString(), lat, lng });
    }
    runs.push({ id: `sample-${i}`, startTime: new Date(startMs).toISOString(), samples });

    // Glucose every 5 min across the run window (±90 min). The spatial term keys
    // off heading so repeated loops build a consistent up/down pattern in space.
    for (let m = -90; m <= durationMin + 90; m += 5) {
      const minsIntoRun = Math.max(0, Math.min(durationMin, m));
      const angle = (minsIntoRun / Math.max(1, durationMin)) * Math.PI * 2;
      const spatial = 28 * Math.sin(angle * 1.5) + 14 * Math.cos(angle * 3);
      const value = Math.round(startGlucose + drift * minsIntoRun + spatial + (rand() - 0.5) * 12);
      glucose.push({ time: new Date(startMs + m * 60000).toISOString(), value: Math.max(55, Math.min(320, value)) });
    }
  }
  return { runs, glucose };
}

let cache: { runs: Run[]; glucose: GlucoseReading[] } | null = null;
const data = () => (cache ??= buildSampleData());

export function sampleRuns(): RunSource {
  return { name: 'sample', loadRuns: async () => data().runs };
}

export function sampleGlucose(): GlucoseSource {
  return { name: 'sample', loadGlucose: async () => data().glucose };
}

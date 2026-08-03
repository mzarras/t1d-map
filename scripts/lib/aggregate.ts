/**
 * Source-agnostic aggregation helpers shared by the build pipeline:
 * spatial binning, distance, glucose rate-of-change, spot ranking, geocoding.
 */

export const METERS_PER_MILE = 1609.34;

// ~1.1m precision — plenty for a city-scale map, and roughly halves file size.
export const r5 = (n: number) => Math.round(n * 1e5) / 1e5;

// Snap a coordinate to a ~33m grid cell so we can aggregate "what happens here"
// across every run that passes through it.
export const BIN_DEG = 0.0003;

/**
 * Longitude step for a grid *row*. Derived from the row's binned latitude (not
 * the point's own latitude) so every point in a row uses the identical step —
 * otherwise the grid shears into slivers and neighbouring points at the same
 * longitude can land in different cells.
 */
export function lngStepForRow(latRow: number): number {
  const rowLat = latRow * BIN_DEG;
  // Guard the poles so cos() never collapses the step to ~0.
  const cos = Math.max(Math.cos((rowLat * Math.PI) / 180), 1e-6);
  return BIN_DEG / cos;
}

export function binKey(lat: number, lng: number): string {
  const latRow = Math.round(lat / BIN_DEG);
  return `${latRow}:${Math.round(lng / lngStepForRow(latRow))}`;
}

/** Centre coordinate of the cell named by `binKey`. Inverse of the above. */
export function binCenter(key: string): { lat: number; lng: number } {
  const [latRow, lngCol] = key.split(':').map(Number);
  return { lat: latRow * BIN_DEG, lng: lngCol * lngStepForRow(latRow) };
}

export function haversineMeters(aLng: number, aLat: number, bLng: number, bLat: number): number {
  const R = 6371000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLng = ((bLng - aLng) * Math.PI) / 180;
  const la1 = (aLat * Math.PI) / 180;
  const la2 = (bLat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Cross-run aggregate for one ~33m grid cell. Every sum is weighted by *time*
 * (seconds of run spent at the sample), not by GPS sample count — otherwise a
 * 1s-cadence watch would outweigh a 10s-cadence one 10× in the same cell.
 */
export interface BinStat {
  key: string;              // binKey that names this cell
  lat: number; lng: number; // representative coordinate (first seen)
  runs: Set<string>;
  wG: number; sumG: number; inRangeW: number; // glucose level + time-in-range
  wS: number; sumS: number;                   // rate-of-change (mg/dL per min)
  wMile: number; sumMile: number;             // distance-into-run when here
}

interface SlopeSample {
  glucoseValue: number | null;
  absoluteTimeMs: number;
}

// A slope is "local" only if the bracketing readings are close in time. Below
// MIN there isn't enough separation to measure; past MAX we'd be averaging
// across a CGM dropout and calling it a local rate-of-change.
const SLOPE_MIN_SPAN_MS = 30_000;      // 30s
const SLOPE_MAX_SPAN_MS = 15 * 60_000; // 15 min
const SLOPE_TARGET_MS = 90_000;        // aim for ~90s on each side

/**
 * Local glucose rate-of-change (mg/dL per minute) at each sample, using a ~90s
 * window on each side. Null where there isn't enough glucose coverage, or where
 * the nearest readings are so far apart that the slope wouldn't be local.
 */
export function sampleSlopes(samps: SlopeSample[]): (number | null)[] {
  const n = samps.length;
  const slopes: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (samps[i].glucoseValue == null) continue;
    const ti = samps[i].absoluteTimeMs;
    let e = i;
    for (let k = i; k >= 0; k--) {
      if (samps[k].glucoseValue != null) { e = k; if (ti - samps[k].absoluteTimeMs >= SLOPE_TARGET_MS) break; }
    }
    let l = i;
    for (let k = i; k < n; k++) {
      if (samps[k].glucoseValue != null) { l = k; if (samps[k].absoluteTimeMs - ti >= SLOPE_TARGET_MS) break; }
    }
    // Reject a bracket that reaches too far back/forward (CGM gap).
    if (ti - samps[e].absoluteTimeMs > SLOPE_MAX_SPAN_MS) continue;
    if (samps[l].absoluteTimeMs - ti > SLOPE_MAX_SPAN_MS) continue;
    const dt = samps[l].absoluteTimeMs - samps[e].absoluteTimeMs;
    if (dt < SLOPE_MIN_SPAN_MS || dt > SLOPE_MAX_SPAN_MS) continue;
    slopes[i] = (samps[l].glucoseValue! - samps[e].glucoseValue!) / (dt / 60000);
  }
  return slopes;
}

export interface Spot {
  lat: number; lng: number;
  tir: number; level: number; effect: number; passes: number; mileIn: number;
  name?: string | null;
}

// Greedy pick the top `n` spots by `score`, skipping any within `minGapM` of an
// already-chosen spot (and of `taken`) so cards aren't five cells on one block.
export function pickSpots(cands: Spot[], score: (s: Spot) => number, n: number, taken: Spot[], minGapM = 250): Spot[] {
  const sorted = [...cands].sort((a, b) => score(b) - score(a));
  const chosen: Spot[] = [];
  for (const s of sorted) {
    if (chosen.length >= n) break;
    const tooClose = [...taken, ...chosen].some((o) => haversineMeters(o.lng, o.lat, s.lng, s.lat) < minGapM);
    if (!tooClose) chosen.push(s);
  }
  return chosen;
}

// Best-effort reverse geocode via OpenStreetMap Nominatim. Never throws; returns
// null on any failure (offline, rate-limited, blocked) so the build still succeeds.
export async function geocode(lat: number, lng: number): Promise<string | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=17`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'mapsite/0.1 (open-source running+glucose map)' },
      // Nominatim is a courtesy service; never let it hang the build.
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { address?: Record<string, string> };
    const a = j.address ?? {};
    return a.road || a.pedestrian || a.path || a.neighbourhood || a.suburb || a.park || null;
  } catch {
    return null;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

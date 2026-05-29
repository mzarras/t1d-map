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

export function binKey(lat: number, lng: number): string {
  const lngStep = BIN_DEG / Math.cos((lat * Math.PI) / 180);
  return `${Math.round(lat / BIN_DEG)}:${Math.round(lng / lngStep)}`;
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

export interface BinStat {
  lat: number; lng: number; // representative coordinate (first seen)
  runs: Set<string>;
  nG: number; sumG: number; inRange: number; // glucose level + time-in-range
  nS: number; sumS: number; // rate-of-change (mg/dL per min)
  nMile: number; sumMile: number; // distance-into-run when here
}

interface SlopeSample {
  glucoseValue: number | null;
  absoluteTimeMs: number;
}

/**
 * Local glucose rate-of-change (mg/dL per minute) at each sample, using a ~90s
 * window on each side. Null where there isn't enough glucose coverage.
 */
export function sampleSlopes(samps: SlopeSample[]): (number | null)[] {
  const n = samps.length;
  const slopes: (number | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (samps[i].glucoseValue == null) continue;
    const ti = samps[i].absoluteTimeMs;
    let e = i;
    for (let k = i; k >= 0; k--) {
      if (samps[k].glucoseValue != null) { e = k; if (ti - samps[k].absoluteTimeMs >= 90000) break; }
    }
    let l = i;
    for (let k = i; k < n; k++) {
      if (samps[k].glucoseValue != null) { l = k; if (samps[k].absoluteTimeMs - ti >= 90000) break; }
    }
    const dt = samps[l].absoluteTimeMs - samps[e].absoluteTimeMs;
    if (dt < 30000) continue;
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
    const res = await fetch(url, { headers: { 'User-Agent': 'mapsite/0.1 (open-source running+glucose map)' } });
    if (!res.ok) return null;
    const j = (await res.json()) as { address?: Record<string, string> };
    const a = j.address ?? {};
    return a.road || a.pedestrian || a.path || a.neighbourhood || a.suburb || a.park || null;
  } catch {
    return null;
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

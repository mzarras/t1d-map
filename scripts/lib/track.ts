/**
 * One run + its glucose → the compact track the site draws. Shared by the build
 * and by the browser's "try your own" path, so both produce the same thing.
 */

import { haversineMeters, METERS_PER_MILE } from './aggregate';
import { interpolateGlucoseOntoSamples } from './glucoseMapInterpolation';
import type { GlucoseReading, Run, Treatment } from '../sources/types';

/** Columns, one entry per ~25 m. A null position is a hidden (near-home) point. */
export interface Track {
  lng: (number | null)[];
  lat: (number | null)[];
  mi: number[];
  min: number[]; // elapsed
  g: (number | null)[];
  hr: (number | null)[];
  alt: (number | null)[];
}

export interface RunRecord {
  id: number;
  date: string; // local, YYYY-MM-DD
  hour: number; // local start hour; deliberately no finer
  title?: string;
  miles: number;
  minutes: number; // moving
  hr?: number;
  climbFt?: number;
  tempF?: number;
  place: number;
  route: number | null;
  /** Sun altitude and azimuth in degrees at the start and the finish. */
  sun: [number, number, number, number];
  /** [minute, grams of carbs, units of insulin]; null when nothing was being logged. */
  fuel: [number, number, number][] | null;
  track: Track;
}

export interface SiteData {
  generatedAt: string;
  places: { name: string }[];
  routes: { name: string; miles: number }[];
  runs: RunRecord[];
}

const STEP_M = 25;
const FUEL_BEFORE_MIN = 120;

export function buildTrack(run: Run, glucose: (GlucoseReading & { ms: number })[]): Track {
  const t0 = Date.parse(run.startTime);
  const s = run.samples;
  const readings = glucose.map((g) => ({ timestamp: g.time, glucoseValue: g.value }));
  const joined = interpolateGlucoseOntoSamples(
    s.map((p) => ({ t: (Date.parse(p.time) - t0) / 1000, lat: p.lat, lng: p.lng })), readings, run.startTime,
  );

  // Cumulative distance: the device's, else measured from the GPS.
  const useDevice = (s.at(-1)?.dist ?? 0) > 0;
  const dist: number[] = [];
  let m = 0;
  for (let i = 0; i < s.length; i++) {
    if (useDevice) m = Math.max(m, s[i].dist ?? m);
    else if (i) m += haversineMeters(s[i - 1].lng, s[i - 1].lat, s[i].lng, s[i].lat);
    dist.push(m);
  }
  const scale = run.distanceM && m > 0 ? run.distanceM / m : 1;

  const out: Track = { lng: [], lat: [], mi: [], min: [], g: [], hr: [], alt: [] };
  let last = -Infinity;
  const push = (i: number) => {
    out.lng.push(+s[i].lng.toFixed(5));
    out.lat.push(+s[i].lat.toFixed(5));
    out.mi.push(+((dist[i] * scale) / METERS_PER_MILE).toFixed(3));
    out.min.push(+(joined[i].t / 60).toFixed(2));
    const g = joined[i].glucoseValue;
    out.g.push(g == null ? null : Math.round(g));
    out.hr.push(s[i].hr ?? null);
    out.alt.push(s[i].alt == null ? null : Math.round(s[i].alt!));
    last = dist[i];
  };
  for (let i = 0; i < s.length; i++) if (dist[i] - last >= STEP_M || i === s.length - 1) push(i);
  return out;
}

export function fuelFor(run: Run, treatments: (Treatment & { ms: number })[]): [number, number, number][] {
  const t0 = Date.parse(run.startTime);
  const end = Date.parse(run.samples.at(-1)!.time);
  return treatments
    .filter((t) => t.ms >= t0 - FUEL_BEFORE_MIN * 60000 && t.ms <= end)
    .map((t) => [Math.round((t.ms - t0) / 60000), t.carbs ?? 0, +(t.insulin ?? 0).toFixed(2)]);
}

/** Sun altitude and azimuth (degrees, azimuth clockwise from north). */
export function sunAt(ms: number, lat: number, lng: number): [number, number] {
  const r = Math.PI / 180;
  const d = ms / 864e5 + 2440587.5 - 2451545;
  const M = (357.529 + 0.98560028 * d) * r;
  const L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(M) + 0.02 * Math.sin(2 * M)) * r;
  const e = 23.439 * r;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const H = (280.46061837 + 360.98564736629 * d + lng) * r - ra;
  const alt = Math.asin(Math.sin(lat * r) * Math.sin(dec) + Math.cos(lat * r) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(lat * r) - Math.sin(lat * r) * Math.cos(H));
  return [Math.round(alt / r), Math.round((az / r + 360) % 360)];
}

// --- wire format: integer deltas per column, about a quarter of plain JSON ---

const SCALE: Record<keyof Track, number> = { lng: 1e5, lat: 1e5, mi: 1e3, min: 100, g: 1, hr: 1, alt: 1 };
type Packed = Record<keyof Track, (number | null)[]>;
export type WireData = Omit<SiteData, 'runs'> & { runs: (Omit<RunRecord, 'track'> & { track: Packed })[] };

const convert = (t: Track | Packed, pack: boolean) => {
  const out = {} as Packed;
  for (const k of Object.keys(SCALE) as (keyof Track)[]) {
    let prev = 0;
    out[k] = (t[k] as (number | null)[]).map((v) => {
      if (v == null) return null;
      if (pack) { const n = Math.round(v * SCALE[k]); const d = n - prev; prev = n; return d; }
      prev += v;
      return prev / SCALE[k];
    });
  }
  return out;
};
export const packData = (d: SiteData): WireData => ({ ...d, runs: d.runs.map((r) => ({ ...r, track: convert(r.track, true) })) });
export const unpackData = (d: WireData): SiteData => ({ ...d, runs: d.runs.map((r) => ({ ...r, track: convert(r.track, false) as Track })) });

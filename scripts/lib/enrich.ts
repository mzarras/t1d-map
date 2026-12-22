/** Context worked out across runs: places, repeated routes, home zones, weather. */

import { geocode, haversineMeters, sleep } from './aggregate';
import type { Track } from './track';

type LL = { lat: number; lng: number };
const apart = (a: LL, b: LL) => haversineMeters(a.lng, a.lat, b.lng, b.lat);

/** Greedy clustering: each point joins the first centre within `m`, else starts one. */
export function cluster(points: LL[], m: number): { of: number[]; centers: LL[] } {
  const centers: LL[] = [];
  const of = points.map((p) => {
    const i = centers.findIndex((c) => apart(c, p) < m);
    return i >= 0 ? i : centers.push(p) - 1;
  });
  return { of, centers };
}

/**
 * Blank out positions near where each run starts and ends, and near any spot
 * that 5+ runs start or end at, whichever run passes it. Circles are nudged off
 * centre, so the middle of one doesn't give away the address it is hiding.
 */
export function hideEnds(tracks: Track[], radiusM: number): number {
  if (!radiusM) return 0;
  const nudge = (c: LL): LL => {
    const a = (Math.abs(Math.sin(c.lat * 9176.3 + c.lng * 3571.7)) * 1e4) % (2 * Math.PI);
    const off = radiusM * 0.35;
    return { lat: c.lat + (off * Math.cos(a)) / 111320, lng: c.lng + (off * Math.sin(a)) / (111320 * Math.cos((c.lat * Math.PI) / 180)) };
  };
  const ends = tracks.map((t) => [0, t.lng.length - 1].map((i) => ({ lng: t.lng[i]!, lat: t.lat[i]! })));
  const { of, centers } = cluster(ends.flat(), 150);
  const shared = centers.filter((_, c) => of.filter((x) => x === c).length >= 5).map(nudge);
  tracks.forEach((t, n) => {
    const zones = [...shared, ...ends[n].map(nudge)];
    for (let i = 0; i < t.lng.length; i++) {
      const p = { lng: t.lng[i]!, lat: t.lat[i]! };
      if (zones.some((z) => apart(z, p) < radiusM)) { t.lng[i] = null; t.lat[i] = null; t.alt[i] = null; }
    }
  });
  return shared.length;
}

/** Group runs that cover the same ground (either direction). Null = run once. */
export function groupRoutes(tracks: Track[]): { of: (number | null)[]; members: number[][] } {
  // Fine cells to describe a run, and their neighbours to forgive GPS drift.
  const cell = (lng: number, lat: number) => [Math.round(lng / 0.0007), Math.round(lat / 0.0006)];
  const sets = tracks.map((t) => {
    const own = new Set<string>();
    const near = new Set<string>();
    t.lng.forEach((x, i) => {
      const [a, b] = cell(x!, t.lat[i]!);
      own.add(`${a}:${b}`);
      for (const da of [-1, 0, 1]) for (const db of [-1, 0, 1]) near.add(`${a + da}:${b + db}`);
    });
    return { own, near, miles: t.mi.at(-1)! };
  });
  const cover = (a: number, b: number) => {
    let n = 0;
    for (const c of sets[a].own) if (sets[b].near.has(c)) n++;
    return n / sets[a].own.size;
  };
  const groups: number[][] = [];
  sets.forEach((s, i) => {
    const g = groups.find(([lead]) =>
      Math.abs(sets[lead].miles - s.miles) < 0.15 * Math.max(s.miles, sets[lead].miles) && cover(i, lead) > 0.85 && cover(lead, i) > 0.85);
    if (g) g.push(i); else groups.push([i]);
  });
  const members = groups.filter((g) => g.length >= 3).sort((a, b) => b.length - a.length);
  return { of: tracks.map((_, i) => { const k = members.findIndex((g) => g.includes(i)); return k < 0 ? null : k; }), members };
}

export type Cache = Record<string, unknown>;

export async function placeName(p: LL, zoom: number, cache: Cache): Promise<string | null> {
  const r = zoom <= 10 ? 2 : 4; // a city lookup needs no more than ~1 km
  const key = `geo:${zoom}:${p.lat.toFixed(r)},${p.lng.toFixed(r)}`;
  if (cache[key] === undefined) {
    const name = await geocode(+p.lat.toFixed(r), +p.lng.toFixed(r), zoom);
    await sleep(1100); // Nominatim asks for ≤1 request a second
    if (name) cache[key] = name;
    return name;
  }
  return cache[key] as string;
}

export interface Weather { timezone: string; hours: Record<string, number> } // UTC hour → °F

export async function weatherFor(p: LL, from: string, to: string, cache: Cache): Promise<Weather | null> {
  const spot = `wx:${p.lat.toFixed(1)},${p.lng.toFixed(1)}:`;
  const key = `${spot}${from}:${to}`;
  if (cache[key]) return cache[key] as Weather;
  // An older answer still has the right time zone, and most of the hours.
  const older = Object.keys(cache).filter((k) => k.startsWith(spot));
  const fallback = older.length ? (cache[older[older.length - 1]] as Weather) : null;
  try {
    const base = `https://historical-forecast-api.open-meteo.com/v1/forecast?latitude=${p.lat.toFixed(1)}&longitude=${p.lng.toFixed(1)}`;
    const res = await fetch(`${base}&start_date=${from}&end_date=${to}&hourly=temperature_2m&temperature_unit=fahrenheit&timeformat=unixtime&timezone=auto`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return fallback;
    const j = (await res.json()) as { timezone: string; hourly: { time: number[]; temperature_2m: (number | null)[] } };
    const hours: Record<string, number> = {};
    j.hourly.time.forEach((t, i) => { const v = j.hourly.temperature_2m[i]; if (v != null) hours[Math.round(t / 3600)] = Math.round(v); });
    const w = { timezone: j.timezone, hours };
    for (const k of older) delete cache[k]; // the range grows daily; keep one
    cache[key] = w;
    return w;
  } catch {
    return fallback;
  }
}

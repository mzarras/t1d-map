import notes from './notes.json';
import { unpackData, type RunRecord, type SiteData, type WireData } from '../scripts/lib/track';

export interface Run extends RunRecord {
  g0: number | null;
  g1: number | null;
  lowAt: number | null; // mile
  inRange: number | null; // %
  pace: number; // minutes per mile
  slug: string; // the date, plus -2 for a second run that day: how links name a run
  race: string | null; // how links name a race
  notes: string | null;
}
/** Hand-written extras in notes.json, keyed by slug. "race": true gives any run a race page. */
interface Note { title?: string; race?: boolean; notes?: string }
export interface Dataset { runs: Run[]; places: SiteData['places']; routes: SiteData['routes'] }

export const INK = { ground: '#10191e', land: '#142027', line: '#26353d', ink: '#e9efec', soft: '#9fb0b3', none: '#52646b' };
export const ZONE = { low2: '#ff86b1', low: '#f0468f', ok: '#3b8f6a', high: '#c5931a', high2: '#f0cf6a' };

export const zone = (g: number | null | undefined) =>
  g == null ? INK.none : g < 55 ? ZONE.low2 : g < 70 ? ZONE.low : g <= 180 ? ZONE.ok : g <= 250 ? ZONE.high : ZONE.high2;

export const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
export const mmss = (min: number) => { const s = Math.round(min * 60); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const longTime = (min: number) => { const m = Math.round(min); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
export const day = (r: { date: string }, o: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric' }) =>
  new Date(`${r.date}T12:00:00`).toLocaleDateString('en-US', o);
export const clock = (h: number) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

/** Glucose change per minute at each point, over about two minutes each side. */
export function slopes(r: Run): (number | null)[] {
  const { min, g } = r.track;
  let a = 0; let b = 0;
  return min.map((t) => {
    while (min[a] < t - 2) a++;
    while (b < min.length - 1 && min[b] < t + 2) b++;
    const dt = min[b] - min[a];
    return g[a] == null || g[b] == null || dt < 1 || dt > 10 ? null : (g[b]! - g[a]!) / dt;
  });
}

const isMarathon = (miles: number) => miles >= 26.1 && miles < 27.6; // a watch always measures a little long

export function toDataset(d: SiteData, own = false): Dataset {
  const perDay = new Map<string, number>(); const races = new Set<string>();
  return {
    places: d.places,
    routes: d.routes,
    runs: d.runs.map((r) => {
      const { g, mi, min } = r.track;
      const read = g.filter((v): v is number => v != null);
      const low = g.findIndex((v) => v != null && v < 70);
      let all = 0; let ok = 0;
      for (let i = 1; i < g.length; i++) {
        if (g[i] == null) continue;
        const dt = Math.min(min[i] - min[i - 1], 0.5);
        all += dt;
        if (g[i]! >= 70 && g[i]! <= 180) ok += dt;
      }
      const n = (perDay.get(r.date) ?? 0) + 1; perDay.set(r.date, n);
      const slug = n > 1 ? `${r.date}-${n}` : r.date;
      const note: Note = own ? {} : ((notes as Record<string, Note>)[slug] ?? {});
      const city = d.places[r.place]?.name;
      const title = note.title ?? r.title ?? (isMarathon(r.miles) ? (city && !/^(Place|Area) \d+$/.test(city) ? `${city} Marathon` : 'Marathon') : undefined);
      let race: string | null = null;
      if (note.race ?? isMarathon(r.miles)) {
        race = `${title ?? `${r.miles.toFixed(1)} miles`} ${r.date.slice(0, 4)}`.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        if (races.has(race)) race += r.date.slice(4);
        races.add(race);
      }
      return {
        ...r, title, slug, race, notes: note.notes ?? null, g0: read[0] ?? null, g1: read.at(-1) ?? null, lowAt: low < 0 ? null : mi[low],
        inRange: all ? Math.round((ok / all) * 100) : null, pace: r.minutes / Math.max(r.miles, 0.01),
      };
    }),
  };
}

export const titleOf = (d: Dataset, r: Run) => {
  if (r.title) return r.title;
  if (r.route != null) return d.routes[r.route].name;
  const n = d.places.map((_, i) => d.runs.filter((q) => q.place === i).length); const home = n.indexOf(Math.max(...n));
  return `${r.miles.toFixed(1)} miles${d.places[r.place] && r.place !== home ? ` in ${d.places[r.place].name}` : ''}`;
};

/** Moving time at each point: the watch's clock with the stops taken out. */
const clocks = new WeakMap<Run, number[]>();
export function clockOf(r: Run): number[] {
  let c = clocks.get(r);
  if (!c) {
    let sum = 0; const { min } = r.track;
    const raw = min.map((t, i) => (sum += i ? Math.min(t - min[i - 1], 0.6) : 0));
    c = raw.map((t) => (t / (sum || 1)) * r.minutes); clocks.set(r, c);
  }
  return c;
}
/** Position in an ascending column, as a fractional index. */
export function indexAt(a: number[], v: number): number {
  let i = 0; let j = a.length - 1;
  while (i < j) { const m = (i + j) >> 1; if (a[m] < v) i = m + 1; else j = m; }
  return i === 0 ? 0 : i - 1 + Math.max(0, Math.min(1, (v - a[i - 1]) / Math.max(1e-6, a[i] - a[i - 1])));
}
export function valueAt(a: number[], f: number): number { const k = Math.floor(f); const n = Math.min(k + 1, a.length - 1); return a[k] + (a[n] - a[k]) * (f - k); }

export interface Split { mile: number; miles: number; minutes: number; pace: number; g: number | null; lo: number | null; hi: number | null; hr: number | null; climb: number; carbs: number; units: number }
export const mean = (a: (number | null)[]) => { const v = a.filter((q): q is number => q != null); return v.length ? v.reduce((s, q) => s + q, 0) / v.length : null; };

export function splitsOf(r: Run): Split[] {
  const { mi, min, g, hr, alt } = r.track; const t = clockOf(r); const out: Split[] = [];
  for (let from = 0, m = 1; from < mi.length - 1; m++) {
    let to = from; while (to < mi.length - 1 && mi[to] < m) to++;
    const miles = mi[to] - mi[from]; const read = g.slice(from, to + 1).filter((v): v is number => v != null);
    let climb = 0; let base: number | null = null; // ignore wobble under 3 m
    for (let i = from; i <= to; i++) { const a = alt[i]; if (a == null) continue; if (base == null || a < base) base = a; else if (a - base >= 3) { climb += a - base; base = a; } }
    const fuel = (r.fuel ?? []).filter(([q]) => q >= 0 && (from === 0 ? q >= 0 : q > min[from]) && q <= min[to]);
    if (miles > 0.05) out.push({
      mile: m, miles, minutes: t[to] - t[from], pace: (t[to] - t[from]) / miles, g: mean(g.slice(from, to + 1)), lo: read.length ? Math.min(...read) : null, hi: read.length ? Math.max(...read) : null,
      hr: mean(hr.slice(from, to + 1)), climb: climb * 3.28084, carbs: fuel.reduce((s, f) => s + f[1], 0), units: fuel.reduce((s, f) => s + f[2], 0),
    });
    from = to;
  }
  return out;
}
/** 3:46:08, for finish times. */
export const hms = (m: number) => { const s = Math.round(m * 60); const h = Math.floor(s / 3600); return h ? `${h}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : mmss(m); };

/** Where the site lives, however deep the address on screen is. */
export const ROOT = typeof location === 'undefined' ? '/' : location.pathname.replace(/(run|race|year)\/[^/]*$/, '').replace(/[^/]*$/, '');

export async function loadSite(): Promise<Dataset> {
  const res = await fetch(`${ROOT}data/runs.json`);
  if (!res.ok || !/json/.test(res.headers.get('content-type') ?? '')) throw new Error((import.meta as { env?: { DEV?: boolean } }).env?.DEV ? 'No run data yet. Run npm run build:data first.' : "The runs couldn't load. Reload to try again.");
  return toDataset(unpackData((await res.json()) as WireData));
}

// --------------------------------------------------------------- filters

export interface Filters {
  dates: string; from: string; to: string; place: string; route: string;
  start: string; time: string; temp: string; pace: string; length: string;
}
export const NO_FILTERS: Filters = { dates: '', from: '', to: '', place: '', route: '', start: '', time: '', temp: '', pace: '', length: '' };

type Range = [value: string, label: string, lo: number, hi: number];
/** Each range is [lo, hi). */
export const RANGES: Record<'start' | 'time' | 'temp' | 'pace' | 'length', { label: string; of: (r: Run) => number | null | undefined; ranges: Range[] }> = {
  start: { label: 'Started at', of: (r) => r.g0, ranges: [['a', 'Under 100', 0, 100], ['b', '100 to 139', 100, 140], ['c', '140 to 180', 140, 181], ['d', 'Over 180', 181, 999]] },
  time: { label: 'Time of day', of: (r) => r.hour, ranges: [['a', 'Before 11 am', 0, 11], ['b', '11 am to 4 pm', 11, 16], ['c', '4 to 7 pm', 16, 19], ['d', 'After 7 pm', 19, 24]] },
  temp: { label: 'Temperature', of: (r) => r.tempF, ranges: [['a', 'Under 45°F', -99, 45], ['b', '45 to 64°F', 45, 65], ['c', '65 to 79°F', 65, 80], ['d', '80°F and up', 80, 199]] },
  pace: { label: 'Pace', of: (r) => r.pace, ranges: [['a', 'Under 8:00', 0, 8], ['b', '8:00 to 8:29', 8, 8.5], ['c', '8:30 to 8:59', 8.5, 9], ['d', '9:00 and up', 9, 99]] },
  length: { label: 'Distance', of: (r) => r.miles, ranges: [['a', 'Under 5 mi', 0, 5], ['b', '5 to 10 mi', 5, 10], ['c', '10 mi and up', 10, 999]] },
};

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function dateSpan(f: Filters): [string, string] {
  if (f.dates === 'custom') return [f.from || '0000', f.to || '9999'];
  if (/^\d{4}$/.test(f.dates)) return [`${f.dates}-01-01`, `${f.dates}-12-31`];
  if (f.dates) { const d = new Date(); d.setDate(d.getDate() - Number(f.dates.slice(1)) + 1); return [iso(d), '9999']; }
  return ['0000', '9999'];
}

export function matches(r: Run, f: Filters): boolean {
  const [from, to] = dateSpan(f);
  if (r.date < from || r.date > to) return false;
  if (f.place && r.place !== Number(f.place)) return false;
  if (f.route && r.route !== Number(f.route)) return false;
  for (const k of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
    if (!f[k]) continue;
    const [, , lo, hi] = RANGES[k].ranges.find(([v]) => v === f[k])!;
    const v = RANGES[k].of(r);
    if (v == null || v < lo || v >= hi) return false;
  }
  return true;
}

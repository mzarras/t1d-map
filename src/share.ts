/** Share cards. Every design draws itself at any progress p, so a still is p = 1 and a video is p from 0 to 1. */
import { INK, ZONE, clock, day, longTime, mean, mmss, splitsOf, zone, type Run } from './data';

export type Style = 'wall' | 'ring' | 'route' | 'miles' | 'lines' | 'routes' | 'wheel' | 'calendar' | 'list';
export type Size = 'post' | 'story' | 'square' | 'wide' | 'link';
export type Back = 'dark' | 'light' | 'photo' | 'clear';
export interface Card { style: Style; size: Size; back: Back; photo: ImageBitmap | null; title: string; facts: string[]; yaw: number | null; runs: Run[]; p: number; spin: number; sub?: string; own?: Fact[]; list?: [string, string][] }

export const SIZES: Record<Size, [number, number]> = { post: [1080, 1350], story: [1080, 1920], square: [1080, 1080], wide: [1920, 1080], link: [1200, 630] };
export const RUN_STYLES: [Style, string, string][] = [
  ['wall', '3D wall', 'Your route, as tall as your blood sugar. Drag it to turn it.'],
  ['ring', 'Ring', 'Once around is the whole run. Further out is higher.'],
  ['route', 'Route', 'The route and its blood sugar trace.'],
  ['miles', 'Miles', 'Average blood sugar for each mile, with pace below.'],
];
export const YEAR_STYLES: [Style, string, string][] = [
  ['wheel', 'Wheel', 'Each spoke is a run on its date. Further out is longer.'],
  ['routes', 'Routes', 'The shape of every run, in order.'],
  ['calendar', 'Calendar', 'A row for each month, with taller bars for longer days.'],
  ['lines', 'Lines', 'Each line is one run, as long as its distance.'],
];

// ------------------------------------------------------------------- facts

export type Fact = [key: string, name: string, value: string, unit: string];
const byTime = (runs: Run[], of: (r: Run) => number | null) => {
  let s = 0; let w = 0;
  for (const r of runs) { const v = of(r); if (v != null) { s += v * r.minutes; w += r.minutes; } }
  return w ? Math.round(s / w) : null;
};

/** Everything this selection can say about itself. Facts with no data are left out. */
export function factsFor(runs: Run[], single: boolean): Fact[] {
  const out: (Fact | null)[] = [];
  const avg = byTime(runs, (r) => mean(r.track.g)); const inRange = byTime(runs, (r) => r.inRange);
  const range: Fact | null = inRange == null ? null : ['range', 'In range', `${inRange}%`, single ? 'in range' : 'in range, running'];
  const average: Fact | null = avg == null ? null : ['avg', 'Average', String(avg), 'average mg/dL'];
  if (single) {
    const r = runs[0]; const hr = mean(r.track.hr);
    const fuel = (r.fuel ?? []).filter(([m]) => m >= 0);
    const carbs = Math.round(fuel.reduce((s, f) => s + f[1], 0)); const units = fuel.reduce((s, f) => s + f[2], 0);
    out.push(['miles', 'Distance', r.miles.toFixed(2), 'miles'], ['pace', 'Pace', mmss(r.pace), 'per mile'],
      r.g0 == null ? null : ['change', 'Start and finish', `${r.g0} to ${r.g1}`, 'mg/dL'], range, ['time', 'Time', longTime(r.minutes), 'running'], average,
      hr == null ? null : ['hr', 'Heart rate', String(Math.round(hr)), 'average bpm'],
      carbs ? ['carbs', 'Carbs', `${carbs} g`, 'carbs on the run'] : null, units >= 0.1 ? ['insulin', 'Insulin', units.toFixed(1), 'units on the run'] : null,
      r.tempF == null ? null : ['temp', 'Temperature', `${r.tempF}°F`, 'at the start']);
  } else {
    const lows = runs.filter((r) => r.lowAt != null).length;
    out.push(['runs', 'Runs', String(runs.length), runs.length === 1 ? 'run' : 'runs'], ['miles', 'Distance', runs.reduce((s, r) => s + r.miles, 0).toFixed(1), 'miles'], range, average,
      ['time', 'Time', `${Math.round(runs.reduce((s, r) => s + r.minutes, 0) / 60)} h`, 'running'],
      ['longest', 'Longest run', Math.max(...runs.map((r) => r.miles)).toFixed(1), 'mile longest run'],
      ['lows', 'Lows', String(lows), lows === 1 ? 'run went under 70' : 'runs went under 70']);
  }
  return out.filter((f): f is Fact => !!f);
}

// ------------------------------------------------------------------- frame

const DARK = { ground: INK.ground, ink: INK.ink, soft: INK.soft, line: '#33454e', shade: '#0b1216', none: INK.none, low2: ZONE.low2, low: ZONE.low, ok: ZONE.ok, high: ZONE.high, high2: ZONE.high2 };
const LIGHT: typeof DARK = { ground: '#f1f4f3', ink: '#10191e', soft: '#4d5e65', line: '#c5cfce', shade: '#dce3e1', none: '#9aa8ab', low2: '#7a0636', low: '#b0104f', ok: '#2f9d6c', high: '#a87600', high2: '#6f4e00' };
type Ink = typeof DARK;
type X = CanvasRenderingContext2D;
/** A canvas in the page, or the pipeline's stand-in for one. */
export interface Surface { width: number; height: number; getContext(kind: '2d'): X | null }
interface Box { x: number; y: number; w: number; h: number }

const cond = (px: number) => `600 ${px}px 'Barlow Condensed'`;
const sans = (px: number) => `500 ${px}px Barlow`;
const mix = (a: string, b: string, t: number) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')}`;
const inkOf = (c: Ink, g: number | null | undefined) => {
  const z = zone(g); const k = (['low2', 'low', 'ok', 'high', 'high2'] as const).find((q) => ZONE[q] === z);
  return k ? c[k] : c.none;
};

function text(x: X, s: string, px: number, py: number, font: string, color: string, align: CanvasTextAlign = 'left') {
  x.font = font; x.fillStyle = color; x.textAlign = align; x.fillText(s, px, py); x.textAlign = 'left';
}
function wrap(x: X, s: string, w: number, px: number): { lines: string[]; px: number } {
  x.font = cond(px);
  if (x.measureText(s).width <= w) return { lines: [s], px };
  const words = s.split(' '); let best: string[] = [s]; let width = Infinity;
  for (let i = 1; i < words.length; i++) {
    const two = [words.slice(0, i).join(' '), words.slice(i).join(' ')]; const m = Math.max(...two.map((l) => x.measureText(l).width));
    if (m < width) { width = m; best = two; }
  }
  return { lines: best, px: Math.floor(Math.min(px * 0.86, (px * w) / width)) };
}

export const ready = () => Promise.all([document.fonts.load(cond(80)), document.fonts.load(sans(30))]);

/** Draws the card. Returns the angle the 3D wall was drawn at. */
export function paint(canvas: Surface, card: Card): number {
  const [W, H] = SIZES[card.size]; const x = canvas.getContext('2d')!;
  const c = card.back === 'light' ? LIGHT : DARK;
  const k = canvas.width / W;
  x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, W, H);
  x.lineCap = 'round'; x.lineJoin = 'round'; x.textBaseline = 'alphabetic';
  const loose = card.back === 'clear' || card.back === 'photo'; // no known colour behind the art
  if (card.back !== 'clear') { x.fillStyle = c.ground; x.fillRect(0, 0, W, H); }
  if (card.back === 'photo' && card.photo) {
    const s = Math.max(W / card.photo.width, H / card.photo.height); const w = card.photo.width * s; const h = card.photo.height * s;
    x.drawImage(card.photo, (W - w) / 2, (H - h) / 2, w, h);
    x.fillStyle = 'rgba(10,16,20,.3)'; x.fillRect(0, 0, W, H);
    for (const [y0, y1] of [[0, H * 0.32], [H, H * 0.62]]) {
      const q = x.createLinearGradient(0, y0, 0, y1); q.addColorStop(0, 'rgba(10,16,20,.8)'); q.addColorStop(1, 'rgba(10,16,20,0)'); x.fillStyle = q; x.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
    }
  }
  const soft = loose ? '#d5dedc' : c.soft;
  const single = RUN_STYLES.some(([s]) => s === card.style); const r = card.runs[0];
  const sub = card.sub ?? (single
    ? [day(r, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), clock(r.hour)].join(', ')
    : YEAR_STYLES.find(([s]) => s === card.style)?.[2] ?? '');

  const link = card.size === 'link'; // shown thumb-sized in a chat, so few words and big ones
  const wide = card.size === 'wide' || link; const M = link ? 48 : 72; const col = link ? 430 : wide ? 560 : W - 2 * M;
  const top = card.size === 'story' ? 200 : link ? 40 : 60; const foot = H - (card.size === 'story' ? 210 : 44);
  const t = wrap(x, card.title || ' ', col, wide ? 92 : 100);
  let y = top;
  for (const l of t.lines) { y += t.px * 0.86; text(x, l, M, y, cond(t.px), c.ink); y += t.px * 0.1; }
  y += 40;
  // Break the subtitle by hand in the narrow column.
  x.font = sans(31); let line = '';
  for (const w of sub.split(' ')) { const next = line ? `${line} ${w}` : w; x.font = sans(31); if (x.measureText(next).width > col) { text(x, line, M, y, sans(31), soft); y += 40; line = w; } else line = next; }
  text(x, line, M, y, sans(31), soft);

  // Colour key, then the address.
  let kx = M; if (!link) {
  for (const [z, l] of [['low', 'Under 70'], ['ok', '70 to 180'], ['high', 'Over 180']] as const) {
    x.fillStyle = c[z]; x.fillRect(kx, foot - 17, 18, 18); text(x, l, kx + 27, foot, sans(24), soft); kx += 27 + x.measureText(l).width + 26;
  }
  }
  text(x, 't1dmap.com', wide ? M : W - M, wide && !link ? foot - 44 : foot, sans(24), soft, wide ? 'left' : 'right');

  const all = card.own ?? factsFor(card.runs, single); const facts = card.own ?? card.facts.map((f) => all.find((a) => a[0] === f)).filter((f): f is Fact => !!f);
  let factTop = foot - 60;
  if (facts.length) {
    const per = wide ? 2 : facts.length; const rows = Math.ceil(facts.length / per); const cw = col / per;
    const base = foot - (link ? 90 : wide ? 150 : 104);
    // One size for every number; columns as wide as what they hold.
    const need = (v: string, u: string, px: number) => { x.font = cond(px); const a = x.measureText(v).width; x.font = sans(27); return Math.max(a, x.measureText(u).width); };
    let px = 88; while (px > 48 && (wide ? facts.some(([, , v, u]) => need(v, u, px) > cw - 24) : facts.reduce((n, [, , v, u]) => n + need(v, u, px) + 30, -30) > col)) px -= 2;
    const slack = wide ? 0 : Math.max(24, Math.min(90, (col - facts.reduce((n, [, , v, u]) => n + need(v, u, px), 0)) / Math.max(1, facts.length - 1)));
    let fx = M;
    facts.forEach(([, , v, u], i) => {
      if (wide) fx = M + (i % per) * cw;
      const fy = base - (rows - 1 - Math.floor(i / per)) * 150;
      text(x, v, fx, fy, cond(px), c.ink); text(x, u, fx, fy + 38, sans(27), soft); fx += need(v, u, px) + slack;
    });
    factTop = base - (rows - 1) * 150 - 82;
  }
  const box: Box = link ? { x: 520, y: 36, w: W - 520 - 40, h: H - 72 } : wide ? { x: 700, y: 72, w: W - 700 - 72, h: H - 144 } : { x: M, y: y + 44, w: W - 2 * M, h: factTop - 44 - (y + 44) };
  x.save(); const yaw = ART[card.style](x, box, c, card, loose); x.restore();
  return yaw ?? 0;
}

// ----------------------------------------------------------------- shapes

/** Runs of neighbouring points in one colour, so long tracks draw as a few paths. */
function strands(c: Ink, g: (number | null)[], n: number, each: (from: number, to: number, color: string) => void) {
  let from = 0;
  for (let i = 1; i <= n; i++) {
    const col = inkOf(c, g[Math.min(i, n)]);
    if (i === n || inkOf(c, g[i + 1]) !== col) { each(from, i, col); from = i; }
  }
}

type P = [number, number] | null;
/** Route in local units with north up, y pointing down. */
function plan(r: Run): P[] {
  const { lng, lat } = r.track; const k = Math.cos(((lat.find((v) => v != null) ?? 0) * Math.PI) / 180);
  return lng.map((v, i) => (v == null || lat[i] == null ? null : [v * k, -lat[i]!]));
}
function extent(pts: P[]) {
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const p of pts) if (p) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  return { x0, y0, w: Math.max(x1 - x0, 1e-7), h: Math.max(y1 - y0, 1e-7), any: x1 >= x0 };
}
function place(pts: P[], b: Box): P[] {
  const e = extent(pts); const k = Math.min(b.w / e.w, b.h / e.h);
  return pts.map((p) => p && [b.x + (b.w - e.w * k) / 2 + (p[0] - e.x0) * k, b.y + (b.h - e.h * k) / 2 + (p[1] - e.y0) * k]);
}
function trail(x: X, pts: P[], a: number, b: number) {
  x.beginPath(); let pen = false;
  for (let i = a; i <= b; i++) { const p = pts[i]; if (!p) { pen = false; continue; } if (pen) x.lineTo(p[0], p[1]); else x.moveTo(p[0], p[1]); pen = true; }
  x.stroke();
}
function shape(x: X, c: Ink, r: Run, b: Box, width: number, p: number, casing?: string) {
  const pts = place(plan(r), b); const n = Math.round((pts.length - 1) * p); const { g } = r.track;
  if (n < 1) return pts;
  if (casing) { x.strokeStyle = casing; x.lineWidth = width * 2.1; trail(x, pts, 0, n); }
  x.lineWidth = width;
  // Lows and highs go over in-range when a route doubles back.
  for (const pass of [0, 1]) strands(c, g, n, (from, to, col) => { if ((col === c.ok || col === c.none) === !pass) { x.strokeStyle = col; trail(x, pts, from, to); } });
  return pts;
}
const top = (r: Run) => Math.max(200, ...r.track.g.map((v) => v ?? 0)) + 12;

function dot(x: X, c: Ink, px: number, py: number, g: number | null, s = 13) {
  x.beginPath(); x.arc(px, py, s, 0, 7); x.fillStyle = inkOf(c, g); x.fill(); x.lineWidth = s / 3; x.strokeStyle = c.ink; x.stroke();
}

function strip(x: X, c: Ink, r: Run, b: Box, p: number) {
  const { g, mi } = r.track; const hi = top(r);
  const X = (i: number) => b.x + (mi[i] / mi.at(-1)!) * b.w; const Y = (v: number) => b.y + (1 - (v - 40) / (hi - 40)) * b.h;
  x.globalAlpha = 0.2; x.fillStyle = c.ok; x.fillRect(b.x, Y(180), b.w, Y(70) - Y(180)); x.globalAlpha = 1;
  const pts: P[] = g.map((v, i) => (v == null ? null : [X(i), Y(v)])); const n = Math.round((g.length - 1) * p);
  x.lineWidth = 6;
  if (n > 0) strands(c, g, n, (a, z, col) => { x.strokeStyle = col; trail(x, pts, a, z); });
  if (p < 1 && pts[n]) dot(x, c, ...pts[n]!, g[n], 10);
}

// ------------------------------------------------------------------ 3D wall

interface Slab { x: number; y: number; h: number; g: number | null; mi: number; ok: boolean }
const slabs = new WeakMap<Run, { s: Slab[]; yaw: Map<string, number> }>();
function slabsOf(r: Run) {
  let hit = slabs.get(r);
  if (hit) return hit;
  const pts = plan(r); const e = extent(pts); const R = Math.max(e.w, e.h) / 2; const hi = Math.max(220, top(r));
  const step = Math.max(1, Math.ceil(pts.length / 700)); const s: Slab[] = []; let last = 120;
  for (let i = 0; i < pts.length; i += step) {
    // Average out GPS wobble so the faces catch light evenly.
    let sx = 0; let sy = 0; let n = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(pts.length - 1, i + 2); j++) if (pts[j]) { sx += pts[j]![0]; sy += pts[j]![1]; n++; }
    const g = r.track.g[i]; last = g ?? last;
    s.push({ x: n ? (sx / n - e.x0 - e.w / 2) / R : 0, y: n ? -(sy / n - e.y0 - e.h / 2) / R : 0, h: Math.max(0.015, ((last - 40) / (hi - 40)) * 0.62), g, mi: r.track.mi[i], ok: !!pts[i] });
  }
  // Keep to the right of the road, so an out-and-back reads as two walls and not one flickering one.
  const side = s.map((_, i) => { const a = s[Math.max(0, i - 4)]; const b = s[Math.min(s.length - 1, i + 4)]; const l = Math.hypot(b.x - a.x, b.y - a.y); return l < 1e-6 ? [0, 0] : [((b.y - a.y) / l) * 0.022, (-(b.x - a.x) / l) * 0.022]; });
  s.forEach((q, i) => { q.x += side[i][0]; q.y += side[i][1]; });
  hit = { s, yaw: new Map() }; slabs.set(r, hit); return hit;
}
const TILT = (36 * Math.PI) / 180; const ST = Math.sin(TILT); const CT = Math.cos(TILT);
function turned(s: Slab[], yaw: number) {
  const a = Math.cos(yaw); const b = Math.sin(yaw);
  return s.map((q) => { const px = q.x * a - q.y * b; const d = q.x * b + q.y * a; return { px, d, base: -d * ST, top: -d * ST - q.h * CT }; });
}
function span(s: Slab[], v: ReturnType<typeof turned>) {
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  v.forEach((q, i) => { if (s[i].ok) { x0 = Math.min(x0, q.px); x1 = Math.max(x1, q.px); y0 = Math.min(y0, q.top); y1 = Math.max(y1, q.base); } });
  return { x0, x1, y0, y1 };
}
const scaleIn = (e: ReturnType<typeof span>, b: Box) => Math.min(b.w / (e.x1 - e.x0 || 1), b.h / (e.y1 - e.y0 || 1));
/** The angle that shows the run largest in this frame. */
function bestYaw(r: Run, b: { w: number; h: number }) {
  const { s, yaw } = slabsOf(r); const key = (b.w / b.h).toFixed(2); let hit = yaw.get(key);
  if (hit == null) {
    let best = 0; hit = 0;
    for (let i = 0; i < 48; i++) { const a = (i / 48) * 2 * Math.PI; const k = scaleIn(span(s, turned(s, a)), { x: 0, y: 0, ...b }); if (k > best) { best = k; hit = a; } }
    yaw.set(key, hit);
  }
  return hit;
}

function wall(x: X, b0: Box, c: Ink, card: Card, loose: boolean): number {
  const r = card.runs[0]; const { s } = slabsOf(r);
  if (!s.some((q) => q.ok)) return 0;
  const b = { x: b0.x + 24, y: b0.y + 64, w: b0.w - 48, h: b0.h - 76 };
  const yaw = (card.yaw ?? bestYaw(r, b)) + card.spin * 2 * Math.PI;
  const v = turned(s, yaw); const e = span(s, v);
  let k = scaleIn(e, b);
  // While it spins, hold one size: the smallest that fits all the way round.
  if (card.p < 1 || card.spin % 1) for (let i = 0; i < 12; i++) k = Math.min(k, scaleIn(span(s, turned(s, (i / 12) * 2 * Math.PI)), b));
  const cx = b.x + b.w / 2 - ((e.x0 + e.x1) / 2) * k; const cy = b.y + b.h / 2 - ((e.y0 + e.y1) / 2) * k;
  const X = (q: { px: number }) => cx + q.px * k; const Y = (n: number) => cy + n * k;
  const n = Math.max(1, Math.round((s.length - 1) * card.p));
  const seen = (i: number) => s[i].ok && s[i - 1].ok;

  if (!loose) {
    x.fillStyle = c.shade; x.strokeStyle = c.shade; x.lineWidth = 2;
    for (let i = 1; i <= n; i++) if (seen(i)) { // the shadow each slab throws on the floor
      const [p, q] = [v[i - 1], v[i]]; const [a, z] = [s[i - 1].h, s[i].h];
      x.beginPath(); x.moveTo(X(p), Y(p.base)); x.lineTo(X(q), Y(q.base)); x.lineTo(X(q) + z * k * 0.55, Y(q.base) + z * k * 0.2); x.lineTo(X(p) + a * k * 0.55, Y(p.base) + a * k * 0.2); x.closePath(); x.fill(); x.stroke();
    }
  }
  x.strokeStyle = loose ? 'rgba(233,239,236,.55)' : c.line; x.lineWidth = 4; // the road still ahead
  trail(x, v.map((q, i) => (s[i].ok ? [X(q), Y(q.base)] : null)), 0, v.length - 1);

  const rule = (h: number) => (h - 40) / (Math.max(220, top(r)) - 40) * 0.62 * CT * k;
  const order = Array.from({ length: n }, (_, i) => i + 1).filter(seen).sort((a, z) => v[z].d + v[z - 1].d - v[a].d - v[a - 1].d);
  x.lineCap = 'butt';
  for (const i of order) {
    const [p, q] = [v[i - 1], v[i]]; const col = inkOf(c, s[i].g);
    const face = Math.abs(q.px - p.px) / (Math.hypot(q.px - p.px, q.d - p.d) || 1); // side-on faces are darker
    const lit = mix(col, '#0b1216', 0.34 * (1 - face)); const yTop = Math.min(Y(p.top), Y(q.top)); const yBase = Math.max(Y(p.base), Y(q.base));
    const paintIt = x.createLinearGradient(0, yTop, 0, yBase); paintIt.addColorStop(0, lit); paintIt.addColorStop(1, mix(lit, card.back === 'light' ? '#ffffff' : '#0b1216', card.back === 'light' ? 0.45 : 0.62));
    x.fillStyle = paintIt; x.strokeStyle = paintIt; x.lineWidth = 1.2;
    x.beginPath(); x.moveTo(X(p), Y(p.base)); x.lineTo(X(p), Y(p.top)); x.lineTo(X(q), Y(q.top)); x.lineTo(X(q), Y(q.base)); x.closePath(); x.fill(); x.stroke();
    x.strokeStyle = mix(lit, '#ffffff', 0.32); x.lineWidth = 1.8; x.lineCap = 'round';
    for (const m of [70, 180]) if ((s[i].g ?? 0) > m && (s[i - 1].g ?? 0) > m) { x.beginPath(); x.moveTo(X(p), Y(p.base) - rule(m)); x.lineTo(X(q), Y(q.base) - rule(m)); x.stroke(); }
    x.strokeStyle = mix(col, '#ffffff', 0.45); x.lineWidth = 4; x.lineCap = 'round';
    x.beginPath(); x.moveTo(X(p), Y(p.top)); x.lineTo(X(q), Y(q.top)); x.stroke(); x.lineCap = 'butt';
  }
  if (card.p < 1) { if (s[n].ok) dot(x, c, X(v[n]), Y(v[n].top), s[n].g); return yaw; }

  // Name the highest and lowest points.
  const read = s.map((_, i) => i).filter((i) => s[i].ok && s[i].g != null);
  if (!read.length) return yaw;
  const hi = read.reduce((a, i) => (s[i].g! > s[a].g! ? i : a)); const lo = read.reduce((a, i) => (s[i].g! < s[a].g! ? i : a));
  const put: [number, number, number][] = [];
  for (const i of [hi, lo]) {
    const label = `${s[i].g} at mile ${s[i].mi.toFixed(1)}`; x.font = sans(30); const w = x.measureText(label).width;
    const px = X(v[i]); const py = Y(v[i].top); const right = px + 14 + w < b0.x + b0.w; const lx = right ? px + 14 : px - 14 - w; const ly = py - 34;
    if (put.some(([a, q, l]) => lx < a + l + 16 && a < lx + w + 16 && Math.abs(q - ly) < 42)) continue;
    put.push([lx, ly, w]);
    x.strokeStyle = c.ink; x.lineWidth = 2.5; x.beginPath(); x.moveTo(px, py - 4); x.lineTo(px, py - 58); x.stroke();
    x.lineWidth = 9; x.lineJoin = 'round'; x.strokeStyle = loose ? 'rgba(10,16,20,.6)' : c.ground; x.strokeText(label, lx, ly); text(x, label, lx, ly, sans(30), c.ink);
  }
  return yaw;
}

// --------------------------------------------------------- other run designs

function ring(x: X, b: Box, c: Ink, card: Card, loose: boolean) {
  const r = card.runs[0]; const { g, mi } = r.track; const hi = top(r); const total = mi.at(-1)!;
  const R = Math.min(b.w, b.h) / 2 - 40; const cx = b.x + b.w / 2; const cy = b.y + b.h / 2; const gap = 0.07;
  const A = (m: number) => -Math.PI / 2 + gap + (m / total) * (2 * Math.PI - 2 * gap); const D = (v: number) => R * (0.5 + 0.5 * ((v - 40) / (hi - 40)));
  const n = Math.max(1, Math.round((g.length - 1) * card.p));
  x.beginPath(); x.arc(cx, cy, D(180), 0, 2 * Math.PI); x.closePath(); x.moveTo(cx + D(70), cy); x.arc(cx, cy, D(70), 0, 2 * Math.PI, true); x.globalAlpha = loose ? 0.3 : 0.16; x.fillStyle = c.ok; x.fill(); x.globalAlpha = 1;
  for (let i = 1; i <= n; i++) {
    if (g[i] == null) continue;
    const [a, z] = [A(mi[i - 1]), A(mi[i]) + 0.002]; const col = inkOf(c, g[i]);
    const shade = x.createRadialGradient(cx, cy, D(40), cx, cy, D(g[i]!)); shade.addColorStop(0, mix(col, card.back === 'light' ? '#ffffff' : '#0b1216', 0.55)); shade.addColorStop(1, col);
    x.fillStyle = shade; x.beginPath(); x.arc(cx, cy, D(g[i]!), a, z); x.arc(cx, cy, D(40), z, a, true); x.fill();
  }
  x.lineWidth = 2; x.strokeStyle = loose || card.back !== 'light' ? 'rgba(255,255,255,.32)' : 'rgba(255,255,255,.7)';
  for (const v of [70, 180]) { x.beginPath(); x.arc(cx, cy, D(v), -Math.PI / 2 + gap, 1.5 * Math.PI - gap); x.stroke(); text(x, String(v), cx, cy - D(v) + 8, sans(22), loose ? c.ink : c.soft, 'center'); }
  const every = total > 14 ? 5 : total > 7 ? 2 : 1;
  for (let m = every; m < total; m += every) text(x, String(m), cx + Math.cos(A(m)) * (R + 24), cy + Math.sin(A(m)) * (R + 24) + 9, sans(26), loose ? c.ink : c.soft, 'center');
  const q = R * 0.33; shape(x, c, r, { x: cx - q, y: cy - q, w: 2 * q, h: 2 * q }, 7, card.p);
}

function route(x: X, b: Box, c: Ink, card: Card, loose: boolean) {
  const r = card.runs[0]; const h = Math.min(170, b.h * 0.2);
  const pts = shape(x, c, r, { x: b.x + 24, y: b.y + 20, w: b.w - 48, h: b.h - h - 80 }, 13, card.p, loose ? 'rgba(10,16,20,.45)' : mix(c.ground, c.line, 0.55));
  const n = Math.round((pts.length - 1) * card.p); if (pts[n]) dot(x, c, ...pts[n]!, r.track.g[n], 15);
  strip(x, c, r, { x: b.x, y: b.y + b.h - h, w: b.w, h }, card.p);
}

function miles(x: X, b: Box, c: Ink, card: Card, loose: boolean) {
  const list = splitsOf(card.runs[0]).filter((q) => q.miles > 0.15).map((q) => ({ g: q.g, pace: q.pace, w: Math.min(1, q.miles) }));
  const hi = Math.max(200, ...list.map((l) => l.g ?? 0)); const cw = Math.min(150, b.w / list.reduce((s, l) => s + l.w, 0)); const upright = cw < 58;
  const base = b.y + b.h - (upright ? 82 : 50); const H = base - b.y - 44; const Y = (v: number) => base - (v / hi) * H;
  x.globalAlpha = loose ? 0.3 : 0.16; x.fillStyle = c.ok; x.fillRect(b.x, Y(180), b.w, Y(70) - Y(180)); x.globalAlpha = 1;
  let px = b.x + (b.w - list.reduce((s, l) => s + l.w * cw, 0)) / 2; const soft = loose ? c.ink : c.soft; const size = Math.min(34, cw * 0.62);
  list.forEach((l, i) => {
    const w = l.w * cw; const grow = Math.max(0, Math.min(1, card.p * (list.length + 3) - i)) ** 0.5; const mid = px + w / 2;
    if (l.g != null && grow > 0) {
      x.fillStyle = inkOf(c, l.g); x.beginPath(); x.roundRect(px + 2, base - (base - Y(l.g)) * grow, w - 4, (base - Y(l.g)) * grow, [Math.min(6, w / 5), Math.min(6, w / 5), 0, 0]); x.fill();
      if (grow === 1 && w > 24) text(x, String(Math.round(l.g)), mid, Y(l.g) - 12, cond(Math.max(20, size)), c.ink, 'center');
    }
    if (upright) { if (w > 24) { x.save(); x.translate(mid + 8, base + 72); x.rotate(-Math.PI / 2); text(x, mmss(l.pace), 0, 0, sans(23), soft); x.restore(); } } else if (w > 50) text(x, mmss(l.pace), mid, base + 38, sans(Math.min(27, w * 0.4)), soft, 'center');
    px += w;
  });
}

// ------------------------------------------------------------- year designs

/** One run as a straight line, coloured along its length, from (x0, y0) in direction (dx, dy) per mile. */
function streak(x: X, c: Ink, r: Run, x0: number, y0: number, dx: number, dy: number, grow = 1, far = (m: number) => m) {
  const { g, mi } = r.track; const n = Math.round((mi.length - 1) * grow);
  if (n > 0) strands(c, g, n, (a, z, col) => { x.strokeStyle = col; x.beginPath(); x.moveTo(x0 + dx * far(mi[a]), y0 + dy * far(mi[a])); x.lineTo(x0 + dx * far(mi[z]), y0 + dy * far(mi[z])); x.stroke(); });
}
const grown = (p: number, i: number, n: number) => (p >= 1 ? 1 : Math.max(0, Math.min(1, (p * (n + 14) - i) / 14)));
const stamp = (d: string) => Date.parse(`${d}T12:00:00Z`) / 864e5;

function lines(x: X, b: Box, c: Ink, card: Card) {
  const { runs } = card; const far = Math.max(...runs.map((r) => r.miles)); const rh = Math.min(b.h / runs.length, 44); const y0 = b.y + (b.h - rh * runs.length) / 2;
  const thick = Math.max(2, Math.round(rh * 0.74)); x.lineCap = 'butt'; x.lineWidth = thick;
  runs.forEach((r, i) => streak(x, c, r, b.x, Math.round(y0 + i * rh) + thick / 2, b.w / Math.max(far, r.track.mi.at(-1)!), 0, grown(card.p, i, runs.length)));
}

function routes(x: X, b: Box, c: Ink, card: Card) {
  const list = card.runs.filter((r) => r.track.lng.some((v) => v != null)); const n = list.length; let cols = 1; let cell = 0;
  for (let q = 1; q <= n; q++) { const s = Math.min(b.w / q, b.h / Math.ceil(n / q)); if (s > cell) { cell = s; cols = q; } }
  const rows = Math.ceil(n / cols); const gx = Math.min(b.w / cols, cell * 1.3); const gy = Math.min(b.h / rows, cell * 1.3); const ox = b.x + (b.w - gx * cols) / 2; const oy = b.y + (b.h - gy * rows) / 2; const s = cell * 0.76;
  list.forEach((r, i) => shape(x, c, r, { x: ox + (i % cols) * gx + (gx - s) / 2, y: oy + Math.floor(i / cols) * gy + (gy - s) / 2, w: s, h: s }, Math.max(3, Math.min(10, cell * 0.06)), grown(card.p, i, n)));
}

function wheel(x: X, b: Box, c: Ink, card: Card, loose: boolean) {
  const { runs } = card; const years = [...new Set(runs.map((r) => r.date.slice(0, 4)))]; let [a, z] = [stamp(runs[0].date), stamp(runs.at(-1)!.date) + 1];
  const whole = years.length === 1 && z - a > 150; if (whole) { a = stamp(`${years[0]}-01-01`); z = stamp(`${years[0]}-12-31`) + 1; }
  const R = Math.min(b.w, b.h) / 2 - 6; const cx = b.x + b.w / 2; const cy = b.y + b.h / 2; const r0 = R * 0.36; const far = Math.max(5, ...runs.map((r) => r.track.mi.at(-1)!)); const k = (R - r0) / Math.sqrt(far); // square root, so a 26 mile day doesn't flatten the rest
  const A = (d: number) => -Math.PI / 2 + ((d - a) / (z - a)) * 2 * Math.PI; const soft = loose ? c.ink : c.soft;
  x.strokeStyle = loose ? 'rgba(233,239,236,.4)' : c.line; x.lineWidth = 1.5; const marks = [1, 5, 10, 20].filter((m) => m < far && (m > 1 || far < 6));
  for (const m of [0, ...marks]) { x.beginPath(); x.arc(cx, cy, r0 + Math.sqrt(m) * k, 0, 7); x.stroke(); }
  x.lineCap = 'butt'; x.lineWidth = Math.max(4.5, Math.min(16, ((2 * Math.PI * r0) / (z - a)) * 0.95));
  runs.forEach((r, i) => { const q = A(stamp(r.date) + 0.5); const [dx, dy] = [Math.cos(q), Math.sin(q)]; streak(x, c, r, cx + dx * r0, cy + dy * r0, dx * k, dy * k, grown(card.p, i, runs.length), Math.sqrt); });
  for (const m of marks) { const w = 36; const y = cy - r0 - Math.sqrt(m) * k; x.fillStyle = loose ? 'rgba(10,16,20,.7)' : c.ground; x.beginPath(); x.roundRect(cx - w, y - 15, w * 2, 30, 4); x.fill(); text(x, `${m} mi`, cx, y + 8, sans(23), soft, 'center'); }
  for (let d = new Date(`${new Date(a * 864e5).toISOString().slice(0, 7)}-01T12:00:00Z`); d.getTime() / 864e5 < z; d.setUTCMonth(d.getUTCMonth() + 1)) {
    const mid = Math.min(z, Math.max(a, d.getTime() / 864e5 + 15)); const q = A(mid); text(x, d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }), cx + Math.cos(q) * r0 * 0.82, cy + Math.sin(q) * r0 * 0.82 + 9, sans(R > 400 ? 26 : 22), soft, 'center');
  }
  if (years.length === 1) text(x, years[0], cx, cy + r0 * 0.17, cond(r0 * 0.5), c.ink, 'center');
}

function calendar(x: X, b: Box, c: Ink, card: Card, loose: boolean) {
  const months: string[] = []; const { runs } = card;
  for (let d = new Date(`${runs[0].date.slice(0, 7)}-01T12:00:00Z`); d.toISOString().slice(0, 7) <= runs.at(-1)!.date.slice(0, 7); d.setUTCMonth(d.getUTCMonth() + 1)) months.push(d.toISOString().slice(0, 7));
  const last = months.slice(-12); const far = new Map<string, number>(); const list = runs.filter((r) => last.includes(r.date.slice(0, 7)));
  for (const r of list) far.set(r.date, (far.get(r.date) ?? 0) + r.track.mi.at(-1)!);
  const rh = Math.min(b.h / last.length, 210); const y0 = b.y + (b.h - rh * last.length) / 2; const cw = (b.w - 84) / 31; const k = (rh * 0.86) / Math.sqrt(Math.max(...far.values())); // square root, as in the wheel
  const soft = loose ? c.ink : c.soft; const used = new Map<string, number>();
  last.forEach((m, i) => {
    const y = y0 + (i + 1) * rh - rh * 0.08; const d = new Date(`${m}-15T12:00:00Z`); const days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    text(x, d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }), b.x, y, sans(28), soft);
    x.fillStyle = loose ? 'rgba(233,239,236,.4)' : c.line; for (let q = 0; q < days; q++) x.fillRect(b.x + 84 + q * cw + cw * 0.14, y - 1, cw * 0.72, 3);
  });
  x.lineCap = 'butt'; x.lineWidth = cw * 0.72;
  list.forEach((r, i) => {
    const y = y0 + (last.indexOf(r.date.slice(0, 7)) + 1) * rh - rh * 0.08; const under = used.get(r.date) ?? 0; used.set(r.date, under + r.track.mi.at(-1)!);
    streak(x, c, r, b.x + 84 + (Number(r.date.slice(8)) - 0.5) * cw, y, 0, -k, grown(card.p, i, list.length), (m) => Math.sqrt(under + m));
  });
}

/** Names on the left, a number on the right. */
function roll(x: X, b: Box, c: Ink, card: Card, loose: boolean) {
  const list = card.list ?? []; const rh = Math.min(b.h / Math.max(1, list.length), 150); const y0 = b.y + (b.h - rh * list.length) / 2; const px = Math.min(74, rh * 0.62);
  list.forEach(([name, value], i) => {
    const k = grown(card.p, i * 3, list.length * 3); if (!k) return;
    x.globalAlpha = k; const y = y0 + (i + 0.5) * rh + px * 0.34 + (1 - k) * 24;
    x.font = sans(px * 0.5); const vw = x.measureText(value).width; x.font = cond(px); const nw = x.measureText(name).width; const room = b.w - vw - 30;
    text(x, name, b.x, y, cond(nw > room ? (px * room) / nw : px), c.ink); text(x, value, b.x + b.w, y, sans(px * 0.5), loose ? c.ink : c.soft, 'right');
    if (i) { x.fillStyle = c.line; x.fillRect(b.x, y0 + i * rh, b.w, 2); }
  });
  x.globalAlpha = 1;
}

const ART: Record<Style, (x: X, b: Box, c: Ink, card: Card, loose: boolean) => number | void> = { wall, ring, route, miles, lines, routes, wheel, calendar, list: roll };

/** Just the picture, filling a canvas in the page. Returns the angle of a 3D wall. */
export function scene(canvas: HTMLCanvasElement, style: Style, runs: Run[], o: { p?: number; yaw?: number | null; spin?: number } = {}): number {
  const w = canvas.clientWidth; const h = canvas.clientHeight; const d = Math.min(2, devicePixelRatio);
  if (!w) return 0;
  if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(h * d)) { canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); }
  // Drawn at the size the cards are designed for, then fitted.
  const k = Math.max(0.55, Math.min(1, w / 1000)); const x = canvas.getContext('2d')!;
  x.setTransform(d * k, 0, 0, d * k, 0, 0); x.clearRect(0, 0, w / k, h / k); x.lineCap = 'round'; x.lineJoin = 'round';
  const card: Card = { style, size: 'post', back: 'dark', photo: null, title: '', facts: [], yaw: o.yaw ?? null, runs, p: o.p ?? 1, spin: o.spin ?? 0 };
  x.save(); const yaw = ART[style](x, { x: 0, y: 0, w: w / k, h: h / k }, DARK, card, false); x.restore();
  return yaw ?? 0;
}

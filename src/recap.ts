/** Year in review: a handful of cards that play themselves, like a story. */
import { day, hms, mean, titleOf, type Dataset, type Run } from './data';
import { film, videoType } from './film';
import { save } from './save';
import { factsFor, paint, ready, type Card, type Fact } from './share';
import { calm } from './map';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('recapCanvas');
const DRAW = 2600; const STAY = 6500; // ms on screen, of which DRAW is the picture arriving

interface Slide { card: Card; run?: Run }
let slides: Slide[] = []; let at = 0; let t = 0; let playing = false; let raf = 0; let last = 0; let year = ''; let stopFilm: (() => void) | null = null;
let act: { open(r: Run): void; link(year: string): string | null; go(year: string | null): void };

const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? '' : 's'}`;
const spread = (r: Run) => { const m = mean(r.track.g)!; return Math.sqrt(mean(r.track.g.map((v) => (v == null ? null : (v - m) ** 2)))!); };
const covered = (r: Run) => r.track.g.filter((v) => v != null).length > r.track.g.length * 0.95;

/** The biggest climb from under 70 to wherever the run got to afterwards. */
function comeback(r: Run) {
  let low = Infinity; let from = 0; let best = { rise: 0, lo: 0, hi: 0, a: 0, b: 0 };
  r.track.g.forEach((v, i) => { if (v == null) return; if (v < low) { low = v; from = i; } if (low < 70 && v <= 180 && v - low > best.rise) best = { rise: v - low, lo: low, hi: v, a: from, b: i }; });
  return best;
}

export function slidesFor(d: Dataset, y: string): Slide[] {
  const runs = d.runs.filter((r) => r.date.startsWith(y)); const out: Slide[] = [];
  const add = (c: Partial<Card> & Pick<Card, 'style' | 'title'>, run?: Run) => out.push({ run, card: { size: 'story', back: 'dark', photo: null, facts: [], own: [], yaw: null, runs: run ? [run] : runs, p: 1, spin: 0, ...c } });
  const pick = (rs: Run[], single: boolean, ...keys: string[]) => { const all = factsFor(rs, single); return keys.map((k) => all.find((f) => f[0] === k)).filter((f): f is Fact => !!f); };
  const miles = runs.reduce((s, r) => s + r.miles, 0); const hours = Math.round(runs.reduce((s, r) => s + r.minutes, 0) / 60);
  const name = (r: Run) => titleOf(d, r); const when = (r: Run) => day(r);

  add({ style: 'lines', title: `${y}, one line per run`, sub: 'As long as its distance, colored by blood sugar', own: pick(runs, false, 'runs', 'miles') });
  add({ style: 'routes', title: `${miles.toFixed(1)} miles`, sub: `${plural(runs.length, 'run')} and ${plural(hours, 'hour')} on my feet`, own: [] });

  const perPlace = d.places.map((p, i) => ({ name: p.name, runs: runs.filter((r) => r.place === i) })).filter((p) => p.runs.length).sort((a, b) => b.runs.length - a.runs.length || b.runs[0].miles - a.runs[0].miles);
  if (perPlace.length > 1) add({ style: 'list', title: plural(perPlace.length, 'place'), sub: perPlace.length > 10 ? 'The ten I ran in most' : 'Where I ran, most often first', list: perPlace.slice(0, 10).map((p) => [p.name, plural(p.runs.length, 'run')]) });

  const longest = runs.reduce((a, r) => (r.miles > a.miles ? r : a));
  add({ style: 'wall', title: 'My longest run', sub: `${name(longest)}, ${when(longest)}`, own: pick([longest], true, 'miles', 'time', 'range') }, longest);

  const steady = runs.filter((r) => r.miles >= 5 && covered(r) && r.inRange === 100).sort((a, b) => spread(a) - spread(b))[0];
  if (steady) { const g = steady.track.g.filter((v): v is number => v != null); add({ style: 'ring', title: 'My steadiest run', sub: `${when(steady)}. Between ${Math.min(...g)} and ${Math.max(...g)} the whole way.`, own: pick([steady], true, 'miles', 'avg', 'range') }, steady); }

  const back = runs.map((r) => ({ r, c: comeback(r) })).sort((a, b) => b.c.rise - a.c.rise)[0];
  if (back && back.c.rise >= 30) {
    const { r, c } = back; const mi = r.track.mi;
    add({ style: 'route', title: 'My biggest comeback', sub: `${when(r)}. From ${c.lo} at mile ${mi[c.a].toFixed(1)} to ${c.hi} at mile ${mi[c.b].toFixed(1)}.`, own: pick([r], true, 'miles', 'change', ...(factsFor([r], true).some((f) => f[0] === 'carbs') ? ['carbs'] : ['range'])) }, r);
  }

  const races = runs.filter((r) => r.race);
  if (races.length) {
    const marathons = races.every((r) => r.miles >= 26); const fast = races.reduce((a, r) => (r.minutes < a.minutes ? r : a));
    add({ style: 'list', title: plural(races.length, marathons ? 'marathon' : 'race'), sub: races.length > 1 && marathons ? `Fastest: ${name(fast)}` : 'And how long it took', list: races.map((r) => [name(r).replace(/ Marathon$/, ''), hms(r.minutes)]) });
  }

  const often = d.routes.map((q, i) => ({ q, runs: runs.filter((r) => r.route === i) })).sort((a, b) => b.runs.length - a.runs.length)[0];
  if (often && often.runs.length > 2) add({ style: 'lines', title: 'My usual route', sub: `${often.q.name}, ${often.runs.length} times`, runs: often.runs, own: pick(often.runs, false, 'miles', 'avg', 'lows') });

  const months = [...new Set(runs.map((r) => r.date.slice(0, 7)))].map((m) => { const rs = runs.filter((r) => r.date.startsWith(m)); return { rs, v: Number(factsFor(rs, false).find((f) => f[0] === 'range')?.[2].replace('%', '') ?? NaN) }; }).filter((m) => m.rs.length > 3 && m.v === m.v);
  const all = pick(runs, false, 'range')[0];
  if (all && months.length > 1) { const best = months.reduce((a, m) => (m.v > a.v ? m : a)); add({ style: 'calendar', title: `${all[2]} in range`, sub: `While running. Best month: ${day(best.rs[0], { month: 'long' })}, at ${best.v}%.`, own: pick(runs, false, 'avg', 'lows') }); }

  add({ style: 'wheel', title: `My ${y} in blood sugar`, own: pick(runs, false, 'runs', 'miles', 'range', 'longest') });
  return out;
}

// ----------------------------------------------------------------- player

const reach = (ms: number) => { const q = Math.min(1, ms / DRAW); return 1 - (1 - q) ** 2; };
function drawSlide(i: number, ms: number) { const { card } = slides[i]; card.p = reach(ms); card.spin = card.style === 'wall' ? 1 - (1 - Math.min(1, ms / (DRAW * 1.3))) ** 2 : 0; paint(canvas, card); }
function draw() {
  drawSlide(at, calm ? STAY : t);
  $('recapBars').querySelectorAll<HTMLElement>('i').forEach((b, i) => b.style.setProperty('--f', String(i < at ? 1 : i > at ? 0 : calm ? 1 : Math.min(1, t / STAY))));
}
function show(i: number) {
  at = Math.max(0, Math.min(slides.length - 1, i)); t = 0; const { card, run } = slides[at];
  $('recapSay').textContent = [card.title, card.sub ?? '', ...(card.own ?? []).map(([, , v, u]) => `${v} ${u}`), ...(card.list ?? []).map((l) => l.join(' '))].filter(Boolean).join('. ');
  $('recapOpenRun').hidden = !run; $<HTMLButtonElement>('recapBack').disabled = !at; $('recapNext').textContent = at === slides.length - 1 ? 'Start over' : 'Next'; $('recapNote').textContent = '';
  last = performance.now(); draw();
}
function run() {
  cancelAnimationFrame(raf); last = performance.now();
  const tick = (now: number) => {
    if ($('recap').hidden || stopFilm) return;
    // The picture always finishes arriving; Pause only stops it moving on.
    if (playing || t < DRAW * 1.3) { t += Math.min(100, now - last); draw(); }
    last = now;
    if (t >= STAY && playing) { if (at < slides.length - 1) show(at + 1); else { playing = false; label(); } }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}
function label() { $('recapPause').textContent = playing ? 'Pause' : 'Play'; }
const step = (d: number) => { if (stopFilm) return; show(at + d > slides.length - 1 ? 0 : at + d); };

export async function openRecap(d: Dataset, y: string, a: typeof act) {
  await ready(); act = a; year = y; slides = slidesFor(d, y); playing = !calm;
  $('recapBars').replaceChildren(...slides.map(() => document.createElement('i')));
  $('recapVideo').hidden = !videoType(); $('recapLink').hidden = !a.link(y);
  $('recap').hidden = false; document.body.classList.add('covered'); label(); show(0); run(); act.go(y);
  $('recapNext').focus({ preventScroll: true });
  if (import.meta.env.DEV) (window as unknown as { __recap: unknown }).__recap = { slides, show, pause: () => { playing = false; label(); }, still: (i: number) => { show(i); t = STAY; draw(); } };
}
function close() { stopFilm?.(); playing = false; cancelAnimationFrame(raf); $('recap').hidden = true; document.body.classList.remove('covered'); act.go(null); }

$('recapClose').onclick = close;
$('recapNext').onclick = () => step(1);
$('recapBack').onclick = () => step(-1);
$('recapPause').onclick = () => { playing = !playing; if (playing && t >= STAY) show(at === slides.length - 1 ? 0 : at); label(); };
$('recapOpenRun').onclick = () => { const r = slides[at].run!; close(); act.open(r); };
const note = (s: string) => { $('recapNote').textContent = s; };
$('recapSave').onclick = () => { playing = false; label(); drawSlide(at, STAY); canvas.toBlob((b) => { void save(b!, `t1dmap-${year}-${at + 1}.png`).then(note); }, 'image/png'); };
$('recapLink').onclick = async () => { const l = act.link(year)!; try { await navigator.clipboard.writeText(l); $('recapNote').textContent = 'Link copied'; } catch { $('recapNote').textContent = l; } };
$('recapVideo').onclick = () => {
  if (stopFilm) { stopFilm(); return; }
  const each = 4000; const locked = [...$('recap').querySelectorAll('button')].filter((b) => !['recapVideo', 'recapClose'].includes(b.id) && !b.disabled); locked.forEach((b) => { b.disabled = true; });
  $('recapVideo').textContent = 'Stop'; $('recapNote').textContent = `Recording. Keep this tab open for ${Math.round((slides.length * each) / 1000)} seconds.`;
  cancelAnimationFrame(raf);
  const take = film(canvas, slides.length * each, (ms) => { at = Math.min(slides.length - 1, Math.floor(ms / each)); t = ms - at * each; drawSlide(at, t); $('recapBars').querySelectorAll<HTMLElement>('i').forEach((b, i) => b.style.setProperty('--f', String(i < at ? 1 : i > at ? 0 : t / each))); });
  stopFilm = take.stop;
  void take.done.then((v) => {
    stopFilm = null; locked.forEach((b) => { b.disabled = false; }); $('recapVideo').textContent = 'Save as video'; playing = false; label();
    if ($('recap').hidden) return;
    show(at); t = STAY; draw(); run();
    note(''); if (v) void save(v.blob, `t1dmap-${year}.${v.ext}`).then(note);
  });
};
// Tap the left third to go back, anywhere else to go on; or swipe.
let down: number | null = null;
canvas.onpointerdown = (e) => { down = e.clientX; };
canvas.onpointerup = (e) => {
  if (down == null) return; const moved = e.clientX - down; down = null; const b = canvas.getBoundingClientRect();
  step(Math.abs(moved) > 40 ? (moved < 0 ? 1 : -1) : e.clientX - b.left < b.width / 3 ? -1 : 1);
};
canvas.onpointercancel = () => { down = null; };
addEventListener('keydown', (e) => {
  if ($('recap').hidden) return;
  if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); }
  if (e.key === 'ArrowRight') step(1);
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); $('recapPause').click(); }
});

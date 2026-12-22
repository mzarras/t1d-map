/** Two runs, one clock. Each gets its own map; whoever is further along is winning. */
import { clockOf, day, hms, indexAt, titleOf, valueAt, type Dataset, type Run } from './data';
import { calm, createMap, mapped, type MapView } from './map';
import { INTRO, OUTRO, Replay } from './replay';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
interface Side { run: Run; view: MapView; replay: Replay; root: HTMLElement; pick: HTMLSelectElement }

let sides: Side[] = []; let data: Dataset; let t = 0; let playing = false; let raf = 0; let last = 0; let speed = 1; let whole = calm; let D = 70; let loads = 0;
let changed: (a: Run, b: Run) => void = () => {}; let closed: () => void = () => {};
const end = () => INTRO + D + OUTRO;
const names = () => { const [a, b] = sides.map((s) => s.run.title ?? day(s.run)); return a === b ? sides.map((s) => day(s.run, { month: 'long', day: 'numeric', year: 'numeric' })) : [a, b]; };

/** The most telling opponent: same route, then another race, then the nearest distance. */
export function rivalFor(d: Dataset, r: Run): Run | null {
  const rest = d.runs.filter((q) => q !== r && mapped(q));
  const pool = [rest.filter((q) => r.route != null && q.route === r.route), rest.filter((q) => r.race && q.race), rest].find((p) => p.length) ?? [];
  // Among equals, the one whose blood sugar went most differently.
  const near = Math.min(...pool.map((q) => Math.abs(q.miles - r.miles)));
  return pool.filter((q) => Math.abs(q.miles - r.miles) <= near + 0.4).sort((a, b) => Math.abs((b.inRange ?? 0) - (r.inRange ?? 0)) - Math.abs((a.inRange ?? 0) - (r.inRange ?? 0)))[0] ?? null;
}

/** Who leads at `min` minutes, and by how much time over the ground both have to cover. */
export function gapAt(a: Run, b: Run, min: number): { leader: 0 | 1; by: number; over: boolean } {
  const runs = [a, b]; const shared = Math.min(a.track.mi.at(-1)!, b.track.mi.at(-1)!);
  const at = runs.map((r) => Math.min(shared, valueAt(r.track.mi, indexAt(clockOf(r), min))));
  const when = (r: Run, m: number) => valueAt(clockOf(r), indexAt(r.track.mi, m));
  const over = at.every((m) => m >= shared - 1e-6);
  const leader = (over ? when(a, shared) <= when(b, shared) : at[0] >= at[1]) ? 0 : 1;
  const behind = at[1 - leader];
  return { leader, by: over ? Math.abs(when(a, shared) - when(b, shared)) : Math.max(0, min - when(runs[leader], behind)), over };
}

function draw() {
  if (sides.length < 2 || sides.some((s) => !s.replay.open)) return;
  const [a, b] = sides.map((s) => s.run); const total = Math.max(a.minutes, b.minutes); const min = Math.max(0, Math.min(1, (t - INTRO) / D)) * total;
  for (const s of sides) {
    if (t < INTRO) s.replay.pose('intro', t);
    else if (t <= INTRO + D) s.replay.pose('run', indexAt(clockOf(s.run), min));
    else s.replay.pose('outro', t - INTRO - D);
  }
  const [na, nb] = names(); const g = gapAt(a, b, min); const lead = [na, nb][g.leader];
  $('duelGap').textContent = min <= 0 ? `${na} against ${nb}` : g.over ? `${lead} wins by ${hms(g.by)}` : g.by < 1 / 60 ? 'Level' : `${lead} leads by ${hms(g.by)}`;
  $('duelClock').textContent = hms(min);
  $<HTMLInputElement>('duelScrub').value = String(Math.round((min / total) * 1000)); $('duelScrub').setAttribute('aria-valuetext', hms(min));
}
function buttons() { $('duelPlay').textContent = playing ? 'Pause' : t >= end() ? 'Race again' : 'Play'; $('duelView').textContent = whole ? 'Follow runners' : 'See whole runs'; }
function play() {
  if (t >= end()) t = INTRO;
  playing = true; last = performance.now(); cancelAnimationFrame(raf);
  const tick = (now: number) => {
    if (!playing) return;
    t = Math.min(end(), t + Math.min(0.1, (now - last) / 1000) * (t > INTRO && t < INTRO + D ? speed : 1)); last = now; draw();
    if (t >= end()) pause(); else raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick); buttons();
}
function pause() { playing = false; cancelAnimationFrame(raf); buttons(); }

function makeSide(run: Run, n: number): Side {
  const pane = document.createElement('div'); pane.className = 'pane';
  const mapEl = document.createElement('div'); mapEl.className = 'pane-map';
  const root = $('replay').cloneNode(true) as HTMLElement; root.removeAttribute('id'); root.hidden = true; root.setAttribute('aria-label', n ? 'Second run' : 'First run');
  const pick = document.createElement('select'); pick.setAttribute('aria-label', n ? 'Second run' : 'First run');
  pick.append(...data.runs.filter(mapped).reverse().map((r) => new Option(`${day(r, { month: 'short', day: 'numeric' })}, ${r.title ?? titleOf(data, r)}${r.title || r.route == null ? '' : `, ${r.miles.toFixed(1)} mi`}`, r.slug)));
  root.querySelector('header > div')!.prepend(pick);
  pane.append(mapEl, root); $('duelPanes').append(pane);
  const view = createMap(mapEl, true); const replay = new Replay(view.map!, root, true); // only opened once the main map works
  view.whenBroken((why) => { pause(); $('duelGap').textContent = why.replace(' The runs and charts still work.', ''); });
  const side = { run, view, replay, root, pick };
  pick.onchange = () => { side.run = data.runs.find((r) => r.slug === pick.value)!; load(); };
  return side;
}

/** Put both runs on their maps and go back to the start line. */
function load() {
  pause(); t = 0; const mine = ++loads;
  D = Math.max(45, Math.min(80, 34 + Math.max(...sides.map((s) => s.run.miles)) * 1.8));
  changed(sides[0].run, sides[1].run); draw(); let left = sides.length;
  for (const s of sides) {
    s.pick.value = s.run.slug;
    s.view.whenReady(() => {
      if (mine !== loads) return;
      s.replay.close(); s.replay.start(s.run, [], '', () => {}); s.replay.whole = whole;
      if (s.root.clientWidth < 760) s.view.map!.setPadding({ top: s.root.clientHeight * 0.16, bottom: 0, left: 0, right: 0 }); // clear of the picker and credits
      if (!--left) { draw(); play(); }
    });
  }
}

export function openDuel(d: Dataset, a: Run, b: Run, onChange: typeof changed, onClose: () => void) {
  if (sides.length) return;
  data = d; changed = onChange; closed = onClose; whole = calm; speed = 1; $<HTMLSelectElement>('duelSpeed').value = '1';
  $('duel').hidden = false; document.body.classList.add('covered');
  sides = [a, b].map(makeSide); load(); $('duelPlay').focus({ preventScroll: true });
  if (import.meta.env.DEV) (window as unknown as { __duel: unknown }).__duel = { sides, to: (v: number) => { pause(); t = v; draw(); }, end, gapAt };
}
function close() {
  pause(); loads++; for (const s of sides) { s.replay.close(); s.view.map?.remove(); }
  sides = []; $('duelPanes').replaceChildren(); $('duel').hidden = true; document.body.classList.remove('covered'); closed();
}

$('duelClose').onclick = close;
$('duelPlay').onclick = () => (playing ? pause() : play());
$<HTMLSelectElement>('duelSpeed').onchange = (e) => { speed = Number((e.target as HTMLSelectElement).value); };
$('duelView').onclick = () => { whole = !whole; sides.forEach((s) => { s.replay.whole = whole; }); buttons(); draw(); };
$<HTMLInputElement>('duelScrub').oninput = (e) => { pause(); t = INTRO + (Number((e.target as HTMLInputElement).value) / 1000) * D; draw(); buttons(); };
addEventListener('keydown', (e) => {
  if (!sides.length) return;
  if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); }
  if (e.key === ' ' && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement)) { e.preventDefault(); if (playing) pause(); else play(); }
});

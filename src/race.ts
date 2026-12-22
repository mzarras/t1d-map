/** A page for one race: how it went, mile by mile, with what was eaten and dosed. */
import { INK, clock, clockOf, day, hms, indexAt, mean, mmss, splitsOf, titleOf, valueAt, zone, type Dataset, type Run } from './data';
import { scene, ready } from './share';
import { mapped } from './map';

const view = document.getElementById('racePageView')!;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export interface Actions { replay(r: Run): void; duel(a: Run, b: Run): void; card(r: Run): void; link(r: Run): string | null; go(r: Run | null): void }

let observer: ResizeObserver | null = null;
export const racesOf = (d: Dataset) => d.runs.filter((r) => r.race);

export async function openRace(d: Dataset, r: Run, act: Actions) {
  await ready();
  observer?.disconnect();
  const races = racesOf(d).reverse(); const splits = splitsOf(r); const t = clockOf(r); const total = r.track.mi.at(-1)!;
  const half = valueAt(t, indexAt(r.track.mi, total / 2)); const second = r.minutes - half; const diff = Math.abs(second - half);
  const sugar = (from: number, to: number) => { const g = mean(r.track.g.slice(from, to)); return g == null ? '' : `, averaging ${Math.round(g)} mg/dL`; };
  const mid = Math.round(indexAt(r.track.mi, total / 2));
  const fuel = r.fuel ?? []; const on = fuel.filter(([m]) => m >= 0); const before = fuel.filter(([m]) => m < 0);
  const carbs = on.reduce((s, f) => s + f[1], 0); const units = on.reduce((s, f) => s + f[2], 0); const hr = mean(r.track.hr);
  const at = (m: number) => valueAt(r.track.mi, indexAt(r.track.min, m));
  const dose = ([, c, u]: [number, number, number]) => [c ? `${c} g carbs` : '', u ? `${u} units insulin` : ''].filter(Boolean).join(' and ');
  const others = races.filter((q) => q !== r);
  const fact = (v: string, l: string) => `<div><dd>${v}</dd><dt>${l}</dt></div>`;
  view.innerHTML = `
    <div class="page-in">
      <nav><div>${races.length > 1 ? races.map((q) => `<button data-race="${esc(q.race!)}" aria-pressed="${q === r}">${esc(titleOf(d, q))} ${q.date.slice(0, 4)}</button>`).join('') : ''}</div><button data-do="close">Close</button></nav>
      <header>
        <h1>${esc(titleOf(d, r))}</h1>
        <p>${[day(r, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }), clock(r.hour), r.tempF == null ? '' : `${r.tempF}°F`].filter(Boolean).join(', ')}</p>
        <div class="actions">${mapped(r) ? '<button data-do="replay" class="primary">Replay in 3D</button>' : ''}${others.filter((q) => mapped(q) && mapped(r)).map((q) => `<button data-duel="${esc(q.slug)}">Race against ${esc(titleOf(d, q))}</button>`).join('')}<button data-do="card">Share card</button>${act.link(r) ? '<button data-do="link">Copy link</button>' : ''}<span role="status" data-note></span></div>
      </header>
      <canvas class="hero" tabindex="0" role="img" aria-label="The route as a wall, as tall as blood sugar. Left and right arrows turn it."></canvas>
      <dl class="big">${[fact(hms(r.minutes), 'time on the watch'), fact(mmss(r.pace), 'per mile'), fact(r.inRange == null ? '–' : `${r.inRange}%`, 'in range'), fact(r.g0 == null ? '–' : `${r.g0} to ${r.g1}`, 'mg/dL, start to finish'), hr == null ? '' : fact(String(Math.round(hr)), 'average bpm'), carbs ? fact(`${carbs} g`, 'carbs during') : '', r.climbFt == null ? '' : fact(`${r.climbFt.toLocaleString('en-US')} ft`, 'climbed')].join('')}</dl>
      ${r.notes ? `<section class="notes">${r.notes.split(/\n{2,}/).map((p) => `<p>${esc(p)}</p>`).join('')}</section>` : ''}
      <section>
        <h2>Second half ${diff < 0.25 ? 'level with the first' : `${hms(diff)} ${second > half ? 'slower' : 'faster'}`}</h2>
        <p>First half in ${hms(half)}${sugar(0, mid)}. Second half in ${hms(second)}${sugar(mid, r.track.g.length)}.</p>
        <p class="read" data-read>&nbsp;</p>
        <div class="panels"><canvas role="img" aria-label="Blood sugar, pace, heart rate and elevation by mile. The table below has the same numbers."></canvas></div>
      </section>
      ${r.fuel ? `<section><h2>${on.length || before.length ? 'Fuel' : 'Nothing logged'}</h2>
        <p>${on.length ? `${carbs} g of carbs${carbs ? `, or ${Math.round(carbs / (r.minutes / 60))} g an hour,` : ''} and ${units.toFixed(1)} units of insulin during the race.` : 'No carbs or insulin logged during the race.'}</p>
        <ul class="fuel">${[...before.map((f) => `<li><b>${Math.round(-f[0])} min before</b>${dose(f)}</li>`), ...on.map((f) => `<li><b>Mile ${at(f[0]).toFixed(1)}</b>${dose(f)}</li>`)].join('')}</ul></section>` : ''}
      <section><h2>Mile by mile</h2>
        <div class="scroll"><table><thead><tr><th>Mile</th><th>Pace</th><th>Blood sugar</th><th>Low to high</th>${hr == null ? '' : '<th>Heart rate</th>'}<th>Climb</th>${on.length ? '<th>Fuel</th>' : ''}</tr></thead><tbody>
        ${splits.map((s) => `<tr><td>${s.miles > 0.95 ? s.mile : (s.mile - 1 + s.miles).toFixed(1)}</td><td>${mmss(s.pace)}</td><td>${s.g == null ? '–' : `<i style="background:${zone(s.g)}"></i>${Math.round(s.g)}`}</td><td>${s.lo == null ? '–' : `${s.lo} to ${s.hi}`}</td>${hr == null ? '' : `<td>${s.hr == null ? '–' : Math.round(s.hr)}</td>`}<td>${Math.round(s.climb)} ft</td>${on.length ? `<td>${dose([0, s.carbs, +s.units.toFixed(1)])}</td>` : ''}</tr>`).join('')}
        </tbody></table></div>
        <p>Personal data, not medical advice.</p>
      </section>
    </div>`;
  const again = !view.hidden; view.hidden = false; view.scrollTop = 0;
  if (again) view.querySelector<HTMLElement>('[data-race][aria-pressed="true"]')?.focus({ preventScroll: true }); document.body.classList.add('covered');
  act.go(r);

  const note = (s: string) => { view.querySelector('[data-note]')!.textContent = s; };
  view.onclick = async (e) => {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    if (b.dataset.race) void openRace(d, races.find((q) => q.race === b.dataset.race)!, act);
    else if (b.dataset.duel) act.duel(r, d.runs.find((q) => q.slug === b.dataset.duel)!);
    else if (b.dataset.do === 'close') closeRace(act);
    else if (b.dataset.do === 'replay') { closeRace(act); act.replay(r); }
    else if (b.dataset.do === 'card') act.card(r);
    else if (b.dataset.do === 'link') { const l = act.link(r)!; try { await navigator.clipboard.writeText(l); note('Link copied'); } catch { note(l); } }
  };
  onkeydownPage = (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]') && document.getElementById('duel')!.hidden) { e.stopImmediatePropagation(); closeRace(act); } };

  // The wall turns by hand.
  const hero = view.querySelector<HTMLCanvasElement>('.hero')!; let yaw: number | null = null; let shown = 0; let grab: { x: number; yaw: number } | null = null;
  const wall = () => { shown = scene(hero, mapped(r) ? 'wall' : 'ring', [r], { yaw }); };
  hero.onpointerdown = (e) => { hero.setPointerCapture(e.pointerId); grab = { x: e.clientX, yaw: shown }; };
  hero.onpointermove = (e) => { if (grab) { yaw = grab.yaw + ((e.clientX - grab.x) / hero.clientWidth) * Math.PI * 1.5; requestAnimationFrame(wall); } };
  hero.onpointerup = hero.onpointercancel = () => { grab = null; };
  hero.onkeydown = (e) => { const q = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (q) { e.preventDefault(); yaw = shown + q * 0.12; wall(); } };

  const chart = view.querySelector<HTMLCanvasElement>('.panels canvas')!; let over: number | null = null;
  const plot = () => panels(chart, r, over);
  chart.onpointermove = (e) => { const b = chart.getBoundingClientRect(); const m = ((e.clientX - b.left - GUT) / (b.width - GUT - 10)) * total; over = Math.round(indexAt(r.track.mi, Math.max(0, Math.min(total, m)))); plot(); read(); };
  chart.onpointerleave = () => { over = null; plot(); read(); };
  const read = () => {
    const i = over; const k = r.track; view.querySelector('[data-read]')!.textContent = i == null ? '\u00a0'
      : [`Mile ${k.mi[i].toFixed(1)}`, `${hms(t[i])} in`, k.g[i] == null ? 'no reading' : `${k.g[i]} mg/dL`, `${mmss(paceNear(r)[i])} a mile`, k.hr[i] == null ? '' : `${k.hr[i]} bpm`].filter(Boolean).join(', ');
  };
  observer = new ResizeObserver(() => { wall(); plot(); }); observer.observe(hero); observer.observe(chart);
}
let onkeydownPage: ((e: KeyboardEvent) => void) | null = null;
addEventListener('keydown', (e) => { if (!view.hidden) onkeydownPage?.(e); });

export function closeRace(act: Actions) {
  observer?.disconnect(); view.hidden = true; view.replaceChildren(); document.body.classList.remove('covered'); act.go(null);
}

// ------------------------------------------------------------------ chart

const GUT = 52;
const paces = new WeakMap<Run, number[]>();
/** Pace over the surrounding quarter mile, in minutes per mile. */
function paceNear(r: Run): number[] {
  let p = paces.get(r);
  if (!p) { const t = clockOf(r); const { mi } = r.track; const n = mi.length - 1; p = mi.map((m) => { const a = indexAt(mi, Math.max(0, m - 0.12)); const b = indexAt(mi, Math.min(mi[n], m + 0.12)); return (valueAt(t, b) - valueAt(t, a)) / Math.max(0.01, valueAt(mi, b) - valueAt(mi, a)); }); paces.set(r, p); }
  return p;
}

/** Four panels, one mile axis. */
function panels(c: HTMLCanvasElement, r: Run, over: number | null) {
  const w = c.clientWidth; const h = c.clientHeight; const d = devicePixelRatio; if (!w) return;
  if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
  const x = c.getContext('2d')!; x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, h); x.font = '500 13px Barlow, sans-serif'; x.textBaseline = 'middle'; x.lineJoin = 'round'; x.lineCap = 'round';
  const k = r.track; const total = k.mi.at(-1)!; const X = (m: number) => GUT + (m / total) * (w - GUT - 10);
  const pace = paceNear(r); const usual = r.pace; const alt = k.alt.map((a) => (a == null ? null : a * 3.28084));
  const rows: { name: string; v: (number | null)[]; share: number; lo: number; hi: number; ticks: [number, string][]; flip?: boolean; zone?: boolean }[] = [
    { name: 'Blood sugar', v: k.g, share: 0.46, lo: 40, hi: Math.max(200, ...k.g.map((q) => q ?? 0)) + 12, ticks: [[70, '70'], [180, '180']], zone: true },
    { name: 'Pace', v: pace.map((q) => Math.max(usual * 0.82, Math.min(q, usual * 1.4))), share: 0.2, lo: usual * 0.8, hi: usual * 1.4, ticks: [[usual, mmss(usual)]], flip: true },
  ];
  const seen = (a: (number | null)[]) => a.filter((q): q is number => q != null);
  if (seen(k.hr).length) { const s = seen(k.hr); const m = Math.round(mean(s)!); rows.push({ name: 'Heart rate', v: k.hr, share: 0.2, lo: Math.min(...s) - 5, hi: Math.max(...s) + 5, ticks: [[m, String(m)]] }); }
  if (seen(alt).length) { const s = seen(alt); const lo = Math.min(...s); const hi = Math.max(...s); rows.push({ name: 'Elevation', v: alt, share: 0.14, lo: lo - 5, hi: Math.max(hi, lo + 60) + 5, ticks: [[hi, `${Math.round(hi)} ft`]] }); }
  const sum = rows.reduce((s, q) => s + q.share, 0); const room = h - 26; let y = 0;
  x.fillStyle = INK.soft; x.textAlign = 'center'; const step = [1, 2, 5].find((s) => (total / s) * 44 < w) ?? 5;
  for (let m = step; m <= total; m += step) x.fillText(m === step ? `mile ${m}` : String(m), X(m), h - 9);
  for (const row of rows) {
    const rh = (row.share / sum) * room; const top = y + 24; const bot = y + rh - 6; const Y = (v: number) => { const q = (v - row.lo) / (row.hi - row.lo); return row.flip ? top + q * (bot - top) : bot - q * (bot - top); };
    x.textAlign = 'left'; x.fillStyle = INK.soft; x.fillText(row.name, GUT, y + 12);
    if (row.zone) { x.fillStyle = 'rgba(59,143,106,.16)'; x.fillRect(GUT, Y(180), w - GUT - 10, Y(70) - Y(180)); }
    x.textAlign = 'right'; x.fillStyle = INK.soft;
    for (const [v, l] of row.ticks) { x.fillText(l, GUT - 8, Y(v)); if (!row.zone) { x.fillStyle = INK.line; x.fillRect(GUT, Y(v), w - GUT - 10, 1); x.fillStyle = INK.soft; } }
    x.lineWidth = row.zone ? 3 : 1.8;
    for (let i = 1; i < row.v.length; i++) { const a = row.v[i - 1]; const b = row.v[i]; if (a == null || b == null) continue; x.strokeStyle = row.zone ? zone(b) : '#c4d0cd'; x.beginPath(); x.moveTo(X(k.mi[i - 1]), Y(a)); x.lineTo(X(k.mi[i]), Y(b)); x.stroke(); }
    if (row.zone) {
      let lastX = -99; let lift = 0;
      for (const [m, g, u] of r.fuel ?? []) {
        if (m < 0) continue; const i = Math.round(indexAt(k.min, m)); const px = X(k.mi[i]); const v = k.g[i] ?? 110; lift = px - lastX < 46 ? (lift + 1) % 3 : 0; lastX = px;
        const ty = Math.max(y + 32, Y(v) - 22 - lift * 16); x.strokeStyle = INK.ink; x.lineWidth = 1.2; x.beginPath(); x.moveTo(px, Y(v) - 4); x.lineTo(px, ty + 8); x.stroke();
        x.textAlign = 'center'; x.strokeStyle = INK.ground; x.lineWidth = 4; const l = g ? `${g} g` : `${u} u`; x.strokeText(l, px, ty); x.fillStyle = INK.ink; x.fillText(l, px, ty);
      }
    }
    if (over != null && row.v[over] != null) { x.fillStyle = INK.ink; x.beginPath(); x.arc(X(k.mi[over]), Y(row.v[over]!), 4.5, 0, 7); x.fill(); }
    y += rh;
  }
  if (over != null) { x.fillStyle = INK.soft; x.globalAlpha = 0.5; x.fillRect(X(k.mi[over]), 18, 1, room - 20); x.globalAlpha = 1; }
}

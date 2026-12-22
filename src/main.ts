// One selection drives three linked views: the year of runs, the map, the trace.
import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow-condensed/latin-500.css';
import '@fontsource/barlow-condensed/latin-600.css';
import './style.css';
import { INK, NO_FILTERS, RANGES, clock, dateSpan, day, loadSite, longTime, matches, median, mmss, slopes, titleOf as nameOf, ROOT, zone, type Dataset, type Filters, type Run } from './data';
import { RISE, calm, createMap, mapped, trendColor, type ColorBy } from './map';
import { covered, guard, watchLayers } from './layers';
import type { Replay } from './replay';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const rows = $('rows');
const phone = matchMedia('(max-width: 760px)');

let data: Dataset = { runs: [], places: [], routes: [] };
let site: Dataset | null = null; // kept while a visitor looks at their own runs
let filters: Filters = { ...NO_FILTERS };
let shown: Run[] = [];
let picked: Run | null = null;
let hovered: Run | null = null;
let scrub: number | null = null; // index into the picked run
let by: ColorBy = 'glucose';
let reveal = 0;
let replay: Replay | null = null;

const view = createMap('map');
const { map } = view;
const focus = () => picked ?? hovered;
let bannerTimer = 0;
const banner = (s: string, ms = 0) => {
  clearTimeout(bannerTimer); $('banner').textContent = s; $('banner').hidden = !s;
  if (ms) bannerTimer = window.setTimeout(() => banner(''), ms);
};
$('banner').onclick = () => banner('');
let mapBroken = '';
view.whenBroken((why) => { mapBroken = why; banner(why); });
// A view's code is fetched when first opened, so it can fail on a bad connection or after an update.
addEventListener('unhandledrejection', (e) => { if (/import|module script|preload/i.test(String(e.reason?.message))) banner("That part of the site didn't load. Check your connection and reload the page."); });
const titleOf = (r: Run) => nameOf(data, r);
/** The address names what's open, so any view can be shared. Visitors' own runs never get one. */
const address = (path: string) => { if (data === site || !site) history.replaceState(history.state, '', ROOT + path); };
const linkTo = (path: string) => (site && data !== site ? null : location.origin + ROOT + path);

// ----------------------------------------------------------------- filters

function options(sel: HTMLSelectElement, all: string, list: [string, string][]) {
  sel.replaceChildren(new Option(all, ''), ...list.map(([v, l]) => new Option(l, v)));
}

function buildFilters() {
  const form = $('filters');
  form.replaceChildren();
  const add = (key: keyof Filters, all: string, list: [string, string][]) => {
    if (list.length < 2) return;
    const s = document.createElement('select');
    s.dataset.key = key; s.setAttribute('aria-label', all);
    options(s, all, list);
    s.value = filters[key];
    s.onchange = () => { filters[key] = s.value; if (key === 'dates' && s.value === 'custom') seedDates(); apply(true); };
    form.append(s);
    if (key === 'dates') form.append(dates);
  };
  const dates = document.createElement('span');
  dates.id = 'customDates';
  for (const [k, l] of [['from', 'From'], ['to', 'to']] as const) {
    const i = document.createElement('input');
    i.type = 'date'; i.id = k; i.setAttribute('aria-label', l === 'to' ? 'To date' : 'From date');
    i.onchange = () => { filters[k] = i.value; apply(true); };
    dates.append(l, i);
  }
  const years = [...new Set(data.runs.map((r) => r.date.slice(0, 4)))].reverse();
  const count = (k: 'place' | 'route', i: number) => data.runs.filter((r) => r[k] === i).length;
  add('dates', 'All dates', [...years.map((y): [string, string] => [y, y]), ['d30', 'Last 30 days'], ['d90', 'Last 90 days'], ['custom', 'Choose dates…']]);
  add('place', 'All places', data.places.map((p, i): [string, string] => [String(i), `${p.name} (${count('place', i)})`]));
  add('route', 'All routes', data.routes.map((p, i): [string, string] => [String(i), `${p.name} (${count('route', i)})`]));
  for (const k of ['start', 'time', 'temp', 'pace', 'length'] as const) {
    if (data.runs.some((r) => RANGES[k].of(r) != null)) add(k, RANGES[k].label, RANGES[k].ranges.map(([v, l]) => [v, l]));
  }
  const reset = document.createElement('button');
  reset.type = 'button'; reset.id = 'reset'; reset.textContent = 'Clear filters';
  reset.onclick = () => { filters = { ...NO_FILTERS }; apply(true); };
  form.append(reset);
}
function seedDates() { filters.from ||= data.runs[0].date; filters.to ||= data.runs.at(-1)!.date; }

function apply(move = false) {
  shown = data.runs.filter((r) => matches(r, filters));
  $('filters').querySelectorAll('select').forEach((s) => { const v = filters[s.dataset.key as keyof Filters]; s.value = v; s.classList.toggle('on', !!v); });
  $('customDates').hidden = filters.dates !== 'custom';
  $<HTMLInputElement>('from').value = filters.from; $<HTMLInputElement>('to').value = filters.to;
  const active = Object.values(filters).some(Boolean);
  $('reset').hidden = !active;
  $('totals').textContent = `${shown.length} run${shown.length === 1 ? '' : 's'}, ${shown.reduce((s, r) => s + r.miles, 0).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} miles`;
  $('yearCard').textContent = active ? 'Poster of these' : 'Year poster';
  $<HTMLButtonElement>('yearCard').disabled = !shown.length;
  $('rows').style.setProperty('--rows-h', `${Math.max(120, Math.min(shown.length * 30, 760))}px`);
  if (move) { reveal = Infinity; pick(null); } else draw();
}

// ------------------------------------------------------------------ views

/** With everything selected, open on the place you run most, not on the whole globe. */
function frameShown(ms?: number) {
  if (!shown.length) return;
  const n = new Map<number, number>();
  shown.forEach((r) => n.set(r.place, (n.get(r.place) ?? 0) + 1));
  const main = [...n].sort((a, b) => b[1] - a[1])[0][0];
  view.whenReady(() => view.frame(shown.filter((r) => r.place === main), ms));
}

function ctx(id: string) {
  const c = $<HTMLCanvasElement>(id); const box = c.parentElement!; const w = box.clientWidth; const h = box.clientHeight; const d = devicePixelRatio;
  if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
  const g = c.getContext('2d')!;
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
  g.font = '500 13px Barlow, sans-serif'; g.textBaseline = 'middle';
  return { g, w, h };
}
const GUT = 38;
const rowHeight = (h: number) => Math.min(30, h / Math.max(1, shown.length));

function drawYear() {
  const { g, w, h } = ctx('tapestry');
  const rh = rowHeight(h); const named = rh >= 17; const gut = named ? 62 : GUT;
  const longest = Math.max(1, ...shown.map((r) => r.miles));
  const f = focus(); let month = '';
  shown.forEach((r, n) => {
    const y = n * rh; const mo = day(r, { month: 'short' });
    if (named) { g.fillStyle = f === r ? INK.ink : INK.soft; g.fillText(day(r, { month: 'short', day: 'numeric' }), 4, y + rh / 2); }
    else if (mo !== month) { g.fillStyle = INK.soft; g.fillText(mo, 4, y + Math.max(rh / 2, 7)); }
    month = mo;
    g.globalAlpha = n >= reveal ? 0.05 : f && f !== r ? 0.28 : 1;
    const { mi, g: v } = r.track; const x = (m: number) => gut + (m / longest) * (w - gut);
    const bar = named ? Math.min(12, rh - 5) : Math.max(1.5, rh * 0.78);
    let from = 0;
    for (let k = 1; k <= mi.length; k++) { // batch runs of one colour into a single rect
      if (k < mi.length && zone(v[k]) === zone(v[from])) continue;
      g.fillStyle = zone(v[from]); g.fillRect(x(mi[from]), y + (rh - bar) / 2, x(mi[Math.min(k, mi.length - 1)]) - x(mi[from]), bar);
      from = k;
    }
    g.globalAlpha = 1;
    if (f === r && !named) { g.fillStyle = INK.ink; g.fillRect(gut - 6, y, 3, Math.max(3, rh)); }
  });
}

let axis = { max: 14, w: 1 };
function drawTrace() {
  const { g, w, h } = ctx('chart');
  const f = focus();
  const max = Math.max(1, ...(f ? [f] : shown).map((r) => r.miles)); axis = { max, w };
  const scope = f ? data.runs.filter((r) => r === f || (f.route != null && r.route === f.route)) : shown;
  const top = Math.max(220, ...scope.map((r) => Math.max(...r.track.g.map((v) => v ?? 0)))) + 5;
  const X = (m: number) => GUT + (m / max) * (w - GUT - 8); const Y = (v: number) => 8 + (1 - (v - 40) / (top - 40)) * (h - 34);
  g.fillStyle = 'rgba(59,143,106,.13)'; g.fillRect(GUT, Y(180), w - GUT - 8, Y(70) - Y(180));
  g.fillStyle = INK.soft; g.textAlign = 'right';
  for (const v of [70, 180, ...(top > 260 ? [Math.floor(top / 50) * 50] : [])]) g.fillText(String(v), GUT - 8, Y(v));
  g.textAlign = 'center';
  const step = [1, 2, 5, 10].find((s) => (max / s) * 54 < w) ?? 10;
  for (let m = step; m <= max; m += step) g.fillText(m === step ? `mile ${m}` : String(m), X(m), h - 8);
  g.textAlign = 'left'; g.lineJoin = 'round'; g.lineCap = 'round';
  const path = (r: Run, width: number, flat?: string) => {
    const rise = !flat && f && by === 'trend' ? slopes(r).map(trendColor) : null; // one run's line matches the map
    const { mi, g: v } = r.track; let c = ''; g.lineWidth = width; g.beginPath();
    for (let k = 1; k < mi.length; k++) {
      if (v[k] == null || v[k - 1] == null) { c = ''; continue; }
      const next = flat ?? rise?.[k] ?? zone(v[k]);
      if (next !== c) { g.stroke(); g.beginPath(); g.strokeStyle = c = next; g.moveTo(X(mi[k - 1]), Y(v[k - 1]!)); }
      g.lineTo(X(mi[k]), Y(v[k]!));
    }
    g.stroke();
  };
  if (f) {
    // Other runs of this same route are the useful comparison; anything else is noise.
    g.globalAlpha = 0.9;
    data.runs.forEach((r) => { if (r !== f && f.route != null && r.route === f.route) path(r, 1, '#3a4d56'); });
    g.globalAlpha = 1; path(f, 3);
    if (picked && scrub != null && f.track.g[scrub] != null) {
      g.fillStyle = INK.ink; g.strokeStyle = INK.ground; g.lineWidth = 3;
      g.beginPath(); g.arc(X(f.track.mi[scrub]), Y(f.track.g[scrub]!), 7, 0, 7); g.fill(); g.stroke();
    }
  } else {
    g.globalAlpha = shown.length > 60 ? 0.5 : 0.8;
    shown.forEach((r, n) => { if (n < reveal) path(r, shown.length > 60 ? 1.2 : 1.8); });
    g.globalAlpha = 1;
  }
}

function say() {
  const f = focus();
  $('runActions').hidden = $('clear').hidden = !picked;
  if (!site) { $('headline').textContent = $('detail').textContent = ''; return; } // still loading
  $('rowNow').textContent = f ? `${day(f, { weekday: 'long', month: 'long', day: 'numeric' })}, ${f.miles.toFixed(1)} miles, run ${shown.indexOf(f) + 1} of ${shown.length}` : '';
  if (f) rows.setAttribute('aria-activedescendant', 'rowNow'); else rows.removeAttribute('aria-activedescendant');
  if (f) {
    const sugar = f.g0 == null ? 'no glucose readings' : `${f.g0} to ${f.g1} mg/dL`;
    $('headline').textContent = f.title ? `${f.title}: ${sugar}` : `${day(f, { weekday: 'long', month: 'long', day: 'numeric' })}: ${f.miles.toFixed(1)} miles, ${sugar}`;
    if (picked && scrub != null) {
      const t = f.track;
      $('detail').textContent = `Mile ${t.mi[scrub].toFixed(1)}, ${longTime(t.min[scrub])} in: ${t.g[scrub] ?? 'no'}${t.g[scrub] == null ? ' reading' : ' mg/dL'}${t.hr[scrub] ? `, ${t.hr[scrub]} bpm` : ''}`;
      return;
    }
    const carbs = f.fuel?.reduce((s, [, c]) => s + c, 0) ?? 0; const units = f.fuel?.reduce((s, [, , u]) => s + u, 0) ?? 0;
    $('detail').textContent = [
      f.title ? `${day(f)}, ${f.miles.toFixed(1)} miles` : '', `${mmss(f.pace)} a mile`, f.hr ? `${f.hr} bpm` : '', clock(f.hour), f.tempF == null ? '' : `${f.tempF}°F`,
      f.inRange == null ? '' : `${f.inRange}% in range`, f.fuel ? `${carbs} g carbs and ${units.toFixed(1)} units from 2 hours before` : '',
    ].filter(Boolean).join(', ');
    return;
  }
  const read = shown.filter((r) => r.g0 != null); const low = read.filter((r) => r.lowAt != null);
  if (!shown.length) { $('headline').textContent = 'No runs match these filters'; $('detail').textContent = 'Clear one to see more.'; return; }
  $('headline').textContent = `${low.length} of ${read.length} run${read.length === 1 ? '' : 's'} went under 70`;
  const minutes = read.reduce((s, r) => s + r.minutes, 0); const change = read.length ? median(read.map((r) => r.g1! - r.g0!)) : 0;
  $('detail').textContent = [
    read.length ? `${Math.round(read.reduce((s, r) => s + r.inRange! * r.minutes, 0) / minutes)}% in range.` : '',
    read.length ? `Typical change from start to finish: ${change > 0 ? '+' : ''}${change} mg/dL.` : '',
    low.length > 2 ? `Typical first low: mile ${median(low.map((r) => r.lowAt!)).toFixed(1)}.` : '',
  ].join(' ');
}

function draw() {
  drawYear(); drawTrace(); say();
  view.show(shown.filter((_, n) => n < reveal).map((r) => r.id), focus()?.id ?? null);
}

// -------------------------------------------------------------- selection

function hover(r: Run | null) { if (!picked && hovered !== r && !replay?.open) { hovered = r; draw(); } }

/** Read one point off the chart, and show where on the map it was. */
function readAt(i: number | null) {
  if (i == null && scrub == null) return;
  // The reading is shorter than the summary it replaces; hold the space so the chart doesn't jump under a finger.
  const d = $('detail'); d.style.minHeight = i == null ? '' : d.style.minHeight || `${d.offsetHeight}px`;
  scrub = i; const t = picked?.track;
  view.spot(i != null && t?.lng[i] != null ? [t.lng[i]!, t.lat[i]!] : null, t && i != null ? (by === 'trend' ? trendColor(slopes(picked!)[i]) : zone(t.g[i])) : undefined);
}

function pick(r: Run | null, move = true) {
  reveal = Infinity; picked = r; hovered = null; readAt(null);
  if (r) guard();
  address(r ? `run/${r.slug}` : '');
  if (r) {
    $('replayBtn').hidden = !mapped(r);
    const same = r.route == null ? 0 : data.runs.filter((q) => q.route === r.route).length;
    $('racePage').hidden = !r.race; $('duelOpen').hidden = !mapped(r) || data.runs.filter(mapped).length < 2;
    $('compare').hidden = same < 2; $('compare').textContent = `Compare ${same} runs of this route`;
  }
  if (move) { if (r) view.whenReady(() => view.frame([r])); else frameShown(); }
  draw();
}

async function openReplay() {
  if (mapBroken) { banner(mapBroken, 8000); return; }
  if (!picked || !map) return;
  const run = picked;
  replay ??= new (await import('./replay')).Replay(map, $('replay'));
  const others = run.route == null ? [] : data.runs.filter((r) => r !== run && r.route === run.route);
  let waiting = true; const slow = setTimeout(() => { if (waiting) banner('Loading the map…'); }, 600);
  view.whenReady(() => {
    waiting = false; clearTimeout(slow); if ($('banner').textContent === 'Loading the map…') banner('');
    if (picked !== run) return;
    readAt(null); scrollTo(0, 0); replay!.start(run, others, titleOf(run), () => { draw(); $('replayBtn').focus(); });
  });
  if (import.meta.env.DEV) (window as unknown as { __replay: Replay }).__replay = replay;
}

function setData(d: Dataset) {
  data = d; filters = { ...NO_FILTERS }; picked = hovered = null;
  $('racesOpen').hidden = !d.runs.some((r) => r.race);
  buildFilters(); view.setRuns(d.runs, by); apply();
}

/** What the map's colours mean right now. */
function mapKey() {
  const bar = (colors: string[]) => `<span class="ramp">${colors.map((c) => `<i style="background:${c}"></i>`).join('')}</span>`;
  $('mapKey').innerHTML = by === 'trend' ? `<b>Falling fast</b>${bar(RISE)}<b>Rising fast</b>`
    : by === 'often' ? `<b>Once</b>${bar([0.14, 0.3, 0.5, 0.75, 1].map((a) => `rgba(233,239,236,${a})`))}<b>Often</b>`
      : '<span><i class="low"></i>Under 70</span><span><i class="ok"></i>70 to 180</span><span><i class="high"></i>Over 180</span>';
}

// ----------------------------------------------------------------- wiring

const rowAt = (e: MouseEvent): Run | null => {
  const b = rows.getBoundingClientRect(); return shown[Math.floor((e.clientY - b.top) / rowHeight(b.height))] ?? null;
};
rows.onpointermove = (e) => { if (e.pointerType === 'mouse') hover(rowAt(e)); };
rows.onpointerleave = () => hover(null);
rows.onclick = (e) => { const r = rowAt(e); if (r) { pick(r); if (phone.matches) scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }); } };
rows.onkeydown = (e) => {
  const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
  if (e.key === 'Enter' && picked) void openReplay();
  if (!d || !shown.length) return;
  e.preventDefault();
  const n = picked ? shown.indexOf(picked) + d : d > 0 ? 0 : shown.length - 1;
  pick(shown[Math.max(0, Math.min(shown.length - 1, n))]);
};
addEventListener('keydown', (e) => { if (e.key === 'Escape' && picked && !replay?.open && !covered() && !document.querySelector('dialog[open]')) pick(null); });

$('plot').onpointermove = $('plot').onpointerdown = (e) => {
  if (!picked) return;
  const b = $('plot').getBoundingClientRect(); const m = ((e.clientX - b.left - GUT) / (axis.w - GUT - 8)) * axis.max;
  const i = picked.track.mi.findIndex((v) => v >= m);
  readAt(i < 0 ? picked.track.mi.length - 1 : i); drawTrace(); say();
};
$('plot').onpointerleave = (e) => { if (e.pointerType !== 'mouse') return; readAt(null); if (picked) { drawTrace(); say(); } };

if (map) view.whenReady(() => {
  const run = (e: { features?: { properties: Record<string, unknown> }[] }) => data.runs[Number(e.features?.[0].properties.i)] ?? null;
  map.on('mousemove', 'runs', (e) => { if (!picked && !replay?.open) { map.getCanvas().style.cursor = 'pointer'; hover(run(e)); } });
  map.on('mousemove', (e) => { // once focused, 'runs' is filtered out, so test the lines still drawn
    if (picked || !hovered || replay?.open) return;
    const near = map.queryRenderedFeatures([[e.point.x - 4, e.point.y - 4], [e.point.x + 4, e.point.y + 4]], { layers: ['focus', 'others'] });
    const same = near.find((n) => n.properties.i === hovered!.id) ?? near[0];
    if (!same) map.getCanvas().style.cursor = '';
    hover(same ? data.runs[same.properties.i] : null);
  });
  map.on('mouseout', () => hover(null));
  map.on('click', (e) => {
    if (replay?.open) return;
    const hit = hovered ?? data.runs[map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ['focus', 'runs', 'others'] })[0]?.properties.i];
    if (hit !== picked) pick(hit ?? null); // tapping empty map goes back to every run
  });
});
map?.on('error', (e) => console.warn(e.error?.message ?? e));

$('clear').onclick = () => { pick(null); rows.focus({ preventScroll: true }); };
$('replayBtn').onclick = () => void openReplay();
$('compare').onclick = () => { filters = { ...NO_FILTERS, route: String(picked!.route) }; apply(true); };
$('filters').onsubmit = (e) => e.preventDefault();
$<HTMLSelectElement>('colorby').onchange = (e) => {
  by = (e.target as HTMLSelectElement).value as ColorBy; view.setRuns(data.runs, by); mapKey(); draw();
};
mapKey();

document.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog')!.close(); });
const share = (r: Run) => void studio().then((m) => m.openStudio({ runs: [r], single: true, title: titleOf(r), name: r.slug, link: linkTo(r.race ? `race/${r.race}` : `run/${r.slug}`) }));
const raceActions = {
  replay: (r: Run) => { pick(r); void openReplay(); }, card: share, link: (r: Run) => linkTo(`race/${r.race}`),
  duel: (a: Run, b: Run) => void openDuel(a, b), go: (r: Run | null) => address(r ? `race/${r.race}` : picked ? `run/${picked.slug}` : ''),
};
const openRace = (r: Run) => import('./race').then((m) => m.openRace(data, r, raceActions));
async function openDuel(a: Run, b: Run) {
  if (mapBroken) { banner(mapBroken, 8000); return; }
  const { openDuel: open } = await import('./duel'); const before = location.href;
  open(data, a, b, (p, q) => { if (data === site || !site) history.replaceState(history.state, '', `${ROOT}?vs=${p.slug},${q.slug}`); }, () => { history.replaceState(history.state, '', before); if (!$('racePageView').hidden) document.body.classList.add('covered'); });
}
const openRecap = (y: string) => import('./recap').then((m) => m.openRecap(data, y, {
  open: (r) => pick(r), link: (q) => linkTo(`year/${q}`), go: (q) => address(q ? `year/${q}` : picked ? `run/${picked.slug}` : ''),
}));
$('racesOpen').onclick = () => { const r = data.runs.filter((q) => q.race).at(-1); if (r) void openRace(r); };
$('recapOpen').onclick = () => { if (data.runs.length) void openRecap(filters.dates.match(/^\d{4}$/)?.[0] ?? data.runs.at(-1)!.date.slice(0, 4)); };
$('racePage').onclick = () => void openRace(picked!);
$('duelOpen').onclick = async () => { const a = picked!; const b = (await import('./duel')).rivalFor(data, a); if (b) void openDuel(a, b); };
const studio = () => import('./studio');
$('card').onclick = () => share(picked!);
$('yearCard').onclick = () => {
  const [a] = dateSpan(filters); const whole = !Object.values(filters).some(Boolean) || /^\d{4}$/.test(filters.dates);
  const years = [...new Set(shown.map((r) => r.date.slice(0, 4)))];
  const title = filters.route ? data.routes[Number(filters.route)].name : filters.place ? data.places[Number(filters.place)].name
    : whole && years.length === 1 ? `My ${years[0]} in blood sugar` : `${day(shown[0], { month: 'short', day: 'numeric' })} to ${day(shown.at(-1)!, { month: 'short', day: 'numeric' })}`;
  const runs = shown;
  void studio().then((m) => m.openStudio({ runs, single: false, title, name: whole ? years.join('-') : a, link: whole && years.length === 1 ? linkTo(`year/${years[0]}`) : null }));
};

$('ownOpen').onclick = () => {
  if (site && data !== site) { $('ownOpen').textContent = 'Try your own run'; setData(site); frameShown(); return; }
  $('ownNote').textContent = ''; $<HTMLDialogElement>('ownDialog').showModal();
};
$('ownGo').onclick = async () => {
  const runs = [...($<HTMLInputElement>('ownRuns').files ?? [])]; const cgm = $<HTMLInputElement>('ownGlucose').files?.[0];
  if (!runs.length || !cgm) { $('ownNote').textContent = 'Choose at least one run and one glucose file.'; return; }
  $('ownNote').textContent = 'Reading your files…';
  try {
    const own = await (await import('./own')).readOwn(runs, cgm);
    site ??= data; reveal = Infinity; setData(own); frameShown(); banner('');
    $('ownNote').textContent = ''; $('ownOpen').textContent = 'Back to the original runs'; $<HTMLDialogElement>('ownDialog').close();
    if (own.runs.length === 1) pick(own.runs[0]);
  } catch (err) { $('ownNote').textContent = (err as Error).message; }
};

for (const id of ['plot', 'rows']) new ResizeObserver(() => { if (!replay?.open) draw(); }).observe($(id));
void document.fonts.ready.then(draw);

// ------------------------------------------------------------------- start

try {
  // /run/2026-10-11, or ?go=run/2026-10-11 from that page's own hop back here; #run= is the old form.
  const query = new URLSearchParams(location.search);
  const [, kind, key] = (query.get('go') ?? location.pathname).match(/(run|race|year)\/([^/]+)$/) ?? [];
  const versus = query.get('vs')?.split(',') ?? []; const old = location.hash.match(/^#run=[\d-]+\.(\d+)$/)?.[1];
  watchLayers({ open: () => !!picked, close: () => pick(null), address: () => address(picked ? `run/${picked.slug}` : '') });
  site = await loadSite();
  setData(site); address('');
  const bySlug = (s: string) => data.runs.find((r) => r.slug === s);
  const linked = kind === 'run' ? bySlug(key) : kind === 'race' ? data.runs.find((r) => r.race === key) : old ? data.runs[Number(old)] : undefined;
  const [left, right] = versus.map(bySlug);
  if ((kind || old || versus.length) && !linked && !(left && right) && !(kind === 'year' && data.runs.some((r) => r.date.startsWith(key)))) banner("That link doesn't match a run here, so this is everything.", 10_000);
  if (kind === 'race' && linked) void openRace(linked);
  if (kind === 'year' && data.runs.some((r) => r.date.startsWith(key))) void openRecap(key);
  if (left && right) void openDuel(left, right);
  if (linked && kind !== 'race') pick(linked);
  else {
    frameShown(0);
    if (calm) { reveal = Infinity; draw(); }
    else {
      const t0 = performance.now();
      const step = (t: number) => { // the year lays itself down, once
        if (reveal === Infinity) return;
        reveal = ((t - t0) / 2200) * data.runs.length;
        if (reveal >= data.runs.length) reveal = Infinity;
        draw(); requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
  }
} catch (err) {
  $('totals').textContent = 'No runs loaded'; $('headline').textContent = ''; banner((err as Error).message);
}

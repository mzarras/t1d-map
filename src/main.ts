import maplibregl from 'maplibre-gl';
import './style.css';
import { MAP_ZONE_COLORS, MAP_LEGEND_ITEMS } from '../scripts/lib/mapColors';

// Token-free dark vector basemap (matches the app's muted dark aesthetic).
const BASEMAP_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

// Atlanta fallback if there's no data yet.
const FALLBACK_CENTER: [number, number] = [-84.37, 33.78];

interface Stats {
  runCount: number;
  totalMiles: number;
  avgGlucose: number;
  timeInRange: number;
  glucosePoints: number;
  dateRange: { start: string; end: string } | null;
}

interface Spot {
  lat: number; lng: number;
  tir: number; level: number; effect: number; passes: number; mileIn: number;
  name?: string | null;
}

const map = new maplibregl.Map({
  container: 'map',
  style: BASEMAP_STYLE,
  center: FALLBACK_CENTER,
  zoom: 11,
  attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

// MapLibre can measure its container before the layout has settled, rendering
// the map at the wrong size on first paint (it only corrects on a window
// resize). A ResizeObserver keeps the canvas matched to the container from the
// very first frame and through any later layout shifts.
new ResizeObserver(() => map.resize()).observe(document.getElementById('map')!);

// Handy for console debugging in dev (e.g. window.__map.jumpTo(...)).
if (import.meta.env.DEV) (window as unknown as { __map: maplibregl.Map }).__map = map;

// Build a data-driven color expression from the shared zone palette.
const zoneColorExpression: maplibregl.ExpressionSpecification = [
  'match',
  ['get', 'zone'],
  'inRange', MAP_ZONE_COLORS.inRange,
  'borderlineHigh', MAP_ZONE_COLORS.borderlineHigh,
  'high', MAP_ZONE_COLORS.high,
  'borderlineLow', MAP_ZONE_COLORS.borderlineLow,
  'low', MAP_ZONE_COLORS.low,
  /* default (no glucose data) */ MAP_ZONE_COLORS.null,
];

// Running-frequency colormap (magma). Single source of truth for both the
// MapLibre heatmap paint and the CSS legend bar. density 0..1 → color.
// Dark/cool = run rarely, bright/hot = run constantly.
const HEAT_STOPS: [number, string][] = [
  [0.0, 'rgba(10, 8, 30, 0)'],
  [0.1, '#1b1147'],
  [0.25, '#46127a'],
  [0.4, '#7a1c81'],
  [0.55, '#b32f6f'],
  [0.7, '#e35262'],
  [0.82, '#fb8761'],
  [0.92, '#fec488'],
  [1.0, '#fcfdbf'],
];

const heatmapColorExpression = [
  'interpolate',
  ['linear'],
  ['heatmap-density'],
  ...HEAT_STOPS.flatMap(([stop, color]) => [stop, color]),
] as unknown as maplibregl.ExpressionSpecification;

// CSS gradient mirroring the colormap (skips the transparent low end).
const heatGradientCss = `linear-gradient(90deg, ${HEAT_STOPS.filter(([p]) => p > 0)
  .map(([p, c]) => `${c} ${Math.round((p / 1) * 100)}%`)
  .join(', ')})`;

// Diverging scale for the glucose-effect view: where does my sugar trend up/down?
// Domain is mg/dL per minute, clamped to ±1.5. Distinct from the zone greens.
const effectColorExpression = [
  'interpolate',
  ['linear'],
  ['coalesce', ['get', 'effect'], 0],
  -1.5, '#2563eb', // sugar falls fast — blue
  -0.5, '#7dd3fc', // falls gently
  0.0, '#cbd5e1', // steady — slate
  0.5, '#fbbf24', // rises gently — amber
  1.5, '#ef4444', // rises fast — red
] as unknown as maplibregl.ExpressionSpecification;

const effectGradientCss =
  'linear-gradient(90deg, #2563eb 0%, #7dd3fc 25%, #cbd5e1 50%, #fbbf24 75%, #ef4444 100%)';

// Avg-glucose-level scale: green where typically in range, warm where higher,
// coral where lower. Domain ~70–250 mg/dL.
const levelColorExpression = [
  'interpolate',
  ['linear'],
  ['coalesce', ['get', 'level'], 130],
  70, '#f87171', // low
  100, '#34d399', // in range
  150, '#34d399',
  180, '#fbbf24', // edge of high
  210, '#fb923c',
  250, '#ef4444', // well high
] as unknown as maplibregl.ExpressionSpecification;

const levelGradientCss =
  'linear-gradient(90deg, #f87171 0%, #34d399 17%, #34d399 44%, #fbbf24 61%, #fb923c 78%, #ef4444 100%)';

// Cells run fewer times than this are dimmed (too little data to trust).
const MIN_PASSES = 3;

// Which metric the glucose-effect view colors by.
let effectMetric: 'trend' | 'level' = 'trend';

const VIEW_CAPTIONS: Record<string, string> = {
  routes: 'Each line is a run, colored by my blood sugar at that spot.',
  heatmap: 'Brighter roads are the ones I run most often.',
  effect: 'Where my sugar tends to fall (blue) or rise (red). Hover a road for details.',
};

async function loadJSON<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(path);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function eachCoord(fc: GeoJSON.FeatureCollection, cb: (lng: number, lat: number) => void) {
  for (const f of fc.features) {
    const g = f.geometry;
    const coords =
      g.type === 'LineString' ? g.coordinates : g.type === 'Point' ? [g.coordinates] : [];
    for (const c of coords as number[][]) cb(c[0], c[1]);
  }
}

function bboxOf(fc: GeoJSON.FeatureCollection): maplibregl.LngLatBoundsLike | null {
  const b = new maplibregl.LngLatBounds();
  let any = false;
  eachCoord(fc, (lng, lat) => { b.extend([lng, lat]); any = true; });
  return any ? b : null;
}

// The data can span several cities (Atlanta, NJ, Berlin…), so fitting *all* runs
// zooms out to an ocean. Instead frame the densest ~33km cluster — the main hub.
function densestBounds(fc: GeoJSON.FeatureCollection): maplibregl.LngLatBoundsLike | null {
  const BUCKET = 0.3;
  const counts = new Map<string, number>();
  eachCoord(fc, (lng, lat) => {
    const k = `${Math.round(lng / BUCKET)}:${Math.round(lat / BUCKET)}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  });
  if (!counts.size) return null;
  let best = '';
  let bestN = -1;
  for (const [k, n] of counts) if (n > bestN) { bestN = n; best = k; }
  const [bx, by] = best.split(':').map(Number);
  const b = new maplibregl.LngLatBounds();
  let any = false;
  eachCoord(fc, (lng, lat) => {
    if (Math.abs(Math.round(lng / BUCKET) - bx) <= 1 && Math.abs(Math.round(lat / BUCKET) - by) <= 1) {
      b.extend([lng, lat]);
      any = true;
    }
  });
  return any ? b : null;
}

map.on('load', async () => {
  const runs = await loadJSON<GeoJSON.FeatureCollection>('data/runs.geojson');
  const glucose = await loadJSON<GeoJSON.FeatureCollection>('data/glucose-points.geojson');
  const effect = await loadJSON<GeoJSON.FeatureCollection>('data/effect.geojson');
  const spots = await loadJSON<{ best: Spot[]; watch: Spot[] }>('data/spots.json');
  const stats = await loadJSON<Stats>('data/stats.json');

  renderLegend('routes');
  renderStats(stats);
  renderSpots(spots);

  const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

  // --- Routes (two stacked lines: wide glow underlay + crisp core) ---
  map.addSource('runs', { type: 'geojson', data: runs ?? empty });

  // Wide, soft, semi-transparent glow — overlapping runs ADD up, so the roads
  // run most often bloom brightest even when zoomed all the way out.
  map.addLayer({
    id: 'runs-glow',
    type: 'line',
    source: 'runs',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': zoneColorExpression,
      'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4, 11, 7, 14, 12, 17, 20],
      'line-opacity': 0.16,
      'line-blur': ['interpolate', ['linear'], ['zoom'], 8, 3, 14, 6],
    },
  });
  // Crisp core, also semi-transparent so frequently-run roads read as denser.
  map.addLayer({
    id: 'runs-core',
    type: 'line',
    source: 'runs',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': zoneColorExpression,
      'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.4, 11, 2, 14, 3.2, 17, 5],
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 8, 0.5, 14, 0.7],
    },
  });

  // --- Glucose heatmap (hidden by default; hotter where glucose runs higher) ---
  map.addSource('glucose', { type: 'geojson', data: glucose ?? empty });
  map.addLayer({
    id: 'glucose-heat',
    type: 'heatmap',
    source: 'glucose',
    layout: { visibility: 'none' },
    paint: {
      // Every GPS sample counts equally → density == how often I run there.
      'heatmap-weight': 0.6,
      // Kept low — and lower still when zoomed out — so popular and one-off
      // roads don't both saturate to the bright end at metro scale.
      'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 9, 0.06, 11, 0.12, 13, 0.32, 16, 0.65],
      'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 9, 3.5, 11, 6, 13, 11, 16, 20],
      'heatmap-opacity': 0.9,
      'heatmap-color': heatmapColorExpression,
    },
  });

  // --- Glucose effect (hidden by default): roads colored by glucose trend ---
  map.addSource('effect', { type: 'geojson', data: effect ?? empty });
  map.addLayer({
    id: 'effect-glow',
    type: 'line',
    source: 'effect',
    layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': effectColorExpression,
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4, 14, 12, 17, 20],
      'line-opacity': ['case', ['<', ['get', 'passes'], MIN_PASSES], 0.05, 0.22],
      'line-blur': 5,
    },
  });
  map.addLayer({
    id: 'effect-core',
    type: 'line',
    source: 'effect',
    layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': effectColorExpression,
      // Opaque so overlapping cells read their true color; dim low-confidence cells.
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.6, 14, 4, 17, 7],
      'line-opacity': ['case', ['<', ['get', 'passes'], MIN_PASSES], 0.18, 0.95],
    },
  });

  // Ensure the canvas is sized to its container before we fit bounds, so the
  // initial framing is computed against the correct dimensions.
  map.resize();

  // Fit to the densest cluster (main running hub), leaving room for both panels.
  const bounds = (effect && densestBounds(effect)) || (runs && densestBounds(runs)) || (runs && bboxOf(runs));
  if (bounds) map.fitBounds(bounds, { padding: { top: 90, bottom: 90, left: 330, right: 330 }, duration: 0 });

  wireToggle();
  wireEffectHover();

  // Open on the glucose-effect view, colored by average level — the most
  // insight-dense default (matches the active toggle/pill set in index.html).
  setEffectMetric('level');
  setView('effect');
});

type View = 'routes' | 'heatmap' | 'effect';

function setView(mode: View) {
  const vis = (on: boolean) => (on ? 'visible' : 'none');
  map.setLayoutProperty('runs-glow', 'visibility', vis(mode === 'routes'));
  map.setLayoutProperty('runs-core', 'visibility', vis(mode === 'routes'));
  map.setLayoutProperty('glucose-heat', 'visibility', vis(mode === 'heatmap'));
  map.setLayoutProperty('effect-glow', 'visibility', vis(mode === 'effect'));
  map.setLayoutProperty('effect-core', 'visibility', vis(mode === 'effect'));
  // The metric sub-control and notable-spots panel only belong to the effect view.
  (document.getElementById('effect-metric') as HTMLElement).hidden = mode !== 'effect';
  (document.getElementById('spots-panel') as HTMLElement).hidden = mode !== 'effect';
  renderLegend(mode);
}

function setEffectMetric(metric: 'trend' | 'level') {
  effectMetric = metric;
  const color = metric === 'level' ? levelColorExpression : effectColorExpression;
  map.setPaintProperty('effect-glow', 'line-color', color);
  map.setPaintProperty('effect-core', 'line-color', color);
  renderLegend('effect');
}

function wireToggle() {
  const buttons = document.querySelectorAll<HTMLButtonElement>('.toggle');
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      setView(btn.dataset.mode as View);
    });
  });

  const pills = document.querySelectorAll<HTMLButtonElement>('#effect-metric .pill');
  pills.forEach((pill) => {
    pill.addEventListener('click', () => {
      pills.forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      setEffectMetric(pill.dataset.metric as 'trend' | 'level');
    });
  });
}

function wireEffectHover() {
  const popup = new maplibregl.Popup({
    closeButton: false,
    closeOnClick: false,
    className: 'spot-popup',
    offset: 12,
    maxWidth: '260px',
  });

  const fmtTrend = (effect: number | null) => {
    if (effect == null) return 'no trend data';
    const v = Math.abs(effect).toFixed(1);
    if (Math.abs(effect) < 0.15) return 'holds steady';
    return effect > 0 ? `↑ rising ${v} mg/dL/min` : `↓ falling ${v} mg/dL/min`;
  };

  map.on('mousemove', 'effect-core', (e) => {
    const f = e.features?.[0];
    if (!f) return;
    map.getCanvas().style.cursor = 'crosshair';
    const p = f.properties as {
      effect: number | null; level: number | null; tir: number | null; passes: number; mileIn: number;
    };
    const low = p.passes < MIN_PASSES;
    popup
      .setLngLat(e.lngLat)
      .setHTML(
        `<div class="spot">
          <div class="spot-glucose">${p.level ?? '—'}<span>mg/dL avg</span></div>
          <div class="spot-row"><span>Trend here</span><b>${fmtTrend(p.effect)}</b></div>
          <div class="spot-row"><span>Runs through here</span><b>${p.passes}${low ? ' · low data' : ''}</b></div>
          <div class="spot-row"><span>Typically</span><b>mile ${p.mileIn} of the run</b></div>
          <div class="spot-row"><span>Time in range</span><b>${p.tir ?? '—'}%</b></div>
        </div>`,
      )
      .addTo(map);
  });

  map.on('mouseleave', 'effect-core', () => {
    map.getCanvas().style.cursor = '';
    popup.remove();
  });
}

function renderStats(stats: Stats | null) {
  const el = document.getElementById('stats')!;
  if (!stats || stats.runCount === 0) {
    el.innerHTML =
      '<p class="muted">No data yet. Run <code>npm run export</code> to pull your runs.</p>';
    return;
  }
  const range = stats.dateRange
    ? `${fmtDate(stats.dateRange.start)} – ${fmtDate(stats.dateRange.end)}`
    : '—';
  el.innerHTML = `
    ${stat(stats.runCount.toLocaleString(), 'Runs')}
    ${stat(stats.totalMiles.toLocaleString(), 'Miles')}
    ${stat(stats.avgGlucose.toString(), 'Avg mg/dL')}
    ${stat(stats.timeInRange + '%', 'In range')}
    ${stat(range, 'Date range', true)}
  `;
}

const stat = (num: string, label: string, full = false) =>
  `<div class="stat${full ? ' full' : ''}"><div class="num">${num}</div><div class="label">${label}</div></div>`;

function fmtDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function trendPhrase(effect: number): string {
  if (Math.abs(effect) < 0.15) return 'holds steady';
  const v = Math.abs(effect).toFixed(1);
  return effect > 0 ? `rising ${v}/min` : `falling ${v}/min`;
}

const tirColor = (tir: number) => (tir >= 70 ? '#34d399' : tir >= 40 ? '#fbbf24' : '#ef4444');

function renderSpots(spots: { best: Spot[]; watch: Spot[] } | null) {
  const el = document.getElementById('spots-panel')!;
  if (!spots || (!spots.best.length && !spots.watch.length)) {
    el.innerHTML = '<h2>Notable spots</h2><p class="muted">Not enough repeated routes yet.</p>';
    return;
  }

  const card = (s: Spot) => {
    const c = tirColor(s.tir);
    const name = s.name || `Mile ${s.mileIn} area`;
    return `<button class="spot-card" data-lng="${s.lng}" data-lat="${s.lat}" style="border-left-color:${c}">
      <div class="spot-card-head">
        <span class="spot-card-tir" style="color:${c}">${s.tir}%</span>
        <span class="spot-card-name">${name}</span>
      </div>
      <div class="spot-card-meta">${s.passes} runs · usually mile ${s.mileIn} · ${trendPhrase(s.effect)}</div>
    </button>`;
  };

  el.innerHTML = `
    <h2>Notable spots</h2>
    <div class="spots-group-title">Steadiest stretches</div>
    ${spots.best.map(card).join('')}
    <div class="spots-group-title">Worth a glance</div>
    ${spots.watch.map(card).join('')}
  `;

  el.querySelectorAll<HTMLButtonElement>('.spot-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      map.flyTo({
        center: [Number(btn.dataset.lng), Number(btn.dataset.lat)],
        zoom: 15.5,
        speed: 0.9,
      });
    });
  });
}

function renderLegend(mode: View) {
  const el = document.getElementById('legend')!;
  const caption = `<p class="legend-caption">${VIEW_CAPTIONS[mode]}</p>`;

  if (mode === 'heatmap') {
    el.innerHTML = `
      <span class="legend-title">Running frequency</span>
      <div class="legend-gradient" style="background:${heatGradientCss}"></div>
      <div class="legend-scale"><span>Rarely</span><span>Sometimes</span><span>Most-run roads</span></div>
      ${caption}
    `;
    return;
  }

  if (mode === 'effect') {
    if (effectMetric === 'level') {
      el.innerHTML = `
        <span class="legend-title">Average glucose by location</span>
        <div class="legend-gradient" style="background:${levelGradientCss}"></div>
        <div class="legend-scale"><span>Lower</span><span>In range</span><span>Higher</span></div>
        <p class="legend-caption">My average blood sugar at each spot — green is in range. Hover a road for details.</p>
      `;
    } else {
      el.innerHTML = `
        <span class="legend-title">Glucose trend by location</span>
        <div class="legend-gradient" style="background:${effectGradientCss}"></div>
        <div class="legend-scale"><span>Sugar falls</span><span>Steady</span><span>Sugar rises</span></div>
        ${caption}
      `;
    }
    return;
  }

  const dots = MAP_LEGEND_ITEMS.map(
    (item) =>
      `<span class="legend-item"><span class="legend-dot" style="background:${item.color};color:${item.color}"></span>${item.label}</span>`,
  ).join('');
  el.innerHTML = `
    <span class="legend-title">Blood sugar while running</span>
    <div class="legend-row">${dots}</div>
    ${caption}
  `;
}

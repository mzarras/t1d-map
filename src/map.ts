import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type * as GeoJSON from 'geojson';
import { INK, ZONE, slopes, zone, type Run } from './data';

export type ColorBy = 'glucose' | 'trend' | 'often';
export const RISE = ['#3f8fd6', '#7fb4dc', '#8b9a9d', '#d9a04a', '#e2703a'];
export const trendColor = (s: number | null) => (s == null ? INK.none : s < -2 ? RISE[0] : s < -0.6 ? RISE[1] : s <= 0.6 ? RISE[2] : s <= 2 ? RISE[3] : RISE[4]);

export const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

const CARTO = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

export interface MapView {
  map: maplibregl.Map | null;
  whenReady(f: () => void): void;
  whenBroken(f: (why: string) => void): void;
  setRuns(runs: Run[], by: ColorBy): void;
  show(ids: number[], focus: number | null): void;
  frame(runs: Run[], ms?: number): void;
  /** Mark one place, such as the point being read off the chart. */
  spot(at: [number, number] | null, color?: string): void;
}

export function createMap(container: string | HTMLElement, bare = false): MapView {
  let broken: string | null = null; let onBroken: ((why: string) => void) | null = null;
  const fail = (why: string) => { broken = why; onBroken?.(why); };
  let map: maplibregl.Map;
  try { map = new maplibregl.Map({ container, style: CARTO, center: [-84.37, 33.78], zoom: 11, maxPitch: 80, attributionControl: { compact: true } });
  } catch {
    // No WebGL. Everything but the map still works, so hand back one that never becomes ready.
    broken = "This browser can't draw the map. The runs and charts still work.";
    const nothing = () => {};
    return { map: null, whenReady: nothing, whenBroken: (f: (why: string) => void) => f(broken!), setRuns: nothing, show: nothing, frame: nothing, spot: nothing };
  }
  if (!bare) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  if (!bare && import.meta.env.DEV) (window as unknown as { __map: maplibregl.Map }).__map = map;

  let ready = false;
  let pending: (() => void)[] = [];
  const whenReady = (f: () => void) => { if (ready) f(); else pending.push(f); };

  map.on('error', () => { if (!ready) fail("The map couldn't load. The runs and charts still work. Reload to try again."); });

  // 'style.load', not 'load': the latter also waits for every tile on screen.
  map.on('style.load', () => {
    quiet(map);
    const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
    const width = (k: number) => ['interpolate', ['linear'], ['zoom'], 9, 1.4 + k, 14, 3.5 + k, 17, 7 + k] as unknown as maplibregl.ExpressionSpecification;
    const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
    const none = ['==', ['get', 'i'], -1] as maplibregl.FilterSpecification;
    map.addSource('runs', { type: 'geojson', data: empty, tolerance: 0.2 });
    map.addLayer({ id: 'others', type: 'line', source: 'runs', layout: round, filter: none, paint: { 'line-color': INK.line, 'line-width': width(0) } });
    map.addLayer({ id: 'runs', type: 'line', source: 'runs', layout: { ...round, 'line-sort-key': ['get', 's'] }, paint: { 'line-color': ['get', 'c'], 'line-opacity': 0.75, 'line-width': width(0) } });
    map.addLayer({ id: 'focus-case', type: 'line', source: 'runs', filter: none, layout: round, paint: { 'line-color': INK.ground, 'line-width': width(6) } });
    map.addLayer({ id: 'focus', type: 'line', source: 'runs', filter: none, layout: round, paint: { 'line-color': ['get', 'c'], 'line-width': width(1) } });
    map.addSource('spot', { type: 'geojson', data: empty });
    map.addLayer({ id: 'spot', type: 'circle', source: 'spot', paint: { 'circle-radius': 8, 'circle-color': ['get', 'c'], 'circle-stroke-width': 3, 'circle-stroke-color': INK.ink } });
    if (!bare) foldCredits(map);
    ready = true; broken = null;
    pending.forEach((f) => f());
    pending = [];
  });

  return {
    map,
    whenReady,
    /** Tells why, now or later, if the map can't be used. */
    whenBroken(f: (why: string) => void) { onBroken = f; if (broken) f(broken); },
    setRuns(runs: Run[], by: ColorBy) {
      whenReady(() => {
        (map.getSource('runs') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features: runs.flatMap((r) => segments(r, by)) });
        map.setPaintProperty('runs', 'line-opacity', by === 'often' ? 0.14 : 0.75);
      });
    },
    show(ids: number[], focus: number | null) {
      whenReady(() => {
        const some = ['in', ['get', 'i'], ['literal', ids]] as unknown as maplibregl.FilterSpecification;
        const none = ['==', ['get', 'i'], -1] as maplibregl.FilterSpecification;
        map.setFilter('others', focus == null ? none : some);
        map.setFilter('runs', focus == null ? some : none);
        const one = ['==', ['get', 'i'], focus ?? -1] as maplibregl.FilterSpecification;
        map.setFilter('focus', one);
        map.setFilter('focus-case', one);
      });
    },
    frame(runs: Run[], ms = 900) {
      const b = boundsOf(runs);
      if (!b.isEmpty()) map.fitBounds(b, { padding: innerWidth <= 760 ? { top: 28, bottom: 66, left: 28, right: 52 } : { top: 52, bottom: 72, left: 48, right: 56 }, maxZoom: 15.5, duration: calm ? 0 : ms });
    },
    spot(at: [number, number] | null, color: string = INK.ink) {
      whenReady(() => (map.getSource('spot') as maplibregl.GeoJSONSource).setData({ type: 'FeatureCollection', features: at ? [{ type: 'Feature', properties: { c: color }, geometry: { type: 'Point', coordinates: at } }] : [] }));
    },
  };
}

/** On a phone the credits cover a lot of map: show them for a few seconds, then leave the (i) button. */
export function foldCredits(map: maplibregl.Map) {
  if (innerWidth > 760) return;
  const el = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
  el?.classList.add('maplibregl-compact-show'); el?.setAttribute('open', '');
  setTimeout(() => { el?.classList.remove('maplibregl-compact-show'); el?.removeAttribute('open'); }, 5000);
}

export function boundsOf(runs: Run[]): maplibregl.LngLatBounds {
  const b = new maplibregl.LngLatBounds();
  for (const { track } of runs) track.lng.forEach((x, i) => { if (x != null) b.extend([x, track.lat[i]!]); });
  return b;
}

export const mapped = (r: Run) => r.track.lng.some((x) => x != null);

/** One line per stretch of the same colour; hidden points break the line. */
function segments(r: Run, by: ColorBy): GeoJSON.Feature[] {
  const { lng, lat, g } = r.track;
  const color = by === 'often' ? g.map(() => INK.ink) : by === 'trend' ? slopes(r).map(trendColor) : g.map(zone);
  const out: GeoJSON.Feature[] = [];
  let line: [number, number][] = [];
  let c = '';
  const flush = () => {
    if (line.length > 1) out.push({ type: 'Feature', properties: { i: r.id, c, s: c === ZONE.ok || c === INK.none || c === RISE[2] ? 0 : 1 }, geometry: { type: 'LineString', coordinates: line } });
  };
  for (let i = 0; i < lng.length; i++) {
    if (lng[i] == null) { flush(); line = []; continue; }
    const p: [number, number] = [lng[i]!, lat[i]!];
    if (line.length && color[i] !== c) { line.push(p); flush(); line = []; }
    if (!line.length) c = color[i];
    line.push(p);
  }
  flush();
  return out;
}

/** Quiet the basemap, so the runs are the only bright thing on it. */
function quiet(map: maplibregl.Map) {
  for (const l of map.getStyle().layers) {
    if (l.type === 'background') map.setPaintProperty(l.id, 'background-color', INK.land);
    else if (/^(water|water_shadow)$/.test(l.id)) map.setPaintProperty(l.id, 'fill-color', '#0b1317');
    else if (l.type === 'fill') map.setPaintProperty(l.id, 'fill-color', /park/.test(l.id) ? '#17282a' : '#15222a');
    else if (l.type === 'line' && /road|bridge|tunnel/.test(l.id)) map.setPaintProperty(l.id, 'line-color', /mot|trunk/.test(l.id) ? '#263841' : '#1e2e36');
    else if (/roadname_(minor|sec|pri|major)|poi/.test(l.id)) map.setLayoutProperty(l.id, 'visibility', 'none');
    else if (l.type === 'symbol') { map.setPaintProperty(l.id, 'text-color', '#7f9398'); map.setPaintProperty(l.id, 'text-halo-color', INK.land); }
  }
}

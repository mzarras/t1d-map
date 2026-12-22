/** Run replay: a directed flight along the glucose wall. */
import maplibregl from 'maplibre-gl';
import { Ribbon, metres } from './ribbon';
import { INK, clock, day, longTime, mmss, valueAt, zone, type Run } from './data';
import { save } from './save';
import { boundsOf, calm, foldCredits } from './map';
import { videoType } from './film';

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const smooth = (v: number) => { const t = clamp(v); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const turn = (a: number, b: number, t: number) => a + ((((b - a) % 360) + 540) % 360 - 180) * t;
const mixHex = (a: string, b: string, t: number) =>
  `#${[1, 3, 5].map((i) => Math.round(lerp(parseInt(a.slice(i, i + 2), 16), parseInt(b.slice(i, i + 2), 16), t)).toString(16).padStart(2, '0')).join('')}`;

export const INTRO = 3.2; // seconds spent flying in
export const OUTRO = 4.5; // and pulling back at the end

interface Moment { i: number; label: string; color: string; el?: HTMLElement }

/** What a runner with diabetes would tell you about this run, in order. */
function moments(r: Run): Moment[] {
  const { g, min, mi } = r.track;
  const out: Moment[] = [];
  let low = -Infinity;
  let high = -Infinity;
  for (let i = 1; i < g.length; i++) {
    const v = g[i];
    if (v == null) continue;
    if (v < 70) { if (min[i] - low > 10) out.push({ i, label: mi[i] < 0.1 ? 'Started under 70' : `Under 70 at mile ${mi[i].toFixed(1)}`, color: zone(v) }); low = min[i]; }
    if (v > 180) { if (min[i] - high > 10) out.push({ i, label: mi[i] < 0.1 ? 'Started over 180' : `Over 180 at mile ${mi[i].toFixed(1)}`, color: zone(v) }); high = min[i]; }
  }
  for (const [m, carbs, units] of r.fuel ?? []) {
    if (m < 0) continue;
    const i = min.findIndex((t) => t >= m);
    if (i < 0) continue;
    if (carbs) out.push({ i, label: `${carbs} g carbs`, color: INK.ink });
    else if (units >= 0.5) out.push({ i, label: `${units} units insulin`, color: INK.ink });
  }
  let best = Infinity; let from = 0; let where = -1;
  for (let i = 0; i < mi.length; i++) {
    while (mi[i] - mi[from] > 1) from++;
    const span = mi[i] - mi[from];
    if (span > 0.97 && (min[i] - min[from]) / span < best) { best = (min[i] - min[from]) / span; where = i; }
  }
  if (where > 0 && r.miles > 2) out.push({ i: where, label: `Fastest mile, ${mmss(best)}`, color: INK.ink });
  return out.sort((a, b) => a.i - b.i);
}

/** Hidden and missing values filled from their neighbours, so geometry stays continuous. */
function fill(a: (number | null)[], fallback: number): number[] {
  let last = a.find((v) => v != null) ?? fallback;
  return a.map((v) => (last = v ?? last));
}

export class Replay {
  playing = false;
  private run!: Run;
  private others: { run: Run; el: HTMLElement; lng: number[]; lat: number[]; g: number[] }[] = [];
  private ribbon!: Ribbon;
  private moments: Moment[] = [];
  private cum: number[] = [];
  private lng: number[] = []; private lat: number[] = []; private g: number[] = [];
  private camLng: number[] = []; private camLat: number[] = []; private heading: number[] = [];
  private D = 45; private T = 0; private speed = 1; private f = 0;
  private overview!: { center: [number, number]; zoom: number; bearing: number };
  private look = { yaw: 0, pitch: 0, zoom: 0 };
  private view: 'chase' | 'overview' = 'chase';
  private last = 0; private raf = 0; private beat = 0; private settled = 0; private skyAt = -1;
  private back!: { center: maplibregl.LngLat; zoom: number };
  private hidden: string[] = [];
  private aerial = false;
  private held = false; private lift = 0; private liftAt = -1; private strip: { key: string; dim: HTMLCanvasElement; lit: HTMLCanvasElement } | null = null;
  private rec: { media: MediaRecorder; ctx: CanvasRenderingContext2D; chunks: Blob[]; keep: boolean } | null = null;
  private onClose: () => void = () => {};
  open = false;

  private $ = <T extends HTMLElement>(name: string) => this.root.querySelector<T>(`[data-rp="${name}"]`)!;

  /** `hosted`: someone else owns the window, the controls and the clock (two of these make a race). */
  constructor(private map: maplibregl.Map, readonly root: HTMLElement, private hosted = false) {
    this.$('Play').onclick = () => this.toggle();
    this.$('Close').onclick = () => this.close();
    this.$('Speed').onchange = () => { this.speed = Number(this.$<HTMLSelectElement>('Speed').value); };
    this.$('View').onclick = () => { this.view = this.view === 'chase' ? 'overview' : 'chase'; this.look = { yaw: 0, pitch: 0, zoom: 0 }; this.buttons(); this.draw(); };
    this.$('Aerial').onclick = () => { this.aerial = !this.aerial; this.dress(); this.buttons(); };
    this.$('Record').onclick = () => (this.rec ? this.finishRecording(true) : this.record());

    const scrub = this.$('Trace');
    const to = (e: PointerEvent) => {
      const b = scrub.getBoundingClientRect();
      const k = clamp((e.clientX - b.left) / b.width) * this.run.track.mi.at(-1)!;
      const { mi } = this.run.track; const i = mi.findIndex((m) => m >= k);
      this.seekPoint(i < 1 ? (i < 0 ? mi.length - 1 : 0) : i - 1 + (k - mi[i - 1]) / Math.max(1e-6, mi[i] - mi[i - 1]));
    };
    // Dragging holds the replay; letting go carries on from there if it was playing.
    let resume = false;
    scrub.onpointerdown = (e) => { scrub.setPointerCapture(e.pointerId); resume = this.playing; this.held = true; this.pause(); to(e); };
    scrub.onpointermove = (e) => { if (this.held) to(e); };
    scrub.onpointerup = scrub.onpointercancel = () => { if (!this.held) return; this.held = false; if (resume) this.play(); else this.draw(); };
    scrub.onkeydown = (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (d) { e.preventDefault(); this.pause(); this.seekPoint(clamp(this.f + d * 8, 0, this.g.length - 1)); }
    };

    // Look around while it plays: drag to orbit, scroll or pinch to move in.
    const stage = this.$('Stage');
    const touches = new Map<number, PointerEvent>();
    let gap = 0;
    stage.onpointerdown = (e) => { stage.setPointerCapture(e.pointerId); touches.set(e.pointerId, e); gap = 0; };
    stage.onpointerup = stage.onpointercancel = (e) => { touches.delete(e.pointerId); gap = 0; };
    stage.onpointermove = (e) => {
      const p = touches.get(e.pointerId);
      if (!p) return;
      touches.set(e.pointerId, e);
      if (touches.size === 1) {
        this.look.yaw -= (e.clientX - p.clientX) * 0.3;
        this.look.pitch = clamp(this.look.pitch - (e.clientY - p.clientY) * 0.2, -60, 14);
      } else {
        const [a, b] = [...touches.values()];
        const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (gap) this.look.zoom = clamp(this.look.zoom + Math.log2(d / gap), -4, 2);
        gap = d;
      }
      if (!this.playing) this.draw();
    };
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.look.zoom = clamp(this.look.zoom - e.deltaY * 0.002, -4, 2);
      if (!this.playing) this.draw();
    }, { passive: false });
    addEventListener('keydown', (e) => {
      if (!this.open || hosted) return;
      if (e.key === 'Escape') this.close();
      if (e.key === ' ' && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement)) { e.preventDefault(); this.toggle(); }
    });
    new ResizeObserver(() => { if (this.open) this.draw(); }).observe(scrub);
  }

  start(run: Run, others: Run[], title: string, onClose: () => void) {
    if (this.open) return;
    const { map } = this;
    this.open = true; this.run = run; this.onClose = onClose;
    this.back = { center: map.getCenter(), zoom: map.getZoom() };
    const t = run.track;
    const n = t.lng.length;
    this.lng = fill(t.lng, 0); this.lat = fill(t.lat, 0); this.g = fill(t.g, 110);

    const avg = (a: number[], w: number) => { const c = [0]; a.forEach((v, i) => c.push(c[i] + v)); return a.map((_, i) => { const lo = Math.max(0, i - w); const hi = Math.min(n, i + w + 1); return (c[hi] - c[lo]) / (hi - lo); }); };
    // GPS points are ~25 m apart and wobble more than that between tall buildings; joined up raw, the
    // runner twitches several times a second. Ease the path here only: distance and the flat map keep the record.
    for (let k = 0; k < 2; k++) { this.lng = avg(this.lng, 1); this.lat = avg(this.lat, 1); }
    // The camera's own path is softer still.
    this.camLng = avg(this.lng, 8); this.camLat = avg(this.lat, 8);
    const cos = Math.cos((this.lat[0] * Math.PI) / 180);
    const dir = this.camLng.map((_, i) => {
      const a = Math.max(0, i - 12); const b = Math.min(n - 1, i + 22);
      return Math.atan2((this.camLng[b] - this.camLng[a]) * cos, this.camLat[b] - this.camLat[a]);
    });
    const s = avg(dir.map(Math.sin), 22); const c = avg(dir.map(Math.cos), 22);
    this.heading = s.map((v, i) => (Math.atan2(v, c[i]) * 180) / Math.PI);

    // Screen time: steady with the clock (stops trimmed), lingering on moments.
    this.moments = moments(run);
    this.D = clamp(34 + run.miles * 2.2, 36, 95);
    const step = t.min.map((v, i) => (i ? Math.min(v - t.min[i - 1], 0.6) : 0));
    const total = step.reduce((a, b) => a + b, 0) || 1;
    const linger = Math.min(1.5, (this.D * 0.35) / Math.max(1, this.moments.length));
    const width = Math.max(4, n * 0.012);
    const w = step.map((v, i) => (v / total) * this.D + this.moments.reduce((a, m) => a + (Math.abs(m.i - i) < width * 3 ? (linger / (width * 2.5)) * Math.exp(-(((m.i - i) / width) ** 2)) : 0), 0));
    this.cum = []; w.reduce((a, v, i) => (this.cum[i] = a + v), 0);
    this.D = this.cum[n - 1];

    if (!this.hosted) document.body.classList.add('theatre');
    this.root.hidden = false;
    this.$('Title').textContent = title;
    this.$('Sub').textContent = [day(run, { weekday: 'long', month: 'long', day: 'numeric' }), `${run.miles.toFixed(1)} mi in ${longTime(run.minutes)}`, clock(run.hour), run.tempF == null ? '' : `${run.tempF}°F`].filter(Boolean).join(', ');
    // Three pixels per point is more than a moving picture needs, and costs phones their frame rate.
    map.setPixelRatio(Math.min(devicePixelRatio, 2));
    map.setCenterClampedToGround(false);
    this.held = false; this.liftAt = -1; this.strip = null;
    map.resize();
    map.stop();

    const b = boundsOf([run]);
    const cam = map.cameraForBounds(b, { padding: this.hosted ? { top: this.root.clientHeight * 0.14, bottom: this.root.clientHeight * 0.3, left: 24, right: 24 } : { top: 90, bottom: 190, left: 60, right: 60 } })!;
    this.overview = { center: [b.getCenter().lng, b.getCenter().lat], zoom: Math.min(cam.zoom! - 0.25, 15), bearing: -24 };

    this.ribbon = new Ribbon(map, run, { lng: this.lng, lat: this.lat, g: this.g, seen: t.lng.map((x) => x != null) });
    this.ribbon.onFrame = () => this.overlay();
    this.aerial = this.canAerial();
    this.setStage();

    const pins = this.$('Pins');
    pins.replaceChildren();
    for (const m of this.moments) {
      if (t.lng[m.i] == null) continue;
      m.el = document.createElement('div'); m.el.className = 'pin'; m.el.textContent = m.label; m.el.style.setProperty('--c', m.color);
      pins.append(m.el);
    }
    this.others = others.slice(-6).map((r) => {
      const el = document.createElement('div'); el.className = 'ghost'; pins.append(el);
      return { run: r, el, lng: fill(r.track.lng, 0), lat: fill(r.track.lat, 0), g: fill(r.track.g, 110) };
    });
    this.$('Ghosts').textContent = this.others.length ? `Small dots: ${this.others.length} other run${this.others.length > 1 ? 's' : ''} of this route` : '';

    this.view = calm ? 'overview' : 'chase';
    this.look = { yaw: 0, pitch: 0, zoom: 0 };
    this.T = 0; this.settled = 0; this.skyAt = -1;
    this.draw();
    if (this.hosted) return;
    foldCredits(map);
    this.play();
    this.$('Play').focus({ preventScroll: true });
  }

  close() {
    if (!this.open) return;
    this.pause();
    if (this.rec) this.finishRecording(false);
    this.open = false;
    const { map } = this;
    if (map.getLayer('ribbon')) map.removeLayer('ribbon');
    map.setTerrain(null);
    for (const id of ['towers', 'aerial']) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of ['dem', 'aerial']) if (map.getSource(id)) map.removeSource(id);
    this.hidden.forEach((id) => map.setLayoutProperty(id, 'visibility', 'visible'));
    this.hidden = [];
    map.setSky({ 'sky-color': INK.land, 'horizon-color': INK.land, 'fog-color': INK.land });
    map.getContainer().style.background = '';
    if (!this.hosted) document.body.classList.remove('theatre');
    this.root.hidden = true;
    map.setPixelRatio(devicePixelRatio);
    map.resize();
    map.jumpTo({ ...this.back, pitch: 0, bearing: 0, elevation: 0 });
    map.setCenterClampedToGround(true);
    this.onClose();
  }

  // ------------------------------------------------------------ set dressing

  /** USGS aerial photos are free and public domain, but stop at the US border. */
  private canAerial() {
    const [x, y] = this.overview.center;
    return x > -125 && x < -66 && y > 24.4 && y < 49.4;
  }

  private setStage() {
    const { map } = this;
    map.addSource('dem', {
      type: 'raster-dem', encoding: 'terrarium', tileSize: 256, maxzoom: 14,
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      attribution: '<a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a>',
    });
    map.setTerrain({ source: 'dem', exaggeration: 1.4 });
    if (this.canAerial()) {
      map.addSource('aerial', {
        type: 'raster', tileSize: 256, maxzoom: 16, bounds: [-125, 24.4, -66, 49.4],
        tiles: ['https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}'],
        attribution: 'Aerial photos: USGS',
      });
    }
    const layers = map.getStyle().layers;
    const firstLabel = layers.find((l) => l.type === 'symbol')?.id;
    const flat = layers.find((l) => l.id === 'building') as { source: string; 'source-layer': string } | undefined;
    if (map.getSource('aerial')) map.addLayer({ id: 'aerial', type: 'raster', source: 'aerial', paint: { 'raster-saturation': -0.25, 'raster-fade-duration': 150 } }, firstLabel);
    if (flat) {
      map.addLayer({
        id: 'towers', type: 'fill-extrusion', source: flat.source, 'source-layer': flat['source-layer'], minzoom: 13,
        paint: { 'fill-extrusion-height': ['coalesce', ['get', 'height'], 5], 'fill-extrusion-base': ['coalesce', ['get', 'min_height'], 0], 'fill-extrusion-opacity': 0.92 },
      }, firstLabel);
    }
    for (const l of layers) {
      if ((['runs', 'others', 'focus', 'focus-case', 'building', 'building-top'].includes(l.id) || (l.type === 'symbol' && !/^place_(suburbs|town|villages)/.test(l.id))) && map.getLayoutProperty(l.id, 'visibility') !== 'none') {
        map.setLayoutProperty(l.id, 'visibility', 'none');
        this.hidden.push(l.id);
      }
    }
    map.addLayer(this.ribbon);
    this.$('Aerial').hidden = !this.canAerial();
    this.dress(); this.buttons();
  }

  /** Light the scene for where the sun really was at this point in the run. */
  private dress() {
    const { map } = this;
    const [a0, z0, a1, z1] = this.run.sun;
    const k = this.f / Math.max(1, this.g.length - 1);
    const alt = lerp(a0, a1, k); const az = turn(z0, z1, k);
    const light = smooth((alt + 7) / 24); // 0 at night, 1 in full day
    const gold = Math.exp(-(((alt - 1) / 7) ** 2)); // peaks as the sun meets the horizon
    const horizon = mixHex(mixHex('#1b2b35', '#a9c0c6', light), '#e08a52', gold * 0.75);
    map.getContainer().style.background = mixHex(INK.ground, horizon, 0.55); // beyond the last tile
    map.setSky({
      'sky-color': mixHex(mixHex('#070d14', '#5d8ba3', light), '#5a5470', gold * 0.4), 'horizon-color': horizon,
      'fog-color': mixHex(INK.land, horizon, 0.45), 'fog-ground-blend': 0.75, 'horizon-fog-blend': 0.6, 'sky-horizon-blend': 0.75,
    });
    map.setLight({ anchor: 'map', position: [1.4, az, clamp(90 - alt, 15, 82)], color: mixHex(mixHex('#8fa6c8', '#ffffff', light), '#ffb27a', gold * 0.8), intensity: lerp(0.28, 0.42, light) });
    if (map.getLayer('towers')) map.setPaintProperty('towers', 'fill-extrusion-color', mixHex('#3a4d5a', this.aerial ? '#b9c0bf' : '#61767f', light));
    if (map.getLayer('aerial')) {
      map.setLayoutProperty('aerial', 'visibility', this.aerial ? 'visible' : 'none');
      map.setPaintProperty('aerial', 'raster-brightness-max', lerp(0.52, 1, light));
    }
  }

  private buttons() {
    this.$('Play').textContent = this.playing ? 'Pause' : this.T >= this.end ? 'Play again' : 'Play';
    this.$('View').textContent = this.view === 'chase' ? 'See whole run' : 'Follow runner';
    this.$('Aerial').setAttribute('aria-pressed', String(this.aerial));
    this.$('Record').textContent = this.rec ? 'Stop and save' : 'Save video';
  }

  // --------------------------------------------------------------- transport

  private get end() { return INTRO + this.D + OUTRO; }

  play() {
    if (this.T >= this.end) this.T = INTRO;
    this.playing = true; this.last = performance.now();
    cancelAnimationFrame(this.raf);
    const tick = (now: number) => {
      if (!this.playing) return;
      this.advance(Math.min(0.1, (now - this.last) / 1000));
      this.last = now;
      if (this.playing) this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    this.buttons();
  }
  pause() { this.playing = false; cancelAnimationFrame(this.raf); this.buttons(); }
  toggle() { if (this.playing) this.pause(); else this.play(); }

  advance(dt: number) {
    // Speed applies to the run itself, not to the fly-in or the finish.
    this.T = Math.min(this.end, this.T + dt * (this.T > INTRO && this.T < INTRO + this.D ? this.speed : 1));
    const hr = this.run.track.hr[Math.round(this.f)] ?? 0;
    this.beat += (dt * hr) / 60;
    this.draw();
    if (this.T >= this.end) { this.pause(); if (this.rec) this.finishRecording(true); }
  }

  /** Hosted: go to a moment of the fly-in, a (fractional) point of the run, or the pull-back. */
  pose(part: 'intro' | 'run' | 'outro', v: number) {
    this.T = part === 'intro' ? v : part === 'run' ? INTRO + valueAt(this.cum, v) : INTRO + this.D + v;
    this.draw();
  }
  set whole(on: boolean) { this.view = on ? 'overview' : 'chase'; }

  seekPoint(i: number) { this.T = INTRO + valueAt(this.cum, i); this.draw(); this.buttons(); }

  /** Everything on screen is a function of T, so scrubbing and recording can't drift. */
  draw() {
    const { map } = this;
    const p = clamp(this.T - INTRO, 0, this.D);
    let i = 0; let j = this.cum.length - 1;
    while (i < j) { const m = (i + j) >> 1; if (this.cum[m] < p) i = m + 1; else j = m; }
    const prev = Math.max(0, i - 1);
    this.f = i === 0 ? 0 : prev + clamp((p - this.cum[prev]) / Math.max(1e-6, this.cum[i] - this.cum[prev]));
    const at = (a: number[]) => { const k = Math.floor(this.f); return lerp(a[k], a[Math.min(k + 1, a.length - 1)], this.f - k); };
    this.ribbon.now = this.f;

    const k = Math.floor(this.f);
    const head = turn(this.heading[k], this.heading[Math.min(k + 1, this.heading.length - 1)], this.f - k);
    // Off to one side: seen from directly behind, a wall is just a line.
    const chase = { center: [at(this.camLng), at(this.camLat)], zoom: (this.root.clientWidth < 760 ? 14.9 : 15.5), pitch: 64, bearing: head + 48 + 16 * Math.sin((this.f / this.g.length) * Math.PI * 5) };
    const wide = { ...this.overview, pitch: 54, bearing: this.overview.bearing + this.T * 0.6 };
    const c = this.view === 'overview' ? 0 : smooth(this.T / INTRO) * (1 - smooth((this.T - INTRO - this.D) / (OUTRO * 0.8)));
    // Ride at a softened ground level. Left alone, the camera bobs with every bump and shakes the runner.
    const { ground } = this.ribbon; let sum = 0; let count = 0;
    for (let q = Math.max(0, k - 40); q <= Math.min(ground.length - 1, k + 40); q++) { const w = 41 - Math.abs(q - this.f); if (w > 0) { sum += ground[q] * w; count += w; } }
    const want = sum / count;
    this.lift = this.liftAt < 0 || Math.abs(this.f - this.liftAt) > 12 ? want : this.lift + (want - this.lift) * 0.06;
    this.liftAt = this.f;
    map.jumpTo({
      elevation: this.lift,
      center: [lerp(wide.center[0], chase.center[0], c), lerp(wide.center[1], chase.center[1], c)],
      zoom: lerp(wide.zoom, chase.zoom, c) + this.look.zoom,
      pitch: clamp(lerp(wide.pitch, chase.pitch, c) + this.look.pitch, 0, 78),
      bearing: turn(wide.bearing, chase.bearing, c) + this.look.yaw,
    });

    this.ribbon.scale = clamp(2 ** (15 - map.getZoom()), 1, 9);

    const now = performance.now();
    if (now - this.settled > 600) { // terrain sharpens as tiles land
      const full = c < 0.5;
      this.ribbon.settle(full ? 0 : k - 160, full ? undefined : k + 260);
      this.settled = now;
    }
    if (Math.abs(this.f - this.skyAt) > this.g.length / 60 || this.skyAt < 0) { this.skyAt = this.f; this.dress(); }
    this.hud();
    map.triggerRepaint();
  }

  // ----------------------------------------------------------------- overlay

  private reading() { return this.run.track.g[Math.round(this.f)]; }

  private hud() {
    const t = this.run.track; const k = Math.round(this.f); const g = this.reading();
    this.$('Now').textContent = g == null ? 'No reading' : String(g);
    this.$('Now').style.setProperty('--c', zone(g));
    const past = Math.max(0, t.min.findIndex((m) => m >= t.min[k] - 5));
    const change = t.g[past] != null && g != null && t.min[k] - t.min[past] > 2 ? g - t.g[past]! : null;
    this.$('Trend').textContent = change == null ? 'mg/dL' : `mg/dL, ${change > 3 ? 'up' : change < -3 ? 'down' : 'steady'}${Math.abs(change) > 3 ? ` ${Math.abs(change)} in 5 min` : ''}`;
    this.$('Mile').textContent = t.mi[k].toFixed(1);
    const a = Math.max(0, k - 14);
    const pace = (t.min[k] - t.min[a]) / (t.mi[k] - t.mi[a]);
    this.$('Pace').textContent = k > 3 && pace < 25 ? mmss(pace) : '–';
    this.$('Hr').textContent = t.hr[k] == null ? '–' : String(t.hr[k]);
    this.$('Time').textContent = t.min[k] >= 60 ? `${Math.floor(t.min[k] / 60)}:${String(Math.floor(t.min[k] % 60)).padStart(2, '0')}` : `${Math.floor(t.min[k])} min`;
    this.$('Trace').setAttribute('aria-valuenow', t.mi[k].toFixed(1));
    this.trace();
  }

  private trace() {
    const c = this.$<HTMLCanvasElement>('Canvas');
    const box = c.parentElement!; const w = box.clientWidth; const h = box.clientHeight; const d = devicePixelRatio;
    if (!w) return;
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
    const x = c.getContext('2d')!;
    x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, h);
    this.paintTrace(x, 0, 0, w, h, 1);
  }

  private paintTrace(x: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number, s: number) {
    const t = this.run.track; const total = t.mi.at(-1)!;
    const top = Math.max(200, ...this.g) + 10;
    const X = (i: number) => x0 + (t.mi[i] / total) * w; const Y = (v: number) => y0 + (1 - (v - 40) / (top - 40)) * h;
    x.fillStyle = 'rgba(59,143,106,.22)'; x.fillRect(x0, Y(180), w, Y(70) - Y(180));
    x.lineWidth = 2.5 * s; x.lineCap = 'round';
    // The line itself never changes, so stroke it once and only move where dim turns to lit.
    const d = x.getTransform().a; const key = [w, h, s, d].join(); const m0 = 8 * s;
    if (this.strip?.key !== key) {
      const paint = (alpha: number) => {
        const c = document.createElement('canvas'); c.width = Math.ceil((w + 2 * m0) * d); c.height = Math.ceil((h + 2 * m0) * d);
        const p = c.getContext('2d')!; p.setTransform(d, 0, 0, d, (m0 - x0) * d, (m0 - y0) * d); p.lineWidth = 2.5 * s; p.lineCap = 'round';
        for (let i = 1; i < this.g.length; i++) {
          if (t.g[i] == null) continue;
          p.strokeStyle = zone(t.g[i]); p.beginPath(); p.moveTo(X(i - 1), Y(this.g[i - 1])); p.lineTo(X(i), Y(this.g[i])); p.stroke();
        }
        if (alpha === 1) return c;
        const faint = document.createElement('canvas'); faint.width = c.width; faint.height = c.height;
        const q = faint.getContext('2d')!; q.globalAlpha = alpha; q.drawImage(c, 0, 0); return faint;
      };
      this.strip = { key, dim: paint(0.35), lit: paint(1) };
    }
    const hx = x0 + (valueAt(t.mi, this.f) / total) * w; const W = w + 2 * m0; const H = h + 2 * m0; const cut = hx - x0 + m0;
    x.save(); x.beginPath(); x.rect(hx, y0 - m0, W - cut, H); x.clip(); x.drawImage(this.strip.dim, x0 - m0, y0 - m0, this.strip.dim.width / d, this.strip.dim.height / d); x.restore();
    x.save(); x.beginPath(); x.rect(x0 - m0, y0 - m0, cut, H); x.clip(); x.drawImage(this.strip.lit, x0 - m0, y0 - m0, this.strip.lit.width / d, this.strip.lit.height / d); x.restore();
    for (const m of this.moments) { x.fillStyle = m.color; x.fillRect(X(m.i) - s, y0 + h - 6 * s, 2 * s, 6 * s); }
    x.fillStyle = INK.ink; x.strokeStyle = INK.ground; x.lineWidth = 3 * s;
    x.beginPath(); x.arc(hx, Y(valueAt(this.g, this.f)), (this.held ? 10 : 7) * s, 0, 7); x.fill(); x.stroke();
  }

  /** Runs inside the map's own frame, so labels can't lag the scene by one. */
  private overlay() {
    const floor = this.$('Trace').parentElement!.clientHeight - 90;
    const put = (el: HTMLElement, p: { x: number; y: number } | null, show = true) => {
      const ok = !!p && show && p.x > -40 && p.x < this.root.clientWidth + 40 && p.y > (this.hosted ? 20 : 70) && p.y < this.root.clientHeight - floor;
      el.style.visibility = ok ? 'visible' : 'hidden';
      if (ok) el.style.transform = `translate(${p!.x.toFixed(1)}px, ${p!.y.toFixed(1)}px)`;
    };
    const k = Math.round(this.f);
    const seen = this.run.track.lng[k] != null;
    const running = this.T > INTRO * 0.6;
    const dot = this.$('Dot');
    put(dot, this.ribbon.project(this.f, metres(valueAt(this.g, this.f))), seen && running);
    dot.style.setProperty('--beat', String(1 + 0.5 * Math.exp(-(this.beat % 1) * 5)));
    dot.style.setProperty('--c', zone(this.reading()));

    const range = this.view === 'overview' || this.T > INTRO + this.D ? Infinity : 70;
    let lastX = -1e3; let lastY = -1e3;
    for (const m of this.moments) {
      if (!m.el) continue;
      const p = this.ribbon.project(m.i, metres(this.g[m.i]) + 22);
      const clear = !p || Math.abs(p.x - lastX) > 130 || Math.abs(p.y - lastY) > 30;
      const show = m.i <= this.f && this.f - m.i < range && clear;
      if (show && p) { lastX = p.x; lastY = p.y; }
      put(m.el, p, show);
    }
    const minute = this.run.track.min[k];
    for (const o of this.others) {
      const i = o.run.track.min.findIndex((m) => m >= minute);
      const idx = i < 0 ? o.lng.length - 1 : i;
      const near = this.nearest(o.lng[idx], o.lat[idx]);
      put(o.el, this.ribbon.projectAt(o.lng[idx], o.lat[idx], this.ribbon.ground[near], metres(o.g[idx])), running && o.run.track.lng[idx] != null);
      o.el.style.setProperty('--c', zone(o.run.track.g[idx]));
    }
    if (this.rec) this.compose();
  }

  private nearest(x: number, y: number) {
    let best = 0; let d = Infinity;
    for (let i = 0; i < this.lng.length; i += 4) { const e = (this.lng[i] - x) ** 2 + (this.lat[i] - y) ** 2; if (e < d) { d = e; best = i; } }
    return best;
  }

  // ------------------------------------------------------------------- video

  private record() {
    const type = videoType();
    const canvas = document.createElement('canvas');
    canvas.width = 1080; canvas.height = 1350;
    if (!type || !canvas.captureStream) { this.$('Note').textContent = "This browser can't record video."; return; }
    const stream = canvas.captureStream(30);
    const media = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 10_000_000 });
    const rec = (this.rec = { media, ctx: canvas.getContext('2d')!, chunks: [] as Blob[], keep: true });
    media.ondataavailable = (e) => rec.chunks.push(e.data);
    const name = `t1dmap-${this.run.date}.${type.includes('mp4') ? 'mp4' : 'webm'}`;
    media.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (!rec.keep) return;
      this.$('Note').textContent = '';
      void save(new Blob(rec.chunks, { type: type.split(';')[0] }), name).then((s) => { this.$('Note').textContent = s; });
    };
    this.$('Note').textContent = 'Recording. Keep this tab open until the run finishes.';
    this.T = 0; this.draw(); media.start(1000); this.play();
  }

  private finishRecording(keep: boolean) {
    const rec = this.rec;
    if (!rec) return;
    this.rec = null; rec.keep = keep; rec.media.stop(); this.pause(); this.buttons();
  }

  private compose() {
    const x = this.rec!.ctx; const W = 1080; const H = 1350;
    const src = this.map.getCanvas();
    const s = Math.max(W / src.width, H / src.height);
    const ox = (W - src.width * s) / 2; const oy = (H - src.height * s) / 2;
    x.drawImage(src, ox, oy, src.width * s, src.height * s);
    const css = (src.width / this.map.getContainer().clientWidth) * s;
    const k = Math.round(this.f); const t = this.run.track; const g = this.reading();
    const spot = (p: { x: number; y: number } | null, r: number, c: string) => {
      if (!p) return;
      x.fillStyle = c; x.strokeStyle = INK.ink; x.lineWidth = r / 3;
      x.beginPath(); x.arc(ox + p.x * css, oy + p.y * css, r, 0, 7); x.fill(); x.stroke();
    };
    if (t.lng[k] != null && this.T > INTRO * 0.6) spot(this.ribbon.project(this.f, metres(valueAt(this.g, this.f))), 13, zone(g));
    const shade = (y: number, h: number, from: number, to: number) => { const q = x.createLinearGradient(0, y, 0, y + h); q.addColorStop(0, `rgba(16,25,30,${from})`); q.addColorStop(1, `rgba(16,25,30,${to})`); x.fillStyle = q; x.fillRect(0, y, W, h); };
    shade(0, 260, 0.85, 0); shade(H - 480, 480, 0, 0.95);
    x.fillStyle = INK.ink; x.textBaseline = 'alphabetic';
    x.font = "600 68px 'Barlow Condensed'"; x.fillText(this.$('Title').textContent ?? '', 56, 104);
    x.fillStyle = INK.soft; x.font = '500 32px Barlow'; x.fillText(this.$('Sub').textContent ?? '', 56, 152, W - 112);
    x.fillStyle = INK.ink; x.font = "600 170px 'Barlow Condensed'"; x.fillText(g == null ? '–' : String(g), 56, H - 230);
    const nw = x.measureText(g == null ? '–' : String(g)).width;
    x.fillStyle = zone(g); x.fillRect(56, H - 216, nw, 8);
    x.fillStyle = INK.soft; x.font = '500 32px Barlow'; x.fillText('mg/dL', 76 + nw, H - 230);
    x.textAlign = 'right'; x.fillText(`mile ${t.mi[k].toFixed(1)}   ${t.hr[k] ?? '–'} bpm`, W - 56, H - 230); x.textAlign = 'left';
    this.paintTrace(x, 56, H - 180, W - 112, 110, 2);
    x.fillStyle = INK.soft; x.font = '400 20px Barlow'; x.fillText(`t1dmap.com    Map © OpenStreetMap contributors, © CARTO${this.aerial ? ', USGS' : ''}`, 56, H - 28);
  }
}

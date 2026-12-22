/**
 * The glucose wall: a WebGL layer that stands a run's CGM trace up on the map.
 * Height is mg/dL, colour is zone, and it only exists as far as the playhead.
 */
import maplibregl from 'maplibre-gl';
import { zone, type Run } from './data';

export const HEIGHT_FLOOR = 40; // mg/dL at street level: a low nearly touches the road
export const metres = (g: number) => Math.max(3, (g - HEIGHT_FLOOR) * 1.05);

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

const VS = `#version 300 es
in vec2 a_xy; in vec2 a_off; in float a_side; in float a_i; in float a_h; in vec3 a_c; in float a_a; in float a_e;
uniform mat4 u_m; uniform float u_z, u_k, u_lo, u_hi, u_w; uniform int u_mode;
out vec3 v_c; out float v_i, v_up, v_h, v_a;
void main() {
  float up = a_side * .5 + .5;
  // 0: wall under the reading  1: cap at the reading  2: flat rail at u_lo  3: wall u_lo..u_hi
  float h = u_mode == 0 ? up * a_h : u_mode == 1 ? a_h : u_mode == 2 ? u_lo : mix(u_lo, u_hi, up);
  vec2 xy = a_xy + (u_mode == 1 || u_mode == 2 ? a_off * a_side * u_w * u_k : vec2(0.));
  gl_Position = u_m * vec4(xy, (h * u_k + a_e) * u_z, 1.);
  v_c = a_c; v_i = a_i; v_up = up; v_h = h; v_a = a_a;
}`;
const FS = `#version 300 es
precision highp float; precision highp int;
in vec3 v_c; in float v_i, v_up, v_h, v_a;
uniform float u_now, u_alpha, u_r70, u_r180; uniform int u_mode; uniform vec3 u_tint; uniform bool u_all;
out vec4 o;
void main() {
  if (v_a < .5 || (!u_all && v_i > u_now)) discard;
  vec3 c = u_all ? u_tint : v_c;
  float a = 1.;
  if (u_mode == 0) {
    a = mix(.10, .62, v_up * v_up);
    // Rule the wall at 70 and 180 so its height can be read, not just felt.
    float px = fwidth(v_h) * 1.2;
    float rule = max(1. - smoothstep(0., px, abs(v_h - u_r70)), 1. - smoothstep(0., px, abs(v_h - u_r180)));
    c = mix(c, vec3(1.), rule * .55); a = max(a, rule * .5);
  }
  float head = u_all ? 0. : exp(-(u_now - v_i) * .16);
  c = mix(c, vec3(1.), head * .45);
  a = min(1., a + head * .2) * u_alpha;
  o = vec4(c * a, a);
}`;

const F = 11; // floats per vertex

export class Ribbon implements maplibregl.CustomLayerInterface {
  id = 'ribbon';
  type = 'custom' as const;
  renderingMode = '3d' as const;
  now = 0;
  /** Ground elevation (metres, absolute) at each point. */
  ground: Float32Array;
  onFrame: (() => void) | null = null;
  /** Exaggerates the wall when seen from far off, where true size would vanish. */
  scale = 1;

  private soil: Float32Array; // as sampled; `ground` is this, eased
  private gl!: WebGL2RenderingContext;
  private prog!: WebGLProgram;
  private vao!: WebGLVertexArrayObject;
  private groundBuf!: WebGLBuffer;
  private dirty = true;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private origin: maplibregl.MercatorCoordinate;
  private perMetre: number;
  private matrix: Float64Array | null = null;

  constructor(private map: maplibregl.Map, private run: Run, readonly path: { lng: number[]; lat: number[]; g: number[]; seen: boolean[] }) {
    this.origin = maplibregl.MercatorCoordinate.fromLngLat([path.lng[0], path.lat[0]]);
    this.perMetre = this.origin.meterInMercatorCoordinateUnits();
    // Until terrain tiles arrive, trust the watch's altimeter.
    let last = run.track.alt.find((a) => a != null) ?? 0;
    this.soil = Float32Array.from(run.track.alt, (a) => (last = a ?? last));
    this.ground = Float32Array.from(this.soil);
    this.ease(0, this.soil.length);
  }

  onAdd(_: maplibregl.Map, gl0: WebGLRenderingContext | WebGL2RenderingContext) {
    const gl = (this.gl = gl0 as WebGL2RenderingContext);
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const p = (this.prog = gl.createProgram()!);
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    for (const n of ['u_m', 'u_z', 'u_k', 'u_lo', 'u_hi', 'u_w', 'u_mode', 'u_now', 'u_alpha', 'u_r70', 'u_r180', 'u_tint', 'u_all']) this.u[n] = gl.getUniformLocation(p, n);

    const { lng, lat, g, seen } = this.path;
    const n = lng.length;
    const at = lng.map((x, i) => { const m = maplibregl.MercatorCoordinate.fromLngLat([x, lat[i]]); return [m.x - this.origin.x, m.y - this.origin.y]; });
    const v = new Float32Array(n * 2 * F);
    for (let i = 0; i < n; i++) {
      const a = at[Math.max(0, i - 1)]; const b = at[Math.min(n - 1, i + 1)];
      const dx = b[0] - a[0]; const dy = b[1] - a[1]; const len = Math.hypot(dx, dy) || 1;
      const c = rgb(zone(this.run.track.g[i]));
      for (const [k, side] of [-1, 1].entries()) {
        v.set([at[i][0], at[i][1], (-dy / len) * this.perMetre, (dx / len) * this.perMetre, side, i, metres(g[i]), ...c, seen[i] ? 1 : 0], (i * 2 + k) * F);
      }
    }
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    let o = 0;
    for (const [name, size] of [['a_xy', 2], ['a_off', 2], ['a_side', 1], ['a_i', 1], ['a_h', 1], ['a_c', 3], ['a_a', 1]] as const) {
      const l = gl.getAttribLocation(p, name);
      if (l >= 0) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, F * 4, o * 4); }
      o += size;
    }
    this.groundBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.groundBuf);
    const e = gl.getAttribLocation(p, 'a_e');
    gl.enableVertexAttribArray(e); gl.vertexAttribPointer(e, 1, gl.FLOAT, false, 4, 0);
    gl.bindVertexArray(null);
  }

  onRemove() { this.gl.deleteProgram(this.prog); this.gl.deleteVertexArray(this.vao); }

  /** Re-read the terrain under points [a, b). Sharper tiles arrive as the camera moves in. */
  settle(a = 0, b = this.ground.length) {
    for (let i = Math.max(0, a); i < Math.min(b, this.ground.length); i++) {
      const q = this.map.queryTerrainElevation([this.path.lng[i], this.path.lat[i]]);
      if (q != null && Math.abs(q) > 0.01) this.soil[i] = q; // exactly 0 = tile not loaded yet
    }
    this.ease(a - 4, b + 4);
    this.dirty = true;
  }

  private ease(a: number, b: number) {
    const n = this.soil.length;
    for (let i = Math.max(0, a); i < Math.min(b, n); i++) {
      let sum = 0; let w = 0;
      for (let q = Math.max(0, i - 4); q <= Math.min(n - 1, i + 4); q++) { const k = 5 - Math.abs(q - i); sum += this.soil[q] * k; w += k; }
      this.ground[i] = sum / w;
    }
  }

  render(gl0: WebGLRenderingContext | WebGL2RenderingContext, args: maplibregl.CustomRenderMethodInput) {
    const gl = gl0 as WebGL2RenderingContext;
    // Shift the origin in float64; float32 mercator jitters by metres up close.
    const m = Float64Array.from(args.defaultProjectionData.mainMatrix);
    for (let r = 0; r < 4; r++) m[12 + r] += m[r] * this.origin.x + m[4 + r] * this.origin.y;
    this.matrix = m;

    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    if (this.dirty) {
      const e = new Float32Array(this.ground.length * 2);
      this.ground.forEach((v, i) => { e[i * 2] = v; e[i * 2 + 1] = v; });
      gl.bindBuffer(gl.ARRAY_BUFFER, this.groundBuf);
      gl.bufferData(gl.ARRAY_BUFFER, e, gl.DYNAMIC_DRAW);
      this.dirty = false;
    }
    const u = this.u;
    gl.uniformMatrix4fv(u.u_m, false, Float32Array.from(m));
    gl.uniform1f(u.u_z, this.perMetre);
    gl.uniform1f(u.u_k, this.scale);
    gl.uniform1f(u.u_now, this.now);
    gl.uniform1f(u.u_r70, metres(70)); gl.uniform1f(u.u_r180, metres(180));
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE); gl.depthMask(false);

    const draw = (mode: number, alpha: number, all = false, lo = 0, hi = 0, w = 0) => {
      gl.uniform1i(u.u_mode, mode); gl.uniform1f(u.u_alpha, alpha); gl.uniform1i(u.u_all, all ? 1 : 0);
      gl.uniform1f(u.u_lo, lo); gl.uniform1f(u.u_hi, hi); gl.uniform1f(u.u_w, w);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.ground.length * 2);
    };
    // Ghosted through buildings and hills first, then solid where it is in the open.
    gl.disable(gl.DEPTH_TEST);
    gl.uniform3f(u.u_tint, 0.91, 0.94, 0.93);
    draw(2, 0.34, true, 2, 0, 2.2); // the road ahead
    draw(0, 0.3);
    draw(1, 0.5, false, 0, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.uniform3f(u.u_tint, 0.37, 0.7, 0.55);
    draw(3, 0.06, true, metres(70), metres(180)); // the in-range corridor
    draw(2, 0.5, true, metres(70), 0, 0.7);
    draw(2, 0.5, true, metres(180), 0, 0.7);
    draw(0, 0.75);
    draw(1, 1, false, 0, 0, 3.2);
    gl.depthMask(true);
    gl.bindVertexArray(null);
    this.onFrame?.();
  }

  /** Screen position (CSS px) of a height above the path, or null when behind the camera. */
  project(f: number, height: number): { x: number; y: number; w: number } | null {
    if (!this.matrix) return null;
    const i = Math.min(Math.floor(f), this.ground.length - 1); const j = Math.min(i + 1, this.ground.length - 1); const t = f - i;
    const mix = (a: ArrayLike<number>) => a[i] + (a[j] - a[i]) * t;
    return this.projectAt(mix(this.path.lng), mix(this.path.lat), mix(this.ground), height);
  }

  projectAt(lng: number, lat: number, ground: number, height: number) {
    if (!this.matrix) return null;
    const p = maplibregl.MercatorCoordinate.fromLngLat([lng, lat]);
    const v = [p.x - this.origin.x, p.y - this.origin.y, (ground + height * this.scale) * this.perMetre, 1];
    const m = this.matrix;
    const c = [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r]);
    if (c[3] <= 0) return null;
    const el = this.map.getContainer();
    return { x: ((c[0] / c[3] + 1) / 2) * el.clientWidth, y: ((1 - c[1] / c[3]) / 2) * el.clientHeight, w: c[3] };
  }
}

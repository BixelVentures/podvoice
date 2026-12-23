// The live painter: WebGL2, one drawing call for a hand, whatever the number of squares. Two small tables go to the
// graphics chip (about 15 kB a picture) and it draws a rounded square in every cell.
import {CORNER} from './hand-drawing';
import type {Sheet} from './hand-drawing';

const VERTEX = `#version 300 es
precision highp float;
uniform vec4 box; uniform vec2 wall; out vec2 at;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  at = box.xy + corner * box.zw;
  vec2 q = at / wall * 2. - 1.;
  gl_Position = vec4(q.x, -q.y, 0., 1.);
}`;
const FRAGMENT = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D fine, coarse; uniform vec3 fineAt, coarseAt; uniform vec4 shadow, tone; uniform float ratio;
in vec2 at; out vec4 ink;
// How much of this pixel a rounded square of this side covers, d from its middle.
float square(vec2 d, float side) {
  float r = side * ${CORNER.toFixed(3)};
  vec2 q = abs(d) - side * .5 + r;
  return clamp(.5 - (length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r) * ratio, 0., 1.);
}
vec4 cell(sampler2D table, vec3 place, out vec2 d) {
  vec2 c = (at - place.xy) / place.z;
  ivec2 i = ivec2(floor(c));
  d = (fract(c) - .5) * place.z;
  ivec2 n = textureSize(table, 0);
  return i.x < 0 || i.y < 0 || i.x >= n.x || i.y >= n.y ? vec4(0.) : texelFetch(table, i, 0);
}
vec4 over(vec4 under, vec3 color, float alpha) { return vec4(color * alpha, alpha) + under * (1. - alpha); }
void main() {
  vec2 d;
  vec4 w = cell(coarse, coarseAt, d);
  ink = vec4(0.);
  if (w.r > .06) ink = over(ink, shadow.rgb, shadow.a * square(d, w.r * coarseAt.z));
  if (w.g > .06) ink = over(ink, tone.rgb, tone.a * square(d, w.g * coarseAt.z));
  vec4 f = cell(fine, fineAt, d);
  if (f.a > .06) ink = over(ink, f.rgb, square(d, f.a * fineAt.z));
}`;
const NAMES = ['box', 'wall', 'fine', 'coarse', 'fineAt', 'coarseAt', 'shadow', 'tone', 'ratio'] as const;

/** A canvas over the wall. `begin` clears it, `lay` puts one hand on it. False where there is no WebGL2: use a pen. */
export class Glass {
  private gl: WebGL2RenderingContext | null = null;
  private place = {} as Record<typeof NAMES[number], WebGLUniformLocation | null>;
  private tables: WebGLTexture[] = [];
  private readonly canvas: HTMLCanvasElement;
  private size = {w: 0, h: 0, ratio: 1};

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.start);
    this.start();
  }

  get works() { return this.gl !== null; }

  private readonly lost = (event: Event) => {
    event.preventDefault();
    this.gl = null;
  };

  private readonly start = () => {
    const gl = this.canvas.getContext('webgl2', {alpha: true, premultipliedAlpha: true, antialias: false, depth: false,
      stencil: false, powerPreference: 'low-power'});
    if (!gl) return;
    const program = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type);
      if (!shader) return;
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    for (const name of NAMES) this.place[name] = gl.getUniformLocation(program, name);
    gl.uniform1i(this.place.fine, 0);
    gl.uniform1i(this.place.coarse, 1);
    this.tables = [0, 1].map(unit => {
      const table = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, table);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return table;
    });
    gl.bindVertexArray(gl.createVertexArray());
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.gl = gl;
  };

  begin(w: number, h: number) {
    const {gl, canvas} = this;
    if (!gl) return false;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const [width, height] = [Math.round(w * ratio), Math.round(h * ratio)];
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    this.size = {w, h, ratio};
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return true;
  }

  lay({fine, wall, cell, grid, shadow, dark, tone}: Sheet) {
    const {gl, place, size} = this;
    if (!gl) return;
    [fine, wall].forEach((table, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.tables[unit] ?? null);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, table.cols, table.rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, table.data);
    });
    const left = Math.min(fine.left, wall.left);
    const top = Math.min(fine.top, wall.top);
    const right = Math.max(fine.left + fine.cols * cell, wall.left + wall.cols * grid);
    const bottom = Math.max(fine.top + fine.rows * cell, wall.top + wall.rows * grid);
    gl.uniform4f(place.box, left, top, right - left, bottom - top);
    gl.uniform2f(place.wall, size.w, size.h);
    gl.uniform3f(place.fineAt, fine.left, fine.top, cell);
    gl.uniform3f(place.coarseAt, wall.left, wall.top, grid);
    gl.uniform4f(place.shadow, shadow[0] / 255, shadow[1] / 255, shadow[2] / 255, dark);
    gl.uniform4f(place.tone, tone[0] / 255, tone[1] / 255, tone[2] / 255, 0.9);
    gl.uniform1f(place.ratio, size.ratio);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Give the graphics chip its memory back when the page closes. */
  close() {
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.canvas.removeEventListener('webglcontextrestored', this.start);
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
  }
}

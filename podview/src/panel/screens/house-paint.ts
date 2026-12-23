// The house's dots on the graphics chip: several thousand of them stay crisp at any scale and move with the fingers at
// the screen's own pace, because only the view and each room's look are sent per frame; the dots themselves are sent
// once. A dot is as large as it is solid, in the grain of every dot picture (ui/dots.tsx).
import {grain} from '../../ui/dots';
import type {Spot, View} from './house-camera';
import {DOT_FIELDS, PITCH} from './house-model';

/** How a room (or a storey's stairs and rim) looks now, each 0-1. */
export interface Look {
  /** Its lights are on, and how bright. */
  lit: number;
  level: number;
  /** It is the one looked at. */
  near: number;
  /** How much of it is there (less, when another room is looked at). */
  there: number;
}

type Rgb = readonly [number, number, number];
export interface Inks {
  quiet: Rgb;
  dim: Rgb;
  bright: Rgb;
}

/** The most looks a house has: 30 rooms on each of 4 storeys, and each storey's own (custom_components/podvoice/
 *  house.py). */
const LOOKS = 124;

/** The most storeys. */
const STOREYS = 4;

// The same picture as house-camera.ts's `project`: no perspective, so what is under a finger stays under it.
const VERTEX = `#version 300 es
layout(location=0) in vec2 corner;
layout(location=1) in vec3 spot;
layout(location=2) in vec3 kind;
layout(location=3) in vec3 way;
uniform vec3 from;
uniform vec4 turn;
uniform vec3 sheet;
uniform vec2 size;
uniform float lifts[${String(STOREYS)}];
uniform vec4 looks[${String(LOOKS)}];
uniform vec3 quiet, dim, bright;
out vec2 place;
out vec4 ink;
void main() {
  vec4 look = looks[int(kind.z + .5)];
  bool stands = dot(way.xy, way.xy) > .5;
  float solid = stands ? .02 : mix(kind.x + look.z * .28 * kind.y, kind.y * (.45 + .55 * look.y), look.x);
  float far = ${(PITCH / 2).toFixed(1)} * (${grain(0).toFixed(3)} + ${(grain(1) - grain(0)).toFixed(3)} * clamp(solid, 0., 1.));
  if (stands) far *= 1.16;
  // One dot of the screen more on every side, for a soft edge.
  float grown = far + 1.2 / sheet.z;
  place = corner * grown / far;
  vec3 at = spot + vec3(0., 0., lifts[int(way.z + .5)]) - from +
    (stands ? vec3(vec2(-way.y, way.x) * corner.x, corner.y) : vec3(corner, 0.)) * grown;
  float across = at.x * turn.x + at.y * turn.y;
  float near = at.y * turn.x - at.x * turn.y;
  vec2 dots = sheet.xy + vec2(across, near * turn.w - at.z * turn.z) * sheet.z;
  gl_Position = vec4(dots.x / size.x * 2. - 1., 1. - dots.y / size.y * 2., 0., 1.);
  // A wall goes as the house turns it away from us, never at once.
  float seen = stands ? smoothstep(.02, .3, dot(way.xy, vec2(-turn.y, turn.x))) : 1.;
  float alpha = mix(stands ? .42 * kind.x : .34 + .3 * kind.x + .16 * look.z,
    stands ? kind.x * (.35 + .4 * look.y) : 1., look.x);
  ink = vec4(mix(quiet, mix(dim, bright, .5 * look.y), look.x), alpha * look.w * seen);
  if (ink.a < .004) gl_Position = vec4(2., 2., 2., 1.);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 place;
in vec4 ink;
out vec4 colour;
void main() {
  vec2 inner = (1. - abs(place)) / max(fwidth(place), 1e-5);
  float cover = clamp(inner.x + .5, 0., 1.) * clamp(inner.y + .5, 0., 1.) * ink.a;
  colour = vec4(ink.rgb * cover, cover);
}`;

export interface Painter {
  paint: (view: View, middle: Spot, dots: number, looks: readonly Look[]) => void;
  destroy: () => void;
}

/** Null where there is no such chip (a test): the names stand alone. */
export function paintHouse(canvas: HTMLCanvasElement, house: Float32Array<ArrayBuffer>, inks: Inks,
  again: () => void): Painter | null {
  const context = canvas.getContext('webgl2', {alpha: true, antialias: false, depth: false});
  if (!context) return null;
  const gl = context;
  const looks = new Float32Array(LOOKS * 4);
  const lifts = new Float32Array(STOREYS);
  let places: Record<'from' | 'turn' | 'sheet' | 'size' | 'lifts' | 'looks', WebGLUniformLocation | null> | null = null;

  const build = () => {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type);
      if (!shader) return;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, house, gl.STATIC_DRAW);
    for (const [at, fields, from] of [[1, 3, 0], [2, 3, 3], [3, 3, 6]] as const) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, fields, gl.FLOAT, false, DOT_FIELDS * 4, from * 4);
      gl.vertexAttribDivisor(at, 1);
    }
    for (const name of ['quiet', 'dim', 'bright'] as const) {
      gl.uniform3f(gl.getUniformLocation(program, name), ...inks[name]);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const at = (name: string) => gl.getUniformLocation(program, name);
    places = {from: at('from'), turn: at('turn'), sheet: at('sheet'), size: at('size'), lifts: at('lifts'),
      looks: at('looks')};
  };
  // iOS may take the chip's memory while the app is away; everything is sent once more when it is given back.
  const lost = (event: Event) => {
    event.preventDefault();
    places = null;
  };
  const back = () => {
    build();
    again();
  };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', back);
  build();
  return {
    paint(view, middle, dots, all) {
      if (!places) return;
      all.forEach(({lit, level, near, there}, index) => { looks.set([lit, level, near, there], index * 4); });
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform3f(places.from, view.x, view.y, view.z);
      gl.uniform4f(places.turn, Math.cos(view.yaw), Math.sin(view.yaw), Math.cos(view.pitch), Math.sin(view.pitch));
      gl.uniform3f(places.sheet, middle.x * dots, middle.y * dots, Math.exp(view.zoom) * dots);
      view.lifts.forEach((lift, index) => { lifts[index] = lift; });
      gl.uniform1fv(places.lifts, lifts);
      gl.uniform2f(places.size, canvas.width, canvas.height);
      gl.uniform4fv(places.looks, looks);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, house.length / DOT_FIELDS);
    },
    destroy() {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', back);
      places = null;
    },
  };
}

// The house's dots on the graphics chip: several thousand of them stay crisp at any scale and move with the fingers at
// the screen's own pace, because only the view and each room's look are sent per frame; the dots themselves are sent
// once. A dot is as large as it is solid, in the grain of every dot picture (ui/dots.tsx).
import {grain} from '../../ui/dots';
import type {Spot, View} from './house-camera';
import {DOT_FIELDS, PITCH, TALL} from './house-model';
import type {House} from './house-model';
import type {Walls} from './house-walls';

/** How a room (or a storey's stairs and rim, or the car) looks now, each 0-1. */
export interface Look {
  /** Its lights are on, and how bright. */
  lit: number;
  level: number;
  /** It is the one looked at. */
  near: number;
  /** How much of it is there (less, when another room is looked at). */
  there: number;
}

export type Rgb = readonly [number, number, number];
export interface Inks {
  quiet: Rgb;
  dim: Rgb;
  bright: Rgb;
  car: Rgb;
  tire: Rgb;
}

/** The most storeys. */
const STOREYS = 4;
/** What changes from frame to frame for a room or a wall is in a small table, this wide: the looks first (30 rooms on
 *  each of 4 storeys, each storey's own, and the car: custom_components/podvoice/house.py), then the walls. */
const WIDE = 64;
const LOOKS = 128;

// The same picture as house-camera.ts's `project`: no perspective, so what is under a finger stays under it.
const VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 corner;
layout(location=1) in vec3 spot;
layout(location=2) in vec3 kind;
layout(location=3) in vec3 way;
layout(location=4) in float part;
uniform sampler2D table;
uniform vec3 from;
uniform vec4 turn;
uniform vec3 sheet;
uniform vec2 size;
uniform float lifts[${String(STOREYS)}];
uniform vec3 quiet, dim, bright, car, tire;
out vec2 place;
out vec4 ink;
vec4 row(float index) {
  int at = int(index + .5);
  return texelFetch(table, ivec2(at % ${String(WIDE)}, at / ${String(WIDE)}), 0);
}
float half_(float solid) {
  return ${(PITCH / 2).toFixed(1)} *
    (${grain(0).toFixed(3)} + ${(grain(1) - grain(0)).toFixed(3)} * clamp(solid, 0., 1.));
}
void main() {
  bool floors = part < .5, rim = part > .5 && part < 1.5, edge = part > 2.5 && part < 3.5;
  bool wall = part > 1.5 && part < 3.5, drives = part > 3.5;
  vec3 at = spot;
  vec4 look;
  float stood = 0., over = 0.;
  if (wall) {
    vec4 now = row(${String(LOOKS)}. + kind.z);
    look = mix(row(now.z), row(now.w), now.y);
    stood = clamp(now.x / ${TALL.toFixed(1)}, 0., 1.);
    at.z = edge ? max(now.x, 1.5) : now.x - spot.z;
    over = at.z;
  } else look = row(kind.z);
  float lit = look.x, level = look.y, near = look.z;

  vec2 far = vec2(floors ? half_(mix(kind.x + near * .28 * kind.y, kind.y * (.45 + .55 * level), lit))
    : edge ? 3.7 : wall ? 1.9 : drives ? 2.7 : 1.5);
  if (edge) far.y = 2.2 + 1.2 * stood;
  // One dot of the screen more on every side, for a soft edge.
  vec2 grown = far + 1.2 / sheet.z;
  place = corner * grown / far;
  vec2 lies = corner * grown;
  at += vec3(0., 0., lifts[int(way.z + .5)]) - from;
  if (floors) at.xy += lies;
  else if (!drives) at += vec3(vec2(-way.y, way.x) * lies.x, lies.y);
  float across = at.x * turn.x + at.y * turn.y;
  float down = (at.y * turn.x - at.x * turn.y) * turn.w - at.z * turn.z;
  // The car's dots look at us, as in its other pictures.
  if (drives) { across += lies.x; down += lies.y; }
  vec2 dots = sheet.xy + vec2(across, down) * sheet.z;
  gl_Position = vec4(dots.x / size.x * 2. - 1., 1. - dots.y / size.y * 2., 0., 1.);

  float faces = dot(way.xy, vec2(-turn.y, turn.x));
  float alpha;
  vec3 warm = mix(dim, bright, .5 * level);
  if (drives) {
    float up = sqrt(max(0., 1. - dot(way.xy, way.xy)));
    alpha = smoothstep(.0, .25, faces * turn.z + up * turn.w) * (part > 5.5 ? .34 : part > 4.5 ? .8 : .72);
    ink = vec4(part > 4.5 && part < 5.5 ? tire : car, alpha * look.w);
  } else {
    if (floors) alpha = mix(.34 + .3 * kind.x + .16 * near, 1., lit);
    else if (rim) alpha = .42 * kind.x * smoothstep(.02, .3, faces);
    else if (edge) alpha = mix(.3 + .32 * stood, .5 + .5 * stood, max(lit, near * stood * .6));
    // Under the floor there is no wall.
    else alpha = kind.x * smoothstep(0., 5., over) * mix(.42 + .12 * near, .4 + .3 * level, lit);
    ink = vec4(mix(quiet, warm, lit), alpha * look.w);
  }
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
  paint: (view: View, middle: Spot, dots: number, looks: readonly Look[], standing: Walls['standing']) => void;
  /** The car's colour. */
  tint: (car: Rgb) => void;
  destroy: () => void;
}

/** Null where there is no such chip (a test): the names stand alone. */
export function paintHouse(canvas: HTMLCanvasElement, house: House, inks: Inks, again: () => void): Painter | null {
  const context = canvas.getContext('webgl2', {alpha: true, antialias: false, depth: false});
  if (!context) return null;
  const gl = context;
  const tall = Math.ceil((LOOKS + house.walls.length) / WIDE);
  const table = new Float32Array(WIDE * tall * 4);
  // Whose light each wall can have.
  house.walls.forEach(({one, other}, index) => {
    table.set([0, 0, one.whose, (other ?? one).whose], (LOOKS + index) * 4);
  });
  const lifts = new Float32Array(STOREYS);
  let tone = inks.car;
  let places: Record<'from' | 'turn' | 'sheet' | 'size' | 'lifts' | 'car', WebGLUniformLocation | null> | null = null;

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
    gl.bufferData(gl.ARRAY_BUFFER, house.dots, gl.STATIC_DRAW);
    for (const [at, fields, from] of [[1, 3, 0], [2, 3, 3], [3, 3, 6], [4, 1, 9]] as const) {
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, fields, gl.FLOAT, false, DOT_FIELDS * 4, from * 4);
      gl.vertexAttribDivisor(at, 1);
    }
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, WIDE, tall, 0, gl.RGBA, gl.FLOAT, table);
    for (const which of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, which, gl.NEAREST);
    const at = (name: string) => gl.getUniformLocation(program, name);
    for (const name of ['quiet', 'dim', 'bright', 'tire'] as const) gl.uniform3f(at(name), ...inks[name]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    places = {from: at('from'), turn: at('turn'), sheet: at('sheet'), size: at('size'), lifts: at('lifts'),
      car: at('car')};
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
    paint(view, middle, dots, looks, standing) {
      if (!places) return;
      looks.forEach(({lit, level, near, there}, index) => { table.set([lit, level, near, there], index * 4); });
      standing.forEach(({height, lean}, index) => { table.set([height, lean], (LOOKS + index) * 4); });
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WIDE, tall, gl.RGBA, gl.FLOAT, table);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform3f(places.from, view.x, view.y, view.z);
      gl.uniform4f(places.turn, Math.cos(view.yaw), Math.sin(view.yaw), Math.cos(view.pitch), Math.sin(view.pitch));
      gl.uniform3f(places.sheet, middle.x * dots, middle.y * dots, Math.exp(view.zoom) * dots);
      view.lifts.forEach((lift, index) => { lifts[index] = lift; });
      gl.uniform1fv(places.lifts, lifts);
      gl.uniform2f(places.size, canvas.width, canvas.height);
      gl.uniform3f(places.car, ...tone);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, house.dots.length / DOT_FIELDS);
    },
    tint(car) { tone = car; },
    destroy() {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', back);
      places = null;
    },
  };
}

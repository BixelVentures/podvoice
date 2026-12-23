// The user's own hand in the wall. Not a figure of a hand laid on top: a volume with a palm, a thumb that crosses and
// four fingers, lit from above, seen through the wall's own squares. Where the hand is, each square of the wall is
// split in four; around it the wall's squares stay whole.
//
// Points in, canvas out. Nothing here waits, animates or draws lots: the same points at the same time give the same
// picture. `Rig` holds what must not jitter (the bones' lengths, the hand's size, its depth); `Field` works out how
// high the hand stands over every small square; `paintHand` lays the squares on a canvas.

/** z: towards the viewer, in the same unit as x and y. MediaPipe's z is the other way and is turned in `Rig`. */
export interface Point {x: number; y: number; z?: number}
export type Rgb = readonly [number, number, number];
export type Side = 'left' | 'right';

export interface HandLook {
  /** The wall's square, px. The hand's own are half of it. */
  grid: number;
  offsetX?: number;
  offsetY?: number;
  /** 0–1: the hand comes out of the wall and goes back into it. */
  awake: number;
  /** 0–1: thumb and index finger near each other, and 1 when they hold. */
  shut: number;
  /** What the held thing is made of. */
  tone: Rgb;
  /** ms. Only the squares on their way to the finger tips use it. */
  t: number;
  night?: number;
  /** How much must stay free here for words (0–1). */
  clear?: (x: number, y: number) => number;
}

// ---- The hand's build, in palms (wrist to the middle knuckle, about 9.5 cm) ----
const PARENT = [-1, 0, 1, 2, 3, 0, 5, 6, 7, 0, 9, 10, 11, 0, 13, 14, 15, 0, 17, 18, 19] as const;
const LENGTH = [0, 0.36, 0.42, 0.34, 0.28, 0.98, 0.46, 0.27, 0.2, 1, 0.5, 0.31, 0.21, 0.94, 0.46, 0.29, 0.21, 0.88,
  0.36, 0.21, 0.19] as const;
const RADIUS = [0.2, 0.19, 0.145, 0.112, 0.088, 0.128, 0.105, 0.09, 0.077, 0.13, 0.11, 0.094, 0.08, 0.124, 0.103,
  0.088, 0.075, 0.112, 0.09, 0.076, 0.066] as const;
// The joints that can come to lie over the palm.
const FOLDS = [3, 4, 6, 7, 8, 10, 11, 12, 14, 15, 16, 18, 19, 20] as const;
const LEARN = {bone: 0.05, low: 0.72, high: 1.35, size: 180, depth: 70, face: 90} as const;

const {abs, floor, hypot, max, min, round, sin, sqrt} = Math;
const clamp = (value: number, low = 0, high = 1) => (value < low ? low : value > high ? high : value);
const soft = (from: number, to: number, value: number) => {
  const k = clamp((value - from) / (to - from));
  return k * k * (3 - 2 * k);
};
const closer = (ms: number, half: number) => 1 - 2 ** (-ms / half);

/** What stays the same about a hand: how long its bones are and how large it is. It gives the points their depth. */
export class Rig {
  /** x, y, z of the 21 points, px. */
  readonly p = new Float64Array(63);
  size = 0;
  /** 1: the viewer sees the back of the hand, as his own when he reaches out. -1: the palm. */
  back = 1;
  private readonly bone = Float64Array.from(LENGTH);
  private readonly rise = new Float64Array(21);
  private readonly lay = new Float64Array(21);
  private last: number | null = null;

  forget() { this.last = null; }

  /** `side` is the user's hand; null when it is not known (then the palm is taken to face the camera). */
  take(points: readonly Point[], t: number, side: Side | null = null) {
    const {p, bone, rise} = this;
    const fresh = this.last === null || t < this.last || t - this.last > 400;
    const ms = this.last === null ? 0 : clamp(t - this.last, 0, 100);
    this.last = t;
    const deep = points.some(point => point.z !== undefined && point.z !== 0);
    for (let i = 0; i < 21; i++) {
      const point = points[i];
      p[3 * i] = point?.x ?? 0;
      p[3 * i + 1] = point?.y ?? 0;
    }
    const x = (i: number) => p[3 * i] ?? 0;
    const y = (i: number) => p[3 * i + 1] ?? 0;
    const flat = (a: number, b: number) => hypot(x(a) - x(b), y(a) - y(b));
    // A hand turned away looks smaller in some directions, never larger: the largest measure is the hand's size.
    const size = max(flat(0, 5) / 0.98, flat(0, 9), flat(0, 17) / 0.88, flat(5, 17) / 0.72);
    if (fresh) { this.size = size; bone.set(LENGTH); rise.fill(0); }
    else this.size += (size - this.size) * closer(ms, LEARN.size);
    const s = this.size || 1;

    // The palm's turn: the index finger's knuckle left of the little finger's or right of it, seen from the wrist.
    const turn = ((x(5) - x(0)) * (y(17) - y(0)) - (y(5) - y(0)) * (x(17) - x(0))) / (0.62 * s * s);
    const face = clamp((side === null ? abs(turn) : side === 'right' ? turn : -turn) * 1.3, -1, 1);
    this.back = fresh ? face : this.back + (face - this.back) * closer(ms, LEARN.face);

    const fold = this.back >= 0 ? -1 : 1;
    const share = fresh ? 1 : closer(ms, LEARN.depth);
    for (let i = 1; i < 21; i++) {
      const up = PARENT[i] ?? 0;
      const seen = flat(i, up) / s;
      const usual = LENGTH[i] ?? 0;
      const knuckle = i === 5 || i === 9 || i === 13 || i === 17;
      // Longer than believed: the bone is that long. Shorter: it leans, and only long shortness is believed.
      const known = bone[i] ?? usual;
      if (seen > known) bone[i] = min(usual * LEARN.high, known + (seen - known) * (fresh ? 1 : LEARN.bone * 4));
      else if (seen > known * 0.9) bone[i] = max(usual * LEARN.low, known + (seen - known) * LEARN.bone * 0.2);
      const long = bone[i] ?? usual;
      const lean = sqrt(max(0, long * long * 0.94 - seen * seen));
      let dz = knuckle || i < 3 ? 0 : fold * lean;
      if (deep) {
        // The finder's own depth says which way and roughly how much; the bone's length says how much it can be.
        const told = ((points[i]?.z ?? 0) - (points[up]?.z ?? 0)) / s;
        const way = clamp(told / 0.08, -1, 1);
        dz = knuckle ? clamp(told, -0.6, 0.6) * 0.7 : 0.4 * clamp(told, -long, long) + 0.6 * way * min(lean, long);
      }
      rise[i] = (rise[i] ?? 0) + (dz - (rise[i] ?? 0)) * share;
      p[3 * i + 2] = (p[3 * up + 2] ?? 0) + (rise[i] ?? 0) * s;
    }
    p[2] = 0;
    this.rest(share);
  }

  // A finger or thumb folded over the palm lies on it and never in it: on the near side when the palm is seen, behind
  // the hand when the back is.
  private rest(share: number) {
    const {p, size: s, lay} = this;
    const [wx, wy] = [p[0] ?? 0, p[1] ?? 0];
    const [ux, uy] = [((p[27] ?? 0) + (p[39] ?? 0)) / 2 - wx, ((p[28] ?? 0) + (p[40] ?? 0)) / 2 - wy];
    const long = hypot(ux, uy) || 1;
    const side = -clamp(this.back * 1.6, -1, 1);
    const wide = max(0.18, 0.4 * abs(this.back)) * s;
    for (const i of FOLDS) {
      const [x, y, z] = [(p[3 * i] ?? 0) - wx, (p[3 * i + 1] ?? 0) - wy, p[3 * i + 2] ?? 0];
      const along = (x * ux + y * uy) / (long * long);
      const off = abs(x * uy - y * ux) / long;
      const over = soft(0.05, 0.25, along) * (1 - soft(1, 1.25, along)) * (1 - soft(wide, wide * 1.35, off));
      const least = (i < 5 ? 0.22 : 0.26) * s * abs(side);
      const lack = side >= 0 ? max(0, least - z) : min(0, -least - z);
      lay[i] = (lay[i] ?? 0) + (lack * over / s - (lay[i] ?? 0)) * share;
      p[3 * i + 2] = z + lay[i] * s;
    }
  }
}

// ---- The volume ----
// from, to, the part they belong to (0 palm, 1 thumb, 2–5 fingers). 21 and 22 are the wrist's two sides, 23 and 24
// the forearm's, where the hand runs into the wall.
const LIMBS = [
  [21, 5, 0], [21, 9, 0], [22, 13, 0], [22, 17, 0], [0, 9, 0], [0, 13, 0], [25, 26, 0], [21, 1, 0], [1, 2, 0],
  [2, 5, 0], [21, 23, 0], [22, 24, 0], [2, 3, 1], [3, 4, 1], [5, 6, 2], [6, 7, 2], [7, 8, 2], [9, 10, 3], [10, 11, 3],
  [11, 12, 3], [13, 14, 4], [14, 15, 4], [15, 16, 4], [17, 18, 5], [18, 19, 5], [19, 20, 5],
] as const;
const ROOT = [0, 2, 5, 9, 13, 17] as const;
const TIPS = [4, 8, 12, 16, 20] as const;
const FAR = 1e6;

export class Field {
  cols = 0;
  rows = 0;
  left = 0;
  top = 0;
  cell = 4.5;
  /** Distance to the hand's edge in px (below 0: inside), its height, which part it is, and which way it faces. */
  away = new Float32Array(0);
  high = new Float32Array(0);
  nx = new Float32Array(0);
  ny = new Float32Array(0);
  /** 0–1: how much is left of the hand here (it runs out along the forearm). */
  left01 = new Float32Array(0);
  part = new Uint8Array(0);
  /** 0–1: here a finger grows out of the palm, and there is no edge between them. */
  root = new Float32Array(0);

  private size = 0;

  build(rig: Rig, cell: number, offsetX: number, offsetY: number, margin: number) {
    const {p, size: s} = rig;
    const q = new Float64Array(81);
    q.set(p);
    const at = (i: number) => [q[3 * i] ?? 0, q[3 * i + 1] ?? 0, q[3 * i + 2] ?? 0] as const;
    const [wx, wy] = at(0);
    const [mx, my] = at(9);
    const long = hypot(mx - wx, my - wy) || 1;
    // Along the forearm and across it, towards the thumb. Turned away the wrist is as thin as it is deep.
    const [ax, ay] = [(wx - mx) / long, (wy - my) / long];
    const [ix, iy] = at(5);
    const [lx, ly] = at(17);
    const across = clamp(((ix - lx) * -ay + (iy - ly) * ax) / (0.7 * s), -1, 1);
    const wide = 0.13 * s * across;
    const put = (i: number, along: number, w: number, z: number) => {
      q[3 * i] = wx + ax * along * s - ay * w;
      q[3 * i + 1] = wy + ay * along * s + ax * w;
      q[3 * i + 2] = z;
    };
    put(21, 0.02, wide, 0);
    put(22, 0.02, -wide, 0);
    put(23, 0.85, wide * 0.95, -0.1 * s);
    put(24, 0.85, -wide * 0.95, -0.1 * s);

    // One broad cushion fills the hand between its bones, so it is a hand and not a fan of sticks.
    for (let axis = 0; axis < 3; axis++) {
      const mean = (a: number, b: number) => ((q[3 * a + axis] ?? 0) + (q[3 * b + axis] ?? 0)) / 2;
      const [low, top] = [q[axis] ?? 0, mean(9, 13)];
      q[75 + axis] = low + (top - low) * 0.4 + (axis === 2 ? -0.045 * s : 0);
      q[78 + axis] = low + (top - low) * 0.74 + (axis === 2 ? -0.09 * s : 0);
    }

    let [x0, y0, x1, y1] = [FAR, FAR, -FAR, -FAR];
    for (let i = 0; i < 25; i++) {
      const [x, y] = at(i);
      x0 = min(x0, x); y0 = min(y0, y); x1 = max(x1, x); y1 = max(y1, y);
    }
    const out = margin + 0.2 * s;
    this.cell = cell;
    this.left = floor((x0 - out - offsetX) / cell) * cell + offsetX;
    this.top = floor((y0 - out - offsetY) / cell) * cell + offsetY;
    this.cols = floor((x1 + out - this.left) / cell) + 1;
    this.rows = floor((y1 + out - this.top) / cell) + 1;
    const n = this.cols * this.rows;
    if (n > this.away.length) {
      this.away = new Float32Array(n);
      this.high = new Float32Array(n);
      this.nx = new Float32Array(n);
      this.ny = new Float32Array(n);
      this.left01 = new Float32Array(n);
      this.part = new Uint8Array(n);
      this.root = new Float32Array(n);
      for (let i = 0; i < 6; i++) this.layers[i] = {away: new Float32Array(n), high: new Float32Array(n),
        nx: new Float32Array(n), ny: new Float32Array(n)};
    }
    this.size = n;
    this.away.fill(FAR, 0, n);
    this.high.fill(-FAR, 0, n);
    this.part.fill(9, 0, n);
    this.root.fill(0, 0, n);
    for (const layer of this.layers) { layer.away.fill(FAR, 0, n); layer.high.fill(-FAR, 0, n); }

    const radius = (i: number) => s * (i < 21 ? RADIUS[i] ?? 0.1 : i < 23 ? 0.165 : i < 25 ? 0.17 : i < 26 ? 0.22
      : 0.25 * max(0.45, abs(across)));
    for (const [a, b, part] of LIMBS) {
      const [bx, by, bz] = at(b);
      const [cx, cy, cz] = at(a);
      const palm = part === 0;
      const ra = palm && a !== 0 && a < 21 ? radius(a) * 0.95 : radius(a);
      const rb = palm && b === 5 && a === 2 ? 0.07 * s : palm && b < 21 && b > 2 ? radius(b) * 1.03 : radius(b);
      this.limb(part, cx, cy, cz, palm && a === 2 ? 0.07 * s : ra, bx, by, bz, rb, margin,
        palm ? 0.15 * s : 0.03 * s);
    }
    this.join(s, at);
    const sharp = 1 / s;
    for (let n = 0; n < this.size; n++) {
      if (this.part[n] !== 0) { this.left01[n] = 1; continue; }
      const x = this.left + (n % this.cols + 0.5) * cell - wx;
      const y = this.top + (floor(n / this.cols) + 0.5) * cell - wy;
      this.left01[n] = 1 - soft(-0.05, 0.86, (x * ax + y * ay) * sharp);
    }
  }

  private readonly layers: {away: Float32Array; high: Float32Array; nx: Float32Array; ny: Float32Array}[] = [];

  private limb(part: number, ax: number, ay: number, az: number, ra: number, bx: number, by: number, bz: number,
    rb: number, margin: number, blend: number) {
    const layer = this.layers[part];
    if (!layer) return;
    const {cols, rows, cell, left, top} = this;
    const reach = max(ra, rb) + margin;
    const i0 = max(0, floor((min(ax, bx) - reach - left) / cell));
    const i1 = min(cols - 1, floor((max(ax, bx) + reach - left) / cell));
    const j0 = max(0, floor((min(ay, by) - reach - top) / cell));
    const j1 = min(rows - 1, floor((max(ay, by) + reach - top) / cell));
    const [dx, dy] = [bx - ax, by - ay];
    const square = dx * dx + dy * dy || 1e-6;
    // Seen end-on the capsule is a ball at its nearer end.
    for (let j = j0; j <= j1; j++) {
      const y = top + (j + 0.5) * cell;
      for (let i = i0; i <= i1; i++) {
        const x = left + (i + 0.5) * cell;
        const along = ((x - ax) * dx + (y - ay) * dy) / square;
        const k = along < 0 ? 0 : along > 1 ? 1 : along;
        const ox = x - ax - k * dx;
        const oy = y - ay - k * dy;
        const far = sqrt(ox * ox + oy * oy);
        const r = ra + (rb - ra) * k;
        const away = far - r;
        if (away > margin) continue;
        const n = j * cols + i;
        const inside = far < r ? sqrt(r * r - far * far) : 0;
        const high = az + (bz - az) * k + (away <= 0 ? inside : -2 * away);
        const [nx, ny] = [ox / r, oy / r];
        const before = layer.high[n] ?? -FAR;
        if (before <= -FAR / 2) {
          layer.away[n] = away; layer.high[n] = high; layer.nx[n] = nx; layer.ny[n] = ny;
          continue;
        }
        // Two limbs of the same part run into each other instead of meeting in a crease.
        const w = clamp(0.5 + 0.5 * (high - before) / blend);
        layer.high[n] = before + (high - before) * w + blend * w * (1 - w);
        layer.nx[n] = (layer.nx[n] ?? 0) * (1 - w) + nx * w;
        layer.ny[n] = (layer.ny[n] ?? 0) * (1 - w) + ny * w;
        const old = layer.away[n] ?? FAR;
        const e = clamp(0.5 + 0.5 * (away - old) / blend);
        layer.away[n] = away + (old - away) * e - blend * e * (1 - e) * 0.5;
      }
    }
  }

  // The parts over each other: the highest is seen. At its root a finger grows out of the palm; elsewhere it lies
  // on it.
  private join(s: number, at: (i: number) => readonly [number, number, number]) {
    const {cols, size, cell, left, top} = this;
    this.layers.forEach((layer, part) => {
      const [rx, ry] = at(ROOT[part] ?? 0);
      const grown = 0.2 * s;
      for (let n = 0; n < size; n++) {
        const high = layer.high[n] ?? -FAR;
        if (high <= -FAR / 2) continue;
        const away = layer.away[n] ?? FAR;
        const before = this.high[n] ?? -FAR;
        const old = this.away[n] ?? FAR;
        if (before <= -FAR / 2) {
          this.away[n] = away; this.high[n] = high; this.nx[n] = layer.nx[n] ?? 0; this.ny[n] = layer.ny[n] ?? 0;
          this.part[n] = part;
          continue;
        }
        let blend = 0.015 * s;
        let root = 0;
        if (part > 0) {
          const x = left + (n % cols + 0.5) * cell - rx;
          const y = top + (floor(n / cols) + 0.5) * cell - ry;
          root = 1 - soft(0.7, 1.5, sqrt(x * x + y * y) / grown);
          blend = max(blend, 0.13 * s * root);
        }
        const inNew = away <= 0;
        const inOld = old <= 0;
        // Inside one and outside the other there is nothing to weigh; both inside, the higher wins softly.
        const even = clamp(0.5 + 0.5 * (high - before) / blend);
        const w = inNew === inOld ? even : (inNew ? 1 : 0) * (1 - root) + even * root;
        this.high[n] = before + (high - before) * w + blend * w * (1 - w);
        this.nx[n] = (this.nx[n] ?? 0) * (1 - w) + (layer.nx[n] ?? 0) * w;
        this.ny[n] = (this.ny[n] ?? 0) * (1 - w) + (layer.ny[n] ?? 0) * w;
        const e = clamp(0.5 + 0.5 * (away - old) / blend);
        this.away[n] = away + (old - away) * e - blend * e * (1 - e) * 0.5;
        if (w > 0.5) this.part[n] = part;
        this.root[n] = max(this.root[n] ?? 0, root);
      }
    });
  }
}

// ---- The material ----
// The wall's own stuff, chalk and not skin. Warm by day, quiet at night: shade, body, light.
const DAY: [Rgb, Rgb, Rgb] = [[142, 109, 87], [235, 221, 204], [255, 253, 248]];
const NIGHT: [Rgb, Rgb, Rgb] = [[44, 32, 25], [124, 105, 88], [196, 178, 156]];
const SHADOW = {day: [58, 44, 36], night: [0, 0, 0]} as const;
const STEPS = 40;
const LIGHT = [-0.42, -0.62, 0.66] as const;

const mix = (a: Rgb, b: Rgb, k: number): Rgb =>
  [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
const css = (c: Rgb) => `rgb(${c.map(part => String(round(part))).join()})`;
// The same number (0–1) for the same square, scattered.
const chance = (x: number, y: number) => {
  const n = sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - floor(n);
};

function ramp(night: number) {
  const shade = mix(DAY[0], NIGHT[0], night);
  const body = mix(DAY[1], NIGHT[1], night);
  const light = mix(DAY[2], NIGHT[2], night);
  return Array.from({length: STEPS + 1}, (_, i) => {
    const k = i / STEPS;
    return k < 0.55 ? mix(shade, body, k / 0.55) : mix(body, light, (k - 0.55) / 0.45);
  });
}
const ramps = new Map<number, Rgb[]>();
/** For trying materials. */
export function material(day: [Rgb, Rgb, Rgb]) { [DAY[0], DAY[1], DAY[2]] = day; ramps.clear(); }

interface Mark {part: number; x: number; y: number; dx: number; dy: number; half: number; wide: number; deep: number;
  bow: number; nail?: boolean}

function nails({p, size: s}: Rig, back: number): Mark[] {
  return TIPS.map((tip, i) => {
    const at = (point: number, axis: number) => p[3 * point + axis] ?? 0;
    const [dx, dy] = [at(tip, 0) - at(tip - 1, 0), at(tip, 1) - at(tip - 1, 1)];
    const far = hypot(dx, dy) || 1;
    const r = RADIUS[tip] * s;
    const seen = back * soft(0.45, 0.8, far / (LENGTH[tip] * s));
    return {part: i + 1, x: at(tip, 0) + dx / far * 0.012 * s, y: at(tip, 1) + dy / far * 0.012 * s, dx: dx / far,
      dy: dy / far, half: r, wide: r * 0.85, deep: seen * (i === 0 ? 0.45 : 0.75), bow: 0, nail: true};
  }).filter(nail => nail.deep > 0.04);
}

// The palm's three lines and the fingers' folds. On the back only the folds over the middle joints, faint.
function creases({p, size: s}: Rig, back: number, palm: number, wide: number) {
  const lines: Mark[] = [];
  const x = (i: number) => p[3 * i] ?? 0;
  const y = (i: number) => p[3 * i + 1] ?? 0;
  const fold = (part: number, i: number, from: number, to: number, deep: number) => {
    const [dx, dy] = [x(to) - x(from), y(to) - y(from)];
    const far = hypot(dx, dy);
    if (deep < 0.03 || far < 0.08 * s) return;
    lines.push({part, x: x(i), y: y(i), dx: -dy / far, dy: dx / far, half: (RADIUS[i] ?? 0.1) * 0.85 * s, wide, deep,
      bow: 0});
  };
  for (let finger = 0; finger < 4; finger++) {
    const i = 5 + 4 * finger;
    fold(2 + finger, i + 1, i, i + 1, 0.2 * back + 0.34 * palm);
    fold(2 + finger, i + 2, i + 1, i + 2, 0.12 * back + 0.3 * palm);
  }
  fold(1, 3, 2, 3, 0.16 * back + 0.3 * palm);
  if (palm > 0.05) {
    // Across the palm, in its own directions: u from the wrist to the middle knuckle, v towards the index finger.
    const [ux, uy] = [x(9) - x(0), y(9) - y(0)];
    const [vx, vy] = [x(5) - x(17), y(5) - y(17)];
    const across = (u0: number, v0: number, u1: number, v1: number, bow: number) => {
      const from = {x: x(0) + ux * u0 + vx * v0, y: y(0) + uy * u0 + vy * v0};
      const to = {x: x(0) + ux * u1 + vx * v1, y: y(0) + uy * u1 + vy * v1};
      const far = hypot(to.x - from.x, to.y - from.y) || 1;
      lines.push({part: 0, x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, dx: (to.x - from.x) / far,
        dy: (to.y - from.y) / far, half: far / 2, wide, deep: 0.24 * palm, bow});
    };
    const way = vx * -uy + vy * ux > 0 ? 1 : -1;
    across(0.72, -0.55, 0.86, 0.12, 0.5 * way);
    across(0.45, -0.42, 0.72, 0.5, 0.35 * way);
    across(0.12, 0.05, 0.7, 0.5, 0.9 * way);
  }
  return lines;
}

const LAY = {square: 0.93, wall: 0.86, shadow: [0.17, 0.3], corner: 0.24, words: 0.66} as const;
export const CORNER = LAY.corner;

/** What is to be laid: the hand's small squares and the wall's whole ones, each as a table of colour and size. */
export class Sheet {
  cell = 4.5;
  grid = 9;
  /** The hand's own squares: r, g, b, and the side as a share of the cell (0–255). Nothing where the side is 0. */
  fine = {cols: 0, rows: 0, left: 0, top: 0, data: new Uint8Array(0)};
  /** The wall's squares: the side of the shadow's (r) and of the gathering ones' (g). */
  wall = {cols: 0, rows: 0, left: 0, top: 0, data: new Uint8Array(0)};
  shadow: Rgb = [0, 0, 0];
  /** 0–1 */
  dark = 0;
  tone: Rgb = [0, 0, 0];
  private readonly asked = new Map<number, number>();

  fill(field: Field, rig: Rig, look: HandLook) {
    const night = round(clamp(look.night ?? 0) * 8) / 8;
    const {clear} = look;
    // Words shine through: the hand thins over them, softly, and never so much that it falls apart. Asked once for
    // each of the wall's squares.
    const asked = this.asked;
    asked.clear();
    const free = clear ? (x: number, y: number) => {
      const at = floor(x / look.grid) * 8192 + floor(y / look.grid);
      let room = asked.get(at);
      if (room === undefined) asked.set(at, room = 1 - clamp(clear(x, y)));
      return room;
    } : null;
    this.grid = look.grid;
    this.cell = field.cell;
    this.tone = mix(look.tone, [40, 30, 22], 0.42 * night);
    this.shadow = mix(SHADOW.day, SHADOW.night, night);
    this.dark = LAY.shadow[0] + (LAY.shadow[1] - LAY.shadow[0]) * look.shut;
    this.layWall(field, rig, look, free);
    this.layHand(field, rig, look, night, free);
  }

  // The hand's shadow, nearer as it takes hold: it stands before the wall. And the squares that gather from the wall
  // where thumb and index finger are about to meet; when they hold, the squares stand still in the thing that is held.
  private layWall(field: Field, rig: Rig, look: HandLook, free: ((x: number, y: number) => number) | null) {
    const {grid, awake, shut, t, offsetX = 0, offsetY = 0} = look;
    const {cols, rows, cell, left, top, away, left01} = field;
    const {p, size: s} = rig;
    const at = (i: number, axis: number) => p[3 * i + axis] ?? 0;
    const meet = {x: (at(4, 0) + at(8, 0)) / 2, y: (at(4, 1) + at(8, 1)) / 2};
    const drop = s * (0.15 - 0.09 * shut) * awake;
    const holds = soft(0.82, 1, shut);
    const reach = s * (0.85 + 0.3 * holds);
    const gathers = shut > 0.02;
    const low = (edge: number, from: number, offset: number) =>
      floor(((gathers ? min(edge, from - reach) : edge) - offset) / grid);
    const wall = this.wall;
    const [i0, j0] = [low(left, meet.x, offsetX), low(top, meet.y, offsetY)];
    const right = max(left + cols * cell + drop, gathers ? meet.x + reach : 0);
    const bottom = max(top + rows * cell + drop, gathers ? meet.y + reach : 0);
    wall.left = i0 * grid + offsetX;
    wall.top = j0 * grid + offsetY;
    wall.cols = floor((right - wall.left) / grid) + 1;
    wall.rows = floor((bottom - wall.top) / grid) + 1;
    const n = wall.cols * wall.rows * 4;
    if (wall.data.length < n) wall.data = new Uint8Array(n);
    else wall.data.fill(0, 0, n);
    const soak = s * 0.16;
    for (let j = 0; j < wall.rows; j++) {
      const y = wall.top + (j + 0.5) * grid;
      for (let i = 0; i < wall.cols; i++) {
        const x = wall.left + (i + 0.5) * grid;
        const index = (j * wall.cols + i) * 4;
        const a = floor((x - drop * 0.55 - left) / cell);
        const b = floor((y - drop - top) / cell);
        const thrown = a >= 0 && b >= 0 && a < cols && b < rows ? b * cols + a : -1;
        const off = thrown < 0 ? FAR : away[thrown] ?? FAR;
        const [c, d] = [floor((x - left) / cell), floor((y - top) / cell)];
        // Never between the hand's own squares: a large one behind four small ones shows as a cross.
        const over = c >= 0 && d >= 0 && c < cols && d < rows ? away[d * cols + c] ?? FAR : FAR;
        const under = soft(-cell, cell * 0.8, over);
        if (off < soak && under > 0) {
          const size = 0.8 * sqrt((1 - soft(-soak * 0.5, soak, off)) * under) * awake * (left01[thrown] ?? 1);
          wall.data[index] = 255 * size * (free ? free(x, y) : 1);
        }
        if (!gathers || under <= 0) continue;
        const far = hypot(x - meet.x, y - meet.y) / reach;
        if (far >= 1) continue;
        const own = chance(i + i0, j + j0);
        const inwards = 0.5 + 0.5 * sin(t / 260 + own * 3 + far * 9);
        const calm = holds + (1 - holds) * (0.35 + 0.65 * inwards);
        const size = 1.15 * shut ** 1.3 * (1 - far) ** 1.3 * (0.5 + 0.5 * own) * calm;
        wall.data[index + 1] = 255 * min(LAY.wall, size) * (free ? free(x, y) : 1) * awake * under;
      }
    }
  }

  private layHand(field: Field, rig: Rig, look: HandLook, night: number,
    free: ((x: number, y: number) => number) | null) {
    const {cols, rows, cell, left, top, away, high, nx, ny, part, left01, root} = field;
    const {awake, shut, offsetX = 0, offsetY = 0} = look;
    const {tone} = this;
    const {p, size: s, back} = rig;
    let colors = ramps.get(night);
    if (!colors) ramps.set(night, colors = ramp(night));
    const fine = this.fine;
    fine.cols = cols;
    fine.rows = rows;
    fine.left = left;
    fine.top = top;
    const count = cols * rows * 4;
    if (fine.data.length < count) fine.data = new Uint8Array(count);
    else fine.data.fill(0, 0, count);
    const at = (i: number, axis: number) => p[3 * i + axis] ?? 0;
    const meet = {x: (at(4, 0) + at(8, 0)) / 2, y: (at(4, 1) + at(8, 1)) / 2};
    const sun = max(1, round(s * 0.045 / cell));
    const seesBack = soft(0.25, 0.75, back);
    const marks = [...nails(rig, seesBack), ...creases(rig, seesBack, soft(0.25, 0.75, -back), max(cell * 0.75,
      0.018 * s))];
    const byPart = [0, 1, 2, 3, 4, 5].map(own => marks.filter(mark => mark.part === own));
    const [i0, j0] = [round((left - offsetX) / cell), round((top - offsetY) / cell)];
    for (let j = 0; j < rows; j++) {
      const y = top + (j + 0.5) * cell;
      for (let i = 0; i < cols; i++) {
        const n = j * cols + i;
        const cover = clamp(0.5 - (away[n] ?? FAR) / cell);
        if (cover <= 0.02) continue;
        const x = left + (i + 0.5) * cell;
        const h = high[n] ?? 0;
        const own = part[n] ?? 0;
        const edge = 1 - (root[n] ?? 0);
        // What stands higher towards the light throws its shadow here: so one sees the thumb cross the palm.
        let shade = 0;
        let seam = 0;
        if (edge > 0) {
          for (let k = 1; k <= 3; k++) {
            const [a, b] = [i - round(k * sun * 0.7), j - k * sun];
            if (a < 0 || b < 0) break;
            const m = b * cols + a;
            if (part[m] === own || (away[m] ?? FAR) > 0) continue;
            const over = (high[m] ?? 0) - h - k * sun * cell * 0.75;
            if (over > 0) shade = max(shade, clamp(over / (0.07 * s)) * (1.1 - 0.22 * k) * edge);
          }
          // A finger's edge against another part: a thin dark seam.
          for (let k = 0; k < 4; k++) {
            const m = k === 0 ? n - 1 : k === 1 ? n + 1 : k === 2 ? n - cols : n + cols;
            if (part[m] === own || (away[m] ?? FAR) > 0) continue;
            seam = max(seam, clamp(((high[m] ?? 0) - h) / (0.05 * s)) * edge);
          }
        }
        const [a, b] = [nx[n] ?? 0, ny[n] ?? 0];
        const c = sqrt(max(0.02, 1 - a * a - b * b));
        const lit = max(0, a * LIGHT[0] + b * LIGHT[1] + c * LIGHT[2]);
        let light = 0.12 + 0.72 * lit + 0.1 * clamp(h / (0.4 * s), -1, 1) - 0.12 * (1 - c) ** 2;
        light *= 1 - 0.62 * max(shade, seam * 0.9);
        for (const mark of byPart[own] ?? []) {
          const u = (x - mark.x) * mark.dx + (y - mark.y) * mark.dy;
          if (abs(u) > mark.half) continue;
          const v = -(x - mark.x) * mark.dy + (y - mark.y) * mark.dx + mark.bow * u * u / s;
          if (mark.nail) {
            light += (0.94 - light) * mark.deep * (1 - soft(0.55, 0.95, abs(v) / mark.wide)) *
              (1 - soft(0.6, 1, abs(u) / mark.half));
          } else light *= 1 - mark.deep * clamp(1.15 - abs(v) / mark.wide);
        }
        const base = colors[round(clamp(light) * STEPS)] ?? DAY[1];
        // The two finger tips take the held thing's colour.
        const warm = (own === 1 || own === 2 ? 1 : 0.35) * shut *
          clamp(1 - hypot(x - meet.x, y - meet.y) / (0.42 * s)) * 0.85;
        const index = n * 4;
        for (let k = 0; k < 3; k++) {
          const held = (tone[k] ?? 0) + (255 - (tone[k] ?? 0)) * 0.35 * lit;
          fine.data[index + k] = (base[k] ?? 0) + (held - (base[k] ?? 0)) * warm;
        }
        // It rises from the wall square by square, and runs out into it along the forearm.
        const rest = left01[n] ?? 1;
        const own01 = chance(i + i0, j + j0);
        const here = clamp(awake * 1.6 - 0.6 * own01) * clamp(rest * 1.35 - 0.35 * own01 * (1 - rest));
        const room = free ? LAY.words + (1 - LAY.words) * free(x, y) : 1;
        fine.data[index + 3] = 255 * LAY.square * sqrt(cover) * (1 - 0.3 * seam) * here * room;
      }
    }
  }
}

/** Lays the squares with a pen: for the film and the small drawings. The caller clears; 1 unit is 1 px on the wall. */
export function layWithPen(pen: CanvasRenderingContext2D, {cell, grid, fine, wall, shadow, dark, tone}: Sheet) {
  const lay = (x: number, y: number, size: number) => {
    pen.roundRect(x - size / 2, y - size / 2, size, size, size * LAY.corner);
  };
  for (const [channel, color, alpha] of [[0, shadow, dark], [1, tone, 0.9]] as const) {
    pen.fillStyle = css(color);
    pen.globalAlpha = alpha;
    pen.beginPath();
    for (let n = 0; n < wall.cols * wall.rows; n++) {
      const size = (wall.data[4 * n + channel] ?? 0) / 255 * grid;
      if (size < 0.7) continue;
      lay(wall.left + (n % wall.cols + 0.5) * grid, wall.top + (floor(n / wall.cols) + 0.5) * grid, size);
    }
    pen.fill();
  }
  pen.globalAlpha = 1;
  let ink = -1;
  for (let n = 0; n < fine.cols * fine.rows; n++) {
    const [r = 0, g = 0, b = 0, side = 0] = fine.data.subarray(4 * n, 4 * n + 4);
    const size = side / 255 * cell;
    if (size < 0.5) continue;
    const color = r << 16 | g << 8 | b;
    if (color !== ink) { pen.fillStyle = css([r, g, b]); ink = color; }
    pen.beginPath();
    lay(fine.left + (n % fine.cols + 0.5) * cell, fine.top + (floor(n / fine.cols) + 0.5) * cell, size);
    pen.fill();
  }
}

/** A hand on a canvas, for a caller that places the points itself (the film, the small drawings). */
export function make() {
  const rig = new Rig();
  const field = new Field();
  const sheet = new Sheet();
  return {
    rig, field, sheet,
    draw(pen: CanvasRenderingContext2D, points: readonly Point[], look: HandLook, side: Side | null = null) {
      if (look.awake <= 0.003) return;
      rig.take(points, look.t, side);
      field.build(rig, look.grid / 2, look.offsetX ?? 0, look.offsetY ?? 0, look.grid * 2);
      sheet.fill(field, rig, look);
      layWithPen(pen, sheet);
    },
    forget() { rig.forget(); },
  };
}

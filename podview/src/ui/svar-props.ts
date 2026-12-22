// What Chad sits on: one small thing per topic, painted in dots (dots.tsx). Every prop stands on the bottom edge of
// its picture and says where its seat is, so Chad is always sitting on it and never floating beside it. A prop says
// what the answer is about, never what it says: no figure is ever read from it.
import type {Topic} from '../lib/answers/board';
import type {Paint, Pen} from './dots';

export const PROP_DOTS = {w: 46, h: 30} as const;

export interface Prop {
  paint: Paint;
  /** The seat (Chad's foot) in dots from the top left. */
  seat: {x: number; y: number};
  /** Chad stands behind the prop (in the pot), not on top of it. */
  behind?: boolean;
}

const {PI, cos, sin} = Math;

function box(pen: Pen, color: string, x: number, y: number, w: number, h: number, r = 0) {
  pen.fillStyle = color;
  pen.beginPath();
  pen.roundRect(x, y, w, h, r);
  pen.fill();
}
function disc(pen: Pen, color: string | CanvasGradient, x: number, y: number, r: number) {
  pen.fillStyle = color;
  pen.beginPath();
  pen.arc(x, y, r, 0, 2 * PI);
  pen.fill();
}
function shape(pen: Pen, color: string | CanvasGradient, points: readonly (readonly [number, number])[]) {
  pen.fillStyle = color;
  pen.beginPath();
  for (const [x, y] of points) pen.lineTo(x, y);
  pen.closePath();
  pen.fill();
}
function line(pen: Pen, color: string, width: number, points: readonly (readonly [number, number])[]) {
  pen.strokeStyle = color;
  pen.lineWidth = width;
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  pen.beginPath();
  for (const [x, y] of points) pen.lineTo(x, y);
  pen.stroke();
}

// A pot seen from the side. What is in it rises with the value: more people, more in the pot.
export const pot: Paint = (pen, w, h, value) => {
  const left = 5;
  const right = w - 5;
  const top = 1;
  const wall = 1.6;
  const inside = h - top - wall - 1;
  box(pen, '#17171a', 0, top + 3, 6, 2.4, 1);
  box(pen, '#17171a', w - 6, top + 3, 6, 2.4, 1);
  box(pen, '#17171a', left, top, right - left, h - top - .4, 4);
  pen.save();
  pen.beginPath();
  pen.roundRect(left + wall, top, right - left - 2 * wall, inside + 1, 3);
  pen.clip();
  box(pen, '#e4cdb3', left, top, right - left, inside + 1);
  const depth = inside * Math.min(.94, Math.max(.14, value));
  const surface = top + 1 + inside - depth;
  box(pen, '#c9863f', left, surface, right - left, depth + 2);
  box(pen, '#e2b04a', left, surface, right - left, Math.min(3, depth * .3));
  // What simmers in it. The pieces keep their places; the soup covers them.
  for (let i = 0; i < 26; i++) {
    const x = left + 2 + ((i * 7.3) % (right - left - 5));
    const y = h - 3 - ((i * 4.7) % (inside - 2));
    if (y < surface + 3) continue;
    box(pen, i % 3 ? '#8a4a1a' : '#f2e4d3', x, y, 2 + (i % 2), 1.6, .6);
  }
  pen.restore();
};

const globe: Paint = (pen, w, h) => {
  const r = 14.5;
  const x = w / 2;
  const y = h - r;
  const sea = pen.createLinearGradient(x - r, 0, x + r, 0);
  sea.addColorStop(0, '#6a92ff');
  sea.addColorStop(.52, '#3f62d8');
  sea.addColorStop(.66, '#24386f');
  sea.addColorStop(1, '#141c33');
  disc(pen, sea, x, y, r);
  pen.save();
  pen.beginPath();
  pen.arc(x, y, r, 0, 2 * PI);
  pen.clip();
  const land = pen.createLinearGradient(x - r, 0, x + r, 0);
  land.addColorStop(0, '#86d39b');
  land.addColorStop(.54, '#5aa672');
  land.addColorStop(.7, '#27503a');
  land.addColorStop(1, '#16241d');
  shape(pen, land, [[x - 9, y - 12], [x - 1, y - 14], [x + 4, y - 11], [x + 1, y - 7], [x - 3, y - 6], [x - 5, y - 2],
    [x - 9, y - 4], [x - 12, y - 7]]);
  shape(pen, land, [[x - 4, y], [x + 2, y - 1], [x + 5, y + 4], [x + 2, y + 9], [x - 1, y + 13], [x - 3, y + 7],
    [x - 6, y + 3]]);
  shape(pen, land, [[x + 7, y - 9], [x + 13, y - 6], [x + 14, y], [x + 9, y + 1], [x + 6, y - 4]]);
  pen.restore();
};

const cloud: Paint = (pen, w, h) => {
  disc(pen, '#f2c14e', w - 11, 9, 7.5);
  const puff = (x: number, y: number, r: number) => { disc(pen, '#ffffff', x, y, r); };
  puff(12, h - 8, 7.6);
  puff(22, h - 12.5, 10.5);
  puff(33, h - 8.5, 8);
  box(pen, '#ffffff', 11, h - 9, 24, 8.6, 4);
  box(pen, '#c9dae5', 9, h - 3.4, 28, 3, 1.5);
};

const hill: Paint = (pen, w, h) => {
  const fold = (color: string, x: number, y: number, r: number) => { disc(pen, color, x, y, r); };
  fold('#8fc3a4', 8, h + 16, 24);
  fold('#7ab792', w - 6, h + 20, 27);
  fold('#2f7a55', w / 2, h + 19, 35);
  const tree = (x: number, y: number, s: number) => {
    box(pen, '#5e3a1c', x - .7, y, 1.4, 3);
    shape(pen, '#17442f', [[x - 3.4 * s, y + .6], [x, y - 8 * s], [x + 3.4 * s, y + .6]]);
  };
  tree(6.5, h - 9, 1);
  tree(12, h - 6.5, .7);
  tree(w - 7, h - 8, 1.1);
};

const heart: Paint = (pen, w, h) => {
  const x = w / 2;
  const glow = pen.createLinearGradient(0, h - 27, 0, h);
  glow.addColorStop(0, '#e5718f');
  glow.addColorStop(1, '#a62b52');
  pen.fillStyle = glow;
  pen.beginPath();
  pen.moveTo(x, h - .5);
  pen.bezierCurveTo(x - 24, h - 14, x - 17, h - 30, x - 8, h - 27);
  pen.bezierCurveTo(x - 3.5, h - 26, x - 1, h - 23, x, h - 20.5);
  pen.bezierCurveTo(x + 1, h - 23, x + 3.5, h - 26, x + 8, h - 27);
  pen.bezierCurveTo(x + 17, h - 30, x + 24, h - 14, x, h - .5);
  pen.fill();
  line(pen, '#ffffff', 1.3, [[x - 15, h - 14], [x - 6, h - 14], [x - 3, h - 19], [x + 1, h - 8], [x + 4, h - 14],
    [x + 15, h - 14]]);
};

const sofa: Paint = (pen, w, h) => {
  const glow = pen.createRadialGradient(w - 7, 9, 1, w - 7, 9, 13);
  glow.addColorStop(0, 'rgba(240,176,60,.9)');
  glow.addColorStop(1, 'rgba(240,176,60,0)');
  disc(pen, glow, w - 7, 9, 13);
  box(pen, '#7a5a10', w - 7.7, 9, 1.4, h - 10);
  box(pen, '#7a5a10', w - 11, h - 2, 8, 1.8, .6);
  shape(pen, '#c08410', [[w - 11.5, 11], [w - 9.5, 3], [w - 4.5, 3], [w - 2.5, 11]]);
  box(pen, '#2f6b55', 3, h - 17, 31, 13, 4);
  box(pen, '#3f8468', 5, h - 10, 27, 7, 2);
  box(pen, '#24543f', 0, h - 13, 6, 11, 2.6);
  box(pen, '#24543f', 31, h - 13, 6, 11, 2.6);
  box(pen, '#e2b04a', 7, h - 14, 6, 5.6, 1.4);
  box(pen, '#17171a', 3, h - 2, 2, 2);
  box(pen, '#17171a', 32, h - 2, 2, 2);
};

const speaker: Paint = (pen, w, h) => {
  const x = w / 2;
  box(pen, '#6b4a2e', x - 19, h - 21, 38, 21, 3.4);
  box(pen, '#8a5f3c', x - 17.6, h - 19.6, 35.2, 18.2, 2.4);
  for (const side of [-9, 9]) {
    disc(pen, '#17171a', x + side, h - 10.6, 7.4);
    disc(pen, '#3f3e3b', x + side, h - 10.6, 5);
    disc(pen, '#fa8751', x + side, h - 10.6, 2);
  }
};

const ball: Paint = (pen, w, h) => {
  const r = 14;
  const x = w / 2;
  const y = h - r;
  disc(pen, '#ffffff', x, y, r);
  pen.save();
  pen.beginPath();
  pen.arc(x, y, r, 0, 2 * PI);
  pen.clip();
  const penta = (cx: number, cy: number, s: number, turn: number) => {
    shape(pen, '#17171a', Array.from({length: 5}, (_, i) =>
      [cx + s * cos(turn + (i * 2 * PI) / 5), cy + s * sin(turn + (i * 2 * PI) / 5)] as const));
  };
  for (let i = 0; i < 5; i++) {
    const a = -PI / 2 + (i * 2 * PI) / 5;
    line(pen, '#bdbbb5', .8, [[x + 5 * cos(a), y + 5 * sin(a)], [x + 11 * cos(a), y + 11 * sin(a)]]);
    penta(x + 13.4 * cos(a), y + 13.4 * sin(a), 4.6, a + PI);
  }
  penta(x, y, 5, -PI / 2);
  pen.restore();
};

const books: Paint = (pen, w, h) => {
  const x = w / 2;
  const book = (color: string, page: string, left: number, top: number, width: number, height: number) => {
    box(pen, color, left, top, width, height, 1.2);
    box(pen, page, left + 2.6, top + 1.4, width - 2.6, height - 2.8, .4);
  };
  book('#26364a', '#f7f6f3', x - 20, h - 7, 40, 7);
  book('#a8622c', '#fcebdd', x - 16, h - 13.4, 34, 6.6);
  book('#2f6b55', '#f7f6f3', x - 18, h - 20, 33, 6.8);
};

/** A clock face. With a time it shows that time, else ten past ten, the way clocks are drawn. */
export const clock = (time: {hour: number; minute: number} | null): Paint => (pen, w, h) => {
  const r = 14.5;
  const x = w / 2;
  const y = h - r;
  disc(pen, '#26364a', x, y, r);
  disc(pen, '#f7f6f3', x, y, r - 2);
  for (let i = 0; i < 12; i++) {
    const a = (i * PI) / 6;
    disc(pen, '#8c8a85', x + (r - 4.2) * cos(a), y + (r - 4.2) * sin(a), i % 3 ? .55 : 1);
  }
  const {hour, minute} = time ?? {hour: 10, minute: 10};
  const hand = (turn: number, length: number, width: number, color: string) => {
    const a = turn * 2 * PI - PI / 2;
    line(pen, color, width, [[x, y], [x + length * cos(a), y + length * sin(a)]]);
  };
  hand(((hour % 12) + minute / 60) / 12, 6.2, 2, '#17171a');
  hand(minute / 60, 9.4, 1.4, '#e06a3a');
  disc(pen, '#17171a', x, y, 1.5);
};

const mid = PROP_DOTS.w / 2;

export const PROPS: Record<Topic, Prop> = {
  mad: {paint: pot, seat: {x: mid, y: 8}, behind: true},
  rum: {paint: globe, seat: {x: mid, y: 4}},
  vejr: {paint: cloud, seat: {x: mid - 1, y: 10.5}},
  natur: {paint: hill, seat: {x: mid, y: 16}},
  krop: {paint: heart, seat: {x: mid, y: 11}, behind: true},
  hjem: {paint: sofa, seat: {x: 19, y: 23}},
  musik: {paint: speaker, seat: {x: mid, y: 10.5}},
  sport: {paint: ball, seat: {x: mid, y: 4}},
  tid: {paint: clock(null), seat: {x: mid, y: 3}},
  viden: {paint: books, seat: {x: mid - 1, y: 11.5}},
};

// ---- Whole pictures ------------------------------------------------------------------------------------------------

/** Stars for a night picture: always the same ones, so nothing twinkles while someone reads. */
export const stars: Paint = (pen, w, h) => {
  // Spread by the golden ratio and its companion: even, never in lines.
  for (let i = 1; i < 60; i++) {
    const x = ((i * .754878) % 1) * w;
    const y = ((i * .56984) % 1) * h;
    pen.globalAlpha = .14 + .3 * ((i * 7) % 5) / 5;
    pen.fillStyle = '#f7f6f3';
    pen.fillRect(Math.round(x), Math.round(y), 1, 1);
  }
};

/** The light around the Sun (Chad sits in the middle of it) and the Earth's path. */
export const sunlight: Paint = (pen, w, h) => {
  const x = w * .36;
  const y = h / 2;
  pen.strokeStyle = 'rgba(200,205,225,.5)';
  pen.lineWidth = .8;
  pen.setLineDash([1, 1.6]);
  pen.beginPath();
  pen.ellipse(x, y, w * .5, h * .34, 0, 0, 2 * PI);
  pen.stroke();
  pen.setLineDash([]);
  const glow = pen.createRadialGradient(x, y, 6, x, y, 24);
  glow.addColorStop(0, 'rgba(255,196,120,1)');
  glow.addColorStop(.45, 'rgba(250,150,80,.72)');
  glow.addColorStop(1, 'rgba(224,106,58,0)');
  disc(pen, glow, x, y, 24);
};

/** The Earth with its lit side towards the Sun: `value` 0 is December (the north leans away), 1 is June. */
export const earth: Paint = (pen, w, h, value) => {
  const r = w / 2 - 3;
  const x = w / 2;
  const y = h / 2;
  const tilt = .41 * (1 - 2 * value);
  const sea = pen.createLinearGradient(x - r, 0, x + r, 0);
  sea.addColorStop(0, '#6a92ff');
  sea.addColorStop(.46, '#4a6fe6');
  sea.addColorStop(.56, '#22356a');
  sea.addColorStop(1, '#131a30');
  disc(pen, sea, x, y, r);
  pen.save();
  pen.beginPath();
  pen.arc(x, y, r, 0, 2 * PI);
  pen.clip();
  pen.translate(x, y);
  pen.rotate(tilt);
  const land = pen.createLinearGradient(-r, 0, r, 0);
  land.addColorStop(0, '#8ad9a0');
  land.addColorStop(.48, '#5aa672');
  land.addColorStop(.6, '#234a35');
  land.addColorStop(1, '#13231b');
  shape(pen, land, [[-r * .62, -r * .7], [r * .1, -r * .86], [r * .42, -r * .6], [r * .12, -r * .34], [-r * .2, -r * .2],
    [-r * .5, -r * .28]]);
  shape(pen, land, [[-r * .3, r * .02], [r * .2, -r * .02], [r * .3, r * .3], [r * .05, r * .72], [-r * .2, r * .4]]);
  pen.restore();
  pen.save();
  pen.translate(x, y);
  pen.rotate(tilt);
  // Denmark, and the axis it turns about.
  box(pen, '#ff7a5c', -.8 - r * .1, -r * .66, 2, 2, .4);
  line(pen, '#f7f6f3', 1, [[0, -r - 2.6], [0, -r]]);
  line(pen, '#f7f6f3', 1, [[0, r], [0, r + 2.6]]);
  pen.restore();
};

/** Upright bars: each keeps its own share of the height. As mountains when the answer is about the land. */
export const bar = (color: string, peak: boolean): Paint => (pen, w, h, value) => {
  const top = h - Math.max(1.2, h * value);
  if (!peak) {
    box(pen, color, 0, top, w, h - top + 2, 1.6);
    return;
  }
  shape(pen, color, [[0, h], [w * .28, top + (h - top) * .4], [w * .5, top], [w * .74, top + (h - top) * .36], [w, h]]);
  if (h - top < 8) return;
  const snow = top + Math.min(5, (h - top) * .24);
  shape(pen, '#ffffff', [[w * .5, top], [w * .5 - (snow - top) * .62, snow], [w * .46, snow - 1.4],
    [w * .54, snow + .8], [w * .5 + (snow - top) * .7, snow - .6]]);
};

/** A share: a field of dots where the part is solid and the rest is quiet. */
export const share = (color: string, rest: string): Paint => (pen, w, h, value) => {
  const cells = w * h;
  const full = Math.round(cells * value);
  for (let i = 0; i < cells; i++) {
    pen.fillStyle = i < full ? color : rest;
    pen.fillRect(Math.floor(i / h), i % h, 1, 1);
  }
};

/** A football pitch seen from the side line. */
export const pitch: Paint = (pen, w, h) => {
  for (let i = 0; i < 8; i++) box(pen, i % 2 ? '#7dbb93' : '#8dc7a1', (i * w) / 8, 0, w / 8 + .5, h);
  const white = '#ffffff';
  line(pen, white, .9, [[1, 1], [w - 1, 1], [w - 1, h - 1], [1, h - 1], [1, 1]]);
  line(pen, white, .9, [[w / 2, 1], [w / 2, h - 1]]);
  pen.beginPath();
  pen.ellipse(w / 2, h / 2, 12, h * .3, 0, 0, 2 * PI);
  pen.stroke();
  line(pen, white, .9, [[1, h * .26], [14, h * .26], [14, h * .74], [1, h * .74]]);
  line(pen, white, .9, [[w - 1, h * .26], [w - 14, h * .26], [w - 14, h * .74], [w - 1, h * .74]]);
};

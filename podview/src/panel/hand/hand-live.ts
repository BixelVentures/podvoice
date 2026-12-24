// The hands as they are now: gets the finder's answers as they come, gives the hand on every screen picture.
//
// One softening only (calm.ts), and it looks ahead: the whole hand's place, and every point's place in the hand, each
// with its own. Nothing after it follows, springs or eases, so the drawn hand is as close behind as it can be.
import type {Glass} from './hand-glass';
import {Field, Rig, Sheet, layWithPen} from './hand-drawing';
import type {HandLook, Point, Side} from './hand-drawing';
import {Calm} from './calm';

/** One hand from the finder: mirrored, in picture heights; z as MediaPipe gives it, in the same unit. */
export interface Found {points: readonly Point[]; side: Side}
/** Where on the wall the hand stands: the middle of the palm and the palm's length, px. */
export interface Stand {x: number; y: number; palm: number}

export const LIVE = {
  /** ms without the hand before it begins to sink into the wall (longer where the finder is slow: so many of its own
   *  steps); then how long it takes, and how long to come. */
  patience: 160, steps: 2.5, going: 420, coming: 240,
  /** A hand that another has taken over from (lost here, found there) goes at once, and this quickly. */
  passed: 150,
  /** Picture heights from the camera's edge: here the hand is already on its way out. */
  edge: 0.07,
  /** Fingers this near each other (in palms) begin to gather squares, and hold. */
  near: 0.75, holds: 0.2,
  /** Which hand it is: a running average of the finder's word (ms); it takes this much against to change it. */
  sure: 900, turn: 0.35,
  /** The same hand as before if it is within this many palms, and a little more for every ms since. */
  reach: 1.6, stride: 0.012,
} as const;

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const PALM: readonly number[] = [0, 5, 9, 17];
const middle = (points: readonly Point[]) => ({x: PALM.reduce((sum, i) => sum + (points[i]?.x ?? 0), 0) / 4,
  y: PALM.reduce((sum, i) => sum + (points[i]?.y ?? 0), 0) / 4});

class LiveHand {
  readonly rig = new Rig();
  readonly field = new Field();
  readonly sheet = new Sheet();
  side: Side;
  /** The middle of the palm, calm and now, in picture heights; null before it is seen. */
  center: {x: number; y: number} | null = null;
  size = 0.1;
  awake = 0;
  seen = 0;
  private readonly place = [new Calm(), new Calm()] as const;
  private readonly bends = Array.from({length: 42}, () => new Calm());
  private readonly deep = new Float64Array(21);
  private fade = 1;
  private vote = 0;
  /** Another hand came as this one was lost. */
  over = false;
  private last = {x: 0, y: 0};
  /** What a palm measured when the hand came: the calm works in palms, and a flickering measure would shake it. */
  private unit = 0.1;
  private shown = 0;
  /** ms from one answer to the next, lately. */
  private pace = 33;
  private readonly now: Point[] = Array.from({length: 21}, () => ({x: 0, y: 0, z: 0}));

  constructor(side: Side) { this.side = side; }

  /** How far this find is from where the hand was, in palms; Infinity when it cannot be the same hand. */
  from(points: readonly Point[], t: number) {
    if (!this.center) return Infinity;
    const {x, y} = middle(points);
    const far = Math.hypot(x - this.last.x, y - this.last.y) / this.size;
    return far < LIVE.reach + LIVE.stride * Math.min(500, t - this.seen) ? far : Infinity;
  }

  add({points, side}: Found, t: number, aspect: number, taken: number) {
    const at = (i: number) => points[i] ?? {x: 0, y: 0};
    const {x, y} = middle(points);
    const far = (a: number, b: number) => Math.hypot(at(a).x - at(b).x, at(a).y - at(b).y);
    const size = Math.max(far(0, 5) / 0.98, far(0, 9), far(0, 17) / 0.88, far(5, 17) / 0.72);
    const fresh = t - this.seen > 250;
    this.size += (size - this.size) * (fresh ? 1 : 1 - 2 ** (-(t - this.seen) / 160));
    if (fresh) {
      this.unit = size;
      for (const calm of [...this.place, ...this.bends]) calm.reset();
    }
    // The finder mixes left and right up for a picture or two; a hand does not.
    const word = side === 'right' ? 1 : -1;
    const gone = this.awake < 0.02 && t - this.seen > 600;
    this.vote += (word - this.vote) * (gone || !this.center ? 1 : 1 - 2 ** (-(t - this.seen) / LIVE.sure));
    if (Math.abs(this.vote) > LIVE.turn) this.side = this.vote > 0 ? 'right' : 'left';
    if (this.center) this.pace += (Math.min(500, t - this.seen) - this.pace) * 0.3;
    this.seen = t;
    this.over = false;
    this.last = {x, y};
    this.center ??= {x, y};
    const s = taken / 1000;
    this.place[0].add(x / this.unit, s);
    this.place[1].add(y / this.unit, s);
    points.forEach((point, i) => {
      this.bends[2 * i]?.add((point.x - x) / this.size, s);
      this.bends[2 * i + 1]?.add((point.y - y) / this.size, s);
      this.deep[i] = (point.z ?? 0) / this.size;
    });
    this.fade = clamp(Math.min(x, aspect - x, y, 1 - y) / LIVE.edge);
  }

  /** The points on the wall now, px from the middle of the palm times `palm`. */
  at(t: number) {
    const s = t / 1000;
    const x = this.place[0].at(s);
    const y = this.place[1].at(s);
    if (x === null || y === null) return null;
    this.center = {x: x * this.unit, y: y * this.unit};
    this.now.forEach((point, i) => {
      point.x = this.bends[2 * i]?.at(s) ?? 0;
      point.y = this.bends[2 * i + 1]?.at(s) ?? 0;
      point.z = this.deep[i] ?? 0;
    });
    const ms = clamp(t - this.shown, 0, 60);
    this.shown = t;
    const want = this.over || t - this.seen > Math.max(LIVE.patience, LIVE.steps * this.pace) ? 0 : this.fade;
    this.awake += clamp(want - this.awake, -ms / (this.over ? LIVE.passed : LIVE.going), ms / LIVE.coming);
    return this.now;
  }

  /** 0 apart, 1 thumb and index finger together. Before they meet it already grows. */
  get near() {
    const [a, b] = [this.now[4], this.now[8]];
    if (!a || !b) return 0;
    return clamp((LIVE.near - Math.hypot(a.x - b.x, a.y - b.y)) / (LIVE.near - LIVE.holds));
  }
}

export interface LiveLook extends Omit<HandLook, 'awake' | 't' | 'shut'> {
  /** 0–1: the page says it holds. Otherwise the fingers alone say how near they are. */
  held?: number;
  /** 0–1: how much of the hand the page wants to see (it is waking, or something else is on). */
  there?: number;
}

/** For `clear`: the words' places on the wall, px. The hand thins out over them, softly over `far` px. */
export function words(places: readonly {x: number; y: number; w: number; h: number}[], far = 22) {
  return (x: number, y: number) => {
    let most = 0;
    for (const {x: left, y: top, w, h} of places) {
      if (x < left - far || x > left + w + far || y < top - far || y > top + h + far) continue;
      const dx = x < left ? left - x : x > left + w ? x - left - w : 0;
      const dy = y < top ? top - y : y > top + h ? y - top - h : 0;
      most = Math.max(most, 1 - Math.sqrt(dx * dx + dy * dy) / far);
    }
    return most * most * (3 - 2 * most);
  };
}

export class Hands {
  readonly hands: LiveHand[] = [];

  /** `t`, ms: now, performance.now(). `taken`: when the camera took the picture, where the browser says; it is only
   *  for how the hand moves. Whether the hand is there goes by the answers: a camera is late, and not always on our
   *  clock. */
  add(found: readonly Found[], t: number, aspect: number, taken = t) {
    const free = new Set(this.hands);
    const places: Point[] = [];
    // The hands we know first; and one hand found twice is one hand.
    const near = (hand: Found) => Math.min(...this.hands.map(known => known.from(hand.points, t)), 99);
    for (const hand of [...found].sort((a, b) => near(a) - near(b))) {
      const place = middle(hand.points);
      const palm = Math.hypot((hand.points[0]?.x ?? 0) - place.x, (hand.points[0]?.y ?? 0) - place.y) * 1.3;
      if (places.some(other => Math.hypot(other.x - place.x, other.y - place.y) < palm)) continue;
      places.push(place);
      let live: LiveHand | null = null;
      let least = Infinity;
      for (const known of free) {
        const far = known.from(hand.points, t);
        if (far < least) [live, least] = [known, far];
      }
      if (live) free.delete(live);
      else {
        for (const known of free) known.over = !found.some(other => known.from(other.points, t) < Infinity);
        this.hands.push(live = new LiveHand(hand.side));
      }
      live.add(hand, t, aspect, taken);
    }
  }

  /** Every screen picture. On a Glass call its `begin` first; a pen's canvas is cleared by the caller. `stand` says
   *  where on the wall a hand belongs; `t` is performance.now(). */
  draw(on: CanvasRenderingContext2D | Glass, t: number, stand: (center: Point, side: Side) => Stand,
    look: LiveLook | ((side: Side) => LiveLook)) {
    let drew = false;
    for (let i = this.hands.length - 1; i >= 0; i--) {
      const hand = this.hands[i];
      const points = hand?.at(t);
      if (!hand) continue;
      if (hand.awake < 0.004 && t - hand.seen > 1000) this.hands.splice(i, 1);
      if (!points || !hand.center || hand.awake < 0.004) continue;
      const {side} = hand;
      const {x, y, palm} = stand(hand.center, side);
      const own = typeof look === 'function' ? look(side) : look;
      const placed = points.map(point => ({x: x + point.x * palm, y: y + point.y * palm, z: (point.z ?? 0) * palm}));
      hand.rig.take(placed, t, side);
      hand.field.build(hand.rig, own.grid / 2, own.offsetX ?? 0, own.offsetY ?? 0, own.grid * 2);
      const near = hand.near;
      hand.sheet.fill(hand.field, hand.rig, {...own, awake: hand.awake * (own.there ?? 1), t,
        shut: own.held === undefined ? near : Math.max(own.held, near * 0.6)});
      if ('lay' in on) on.lay(hand.sheet);
      else layWithPen(on, hand.sheet);
      drew = true;
    }
    return drew;
  }
}

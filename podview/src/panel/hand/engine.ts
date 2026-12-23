// What a hand does, as plain logic: in come the 21 points of every hand in the picture and a time, out comes what the
// page draws and the few moments that count. No DOM and no camera (the tests play drawn hands: poses.ts).
//
//  1. Nothing can be grabbed before the hand is awake: held up, open, and still for a moment.
//  2. Every distance is in palms (the wrist to the middle finger's root, about 10 cm), so near and far feel alike.
//  3. A grab is thumb and index finger together. It lets go later than it takes hold, and a single bad picture does
//     neither.
//  4. A hand that is lost while it holds something has let go of nothing: the page puts it back.
import type {Point} from './poses';

export interface SeenHand {
  points: readonly Point[];
  score: number;
  side?: 'right' | 'left';
}

export const RULES = {
  minScore: 0.5,
  minPalm: 0.028,        // the smallest hand worth following, in picture heights
  farPalm: 0.06,         // below this the page asks for a step closer when it loses the hand
  wakeMs: 450,           // open and still this long wakes it
  wakeBackMs: 900,       // the back of the hand (or a wrong guess of which hand it is) takes longer
  wakeFrames: 4,
  stillRadius: 0.3,      // so far may it move meanwhile
  growMax: 0.16,         // a hand that grows is on its way to the glass: a touch, not a gesture
  tiltMax: 50,
  pinchOn: 0.3, pinchOff: 0.46,
  pinchMs: 70, dropMs: 70,
  axisAt: 0.28,          // moved this far, a grab is a pull or a lift
  lookbackMs: 110,       // the fingers move the hand as they open: the moment just before counts
  lostMs: 450,
  slackMs: 700,          // no longer held up for this long: asleep
  restMs: 10_000,        // awake but idle for this long: asleep
};

export type Phase = 'away' | 'seen' | 'waking' | 'awake' | 'holding';
export type Hint = 'closer' | 'open' | 'still' | 'one' | null;

export interface Grip {
  /** From where it took hold, in palms: right and up are positive. */
  dx: number;
  dy: number;
  /** How much larger the hand has become (0.2: a fifth): pushed towards the screen. */
  grow: number;
  /** Decided once it has moved, and kept. */
  axis: 'x' | 'y' | null;
  ms: number;
}

export type HandEvent =
  | {type: 'wake'} | {type: 'sleep'} | {type: 'grab'}
  | {type: 'drop'; grip: Grip}
  /** The hand was lost while it held on. */
  | {type: 'lost'};

export interface HandView {
  phase: Phase;
  hint: Hint;
  /** The hand's 21 points and its size (picture heights), or null without one. */
  points: readonly Point[] | null;
  size: number;
  center: Point | null;
  /** 0–1 on the way to awake. */
  waking: number;
  /** While awake or holding: how far the hand moved since the last picture, in palms (down is
   *  positive, as on the screen). */
  moved: Point;
  grip: Grip | null;
}

interface Shape {
  palm: number;
  center: Point;
  extended: number;
  curled: number;
  tilt: number;
  pinch: number;
  reach: number;
  open: boolean;
  back: boolean;
}

const NONE: Point = {x: 0, y: 0};
const at = (points: readonly Point[], index: number): Point => points[index] ?? NONE;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const median = (list: readonly number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
const FINGERS = [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]] as const;

export function shapeOf(hand: SeenHand): Shape {
  const p = (index: number) => at(hand.points, index);
  const wrist = p(0);
  // The width over the knuckles keeps the measure up when the hand tips forwards or back.
  const palm = Math.max(distance(wrist, p(9)), 1.25 * distance(p(5), p(17)), 1e-6);
  let extended = 0;
  let curled = 0;
  for (const [root, middle, tip] of FINGERS) {
    const a = {x: p(middle).x - p(root).x, y: p(middle).y - p(root).y};
    const b = {x: p(tip).x - p(middle).x, y: p(tip).y - p(middle).y};
    const straight = (a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) || 1);
    const out = distance(p(tip), wrist) / (distance(p(middle), wrist) || 1);
    if (straight > 0.75 && out > 1.15 && distance(p(tip), p(root)) > 0.5 * palm) extended += 1;
    if (out < 1.05) curled += 1;
  }
  const up = {x: p(9).x - wrist.x, y: p(9).y - wrist.y};
  const tilt = Math.abs(Math.atan2(up.x, -up.y)) * 180 / Math.PI;
  const pinch = distance(p(4), p(8)) / palm;
  const turn = Math.sign((p(5).x - wrist.x) * (p(17).y - wrist.y) - (p(5).y - wrist.y) * (p(17).x - wrist.x));
  return {
    palm, extended, curled, tilt, pinch,
    center: {x: (wrist.x + p(5).x + p(9).x + p(17).x) / 4, y: (wrist.y + p(5).y + p(9).y + p(17).y) / 4},
    // In a fist thumb and index finger are close too; in a pinch the index finger's tip is far from its root.
    reach: distance(p(8), p(5)) / palm,
    open: extended >= 3 && pinch > 0.5 && tilt < RULES.tiltMax,
    back: hand.side !== undefined && turn !== (hand.side === 'right' ? 1 : -1),
  };
}

// The One Euro filter: calm at rest, close behind when the hand moves. Speeds are in palms a second.
class Calm {
  private value: number | null = null;
  private speed = 0;
  next(raw: number, seconds: number, palm: number) {
    if (this.value === null) {
      this.value = raw;
      return raw;
    }
    const share = (hertz: number) => 1 - Math.exp(-2 * Math.PI * hertz * seconds);
    this.speed += ((raw - this.value) / palm / seconds - this.speed) * share(1);
    this.value += (raw - this.value) * share(1.6 + 1.4 * Math.abs(this.speed));
    return this.value;
  }
}

export class HandEngine {
  private phase: Phase = 'away';
  private seenAt = 0;
  private frameAt = 0;
  private center: Point | null = null;
  private points: readonly Point[] | null = null;
  private palm = 0;
  private raw: {x: number; y: number; palm: number}[] = [];
  private calm = {x: new Calm(), y: new Calm()};
  private trail: {t: number; x: number; y: number; palm: number}[] = [];
  private openAt = 0;
  private wakeFrom = 0;
  private wakeFrames = 0;
  /** It fell asleep while still open: it must close or move before it can wake again. */
  private spent = false;
  private upAt = 0;
  private usedAt = 0;
  private pinch = {since: null as number | null, frames: 0};
  private held: {t: number; x: number; y: number; palm: number; axis: 'x' | 'y' | null; openSince: number | null;
    log: Grip[]} | null = null;
  private hint: Hint = null;

  /** Forget the hand (the camera stopped). */
  reset() {
    this.phase = 'away';
    this.forget();
  }

  private forget() {
    this.center = null;
    this.points = null;
    this.raw = [];
    this.calm = {x: new Calm(), y: new Calm()};
    this.trail = [];
    this.wakeFrames = 0;
    this.spent = false;
    this.pinch = {since: null, frames: 0};
    this.held = null;
  }

  update(now: number, seen: readonly SeenHand[]): {view: HandView; events: HandEvent[]} {
    const events: HandEvent[] = [];
    const all = seen.map(hand => ({hand, shape: shapeOf(hand)}))
      .filter(({hand, shape}) => hand.score >= RULES.minScore && shape.palm >= RULES.minPalm)
      .sort((a, b) => b.hand.score - a.hand.score)
      // The finder now and then sees one hand twice.
      .filter(({shape}, index, list) =>
        !list.slice(0, index).some(other => distance(other.shape.center, shape.center) < 0.8 * other.shape.palm));
    const found = this.pick(all);
    let moved = NONE;
    if (!found) {
      if (this.phase !== 'away' && now - this.seenAt > RULES.lostMs) {
        if (this.phase === 'holding') events.push({type: 'lost'});
        if (this.phase === 'holding' || this.phase === 'awake') events.push({type: 'sleep'});
        this.phase = 'away';
        this.hint = this.palm < RULES.farPalm ? 'closer' : null;
        this.forget();
      }
      return {view: this.view(now, NONE), events};
    }
    const {shape} = found;
    const before = this.center;
    this.follow(now, shape);
    this.points = found.hand.points;
    if (this.phase === 'away') this.phase = 'seen';
    if (before && this.center) {
      moved = {x: (this.center.x - before.x) / this.palm, y: (this.center.y - before.y) / this.palm};
    }
    const others = all.filter(other => other !== found && other.shape.open).length;
    if (this.phase === 'seen' || this.phase === 'waking') this.wake(now, shape, others > 0, events);
    else if (this.phase === 'awake') this.awake(now, shape, moved, events);
    else this.holding(now, shape, events);
    return {view: this.view(now, moved), events};
  }

  // The hand that is followed: the same as before, otherwise the largest.
  private pick<T extends {shape: Shape}>(all: readonly T[]): T | null {
    const last = this.center;
    if (!last) return [...all].sort((a, b) => b.shape.palm - a.shape.palm)[0] ?? null;
    const near = [...all].sort((a, b) => distance(a.shape.center, last) - distance(b.shape.center, last))[0];
    // A jump of more than two palms is another hand, or a mistake.
    return near && distance(near.shape.center, last) < 2.2 * this.palm ? near : null;
  }

  private follow(now: number, shape: Shape) {
    const seconds = Math.min(0.25, Math.max(0.001, (now - this.frameAt) / 1000));
    this.raw.push({...shape.center, palm: shape.palm});
    if (this.raw.length > 3) this.raw.shift();
    const x = median(this.raw.map(p => p.x));
    const y = median(this.raw.map(p => p.y));
    const palm = median(this.raw.map(p => p.palm));
    this.palm = this.center ? this.palm + (palm - this.palm) * Math.min(1, seconds * 6) : palm;
    this.center = {x: this.calm.x.next(x, seconds, this.palm), y: this.calm.y.next(y, seconds, this.palm)};
    this.trail.push({t: now, ...this.center, palm: this.palm});
    while ((this.trail[0]?.t ?? now) < now - RULES.wakeMs) this.trail.shift();
    this.frameAt = now;
    this.seenAt = now;
  }

  private still() {
    const xs = this.trail.map(p => p.x);
    const ys = this.trail.map(p => p.y);
    const travel = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / this.palm;
    return travel < RULES.stillRadius && this.palm / (this.trail[0]?.palm ?? this.palm) - 1 < RULES.growMax;
  }

  private wake(now: number, shape: Shape, two: boolean, events: HandEvent[]) {
    if (shape.open) this.openAt = now;
    // One picture where a finger looks bent does not start it over.
    const open = shape.open || (this.phase === 'waking' && now - this.openAt < 170);
    const still = this.still();
    if (!open || !still) this.spent = false;
    if (two || !open || !still || this.spent) {
      this.phase = 'seen';
      this.hint = two ? 'one' : !open || this.spent ? 'open' : 'still';
      return;
    }
    this.hint = 'still';
    if (this.phase === 'seen') {
      this.phase = 'waking';
      this.wakeFrom = now;
      this.wakeFrames = 0;
    }
    this.wakeFrames += 1;
    if (now - this.wakeFrom < (shape.back ? RULES.wakeBackMs : RULES.wakeMs) || this.wakeFrames < RULES.wakeFrames) {
      return;
    }
    this.phase = 'awake';
    this.hint = null;
    this.upAt = now;
    this.usedAt = now;
    this.pinch = {since: null, frames: 0};
    events.push({type: 'wake'});
  }

  private pinched(shape: Shape) {
    return shape.pinch < RULES.pinchOn && (shape.reach > 0.42 || shape.extended >= 2);
  }

  private awake(now: number, shape: Shape, moved: Point, events: HandEvent[]) {
    const pinched = this.pinched(shape);
    if (shape.tilt < 75 && (shape.extended >= 1 || pinched)) this.upAt = now;
    if (Math.hypot(moved.x, moved.y) > 0.04) this.usedAt = now;
    const rested = now - this.usedAt > RULES.restMs;
    if (rested || now - this.upAt > RULES.slackMs) {
      this.phase = 'seen';
      this.spent = rested;
      events.push({type: 'sleep'});
      return;
    }
    if (!pinched) {
      this.pinch = {since: null, frames: 0};
      return;
    }
    this.pinch.since ??= now;
    this.pinch.frames += 1;
    if (now - this.pinch.since < RULES.pinchMs || this.pinch.frames < 2 || !this.center) return;
    this.phase = 'holding';
    this.held = {t: now, ...this.center, palm: this.palm, axis: null, openSince: null, log: []};
    events.push({type: 'grab'});
  }

  private holding(now: number, shape: Shape, events: HandEvent[]) {
    const {held, center} = this;
    if (!held || !center) return;
    const dx = (center.x - held.x) / held.palm;
    const dy = (held.y - center.y) / held.palm;
    if (!held.axis && Math.hypot(dx, dy) > RULES.axisAt) held.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    const grip = {dx, dy, grow: this.palm / held.palm - 1, axis: held.axis, ms: now - held.t};
    held.log.push(grip);
    if (held.log.length > 40) held.log.shift();
    if (shape.pinch < RULES.pinchOff) {
      held.openSince = null;
      return;
    }
    held.openSince ??= now;
    if (now - held.openSince < RULES.dropMs) return;
    const until = grip.ms - (now - held.openSince) - RULES.lookbackMs;
    const kept = held.log.findLast(entry => entry.ms <= until) ?? held.log[0] ?? grip;
    this.held = null;
    this.phase = 'awake';
    this.upAt = now;
    this.usedAt = now;
    this.pinch = {since: null, frames: 0};
    events.push({type: 'drop', grip: kept});
  }

  private view(now: number, moved: Point): HandView {
    const awake = this.phase === 'awake';
    return {
      phase: this.phase, hint: this.hint, points: this.points, size: this.palm, center: this.center,
      waking: this.phase === 'waking' ? Math.min(1, (now - this.wakeFrom) / RULES.wakeMs) : awake ? 1 : 0,
      moved: awake || this.phase === 'holding' ? moved : NONE, grip: this.held?.log.at(-1) ?? null,
    };
  }
}

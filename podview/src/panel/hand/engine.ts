// What a hand does, as plain logic: in come the 21 points of every hand in the picture and a time, out comes what the
// page draws and the few moments that count. No DOM and no camera (the tests play drawn hands: poses.ts).
//
//  1. The hand has one thing at a time (wall.ts). Open, it nudges to the next: a couple of centimetres.
//  2. Thumb and index finger together work on what it has: open again, it is pressed; up and down, more or less, or
//     the page follows; to the side, the next song, or home from a page.
//  3. Every distance is in palms (the wrist to the middle finger's root, about 10 cm), so near and far feel alike. A
//     step is as short as this hand's own tremble allows in this light.
//  4. Fingers push the hand as they close and open: what was so just before they began is what counts.
//  5. A hand that talks, falls or is lost does nothing.
import {Calm} from './calm';
import type {Point} from './poses';
import type {Wall, Way} from './wall';

export interface SeenHand {
  points: readonly Point[];
  score: number;
  side?: 'right' | 'left';
}

/** Lengths in palms, speeds in palms a second. */
export const FEEL = {
  minScore: 0.5,
  minPalm: 0.028,        // the smallest hand worth following, in picture heights
  farPalm: 0.06,         // below this the page asks for a step closer when it loses the hand
  wakeMs: 300, readyMs: 450, idleMs: 5000, lostMs: 350,
  restsMs: 700,          // a hand that drifts slower than this is still at rest
  pinchOn: 0.32, pinchOff: 0.5, apart: 0.55, shutMs: 60, openMs: 60,
  open: 1.22, loose: 1.08, slack: 1,   // the fingertips from the wrist: open, in a pinch, no longer in one
  tiltMax: 60, flat: 0.5,
  steady: 6.5, least: 0.12, most: 0.3, first: 0.8,          // a step, in trembles, and its ends; the first is shorter
  clickSteady: 3.6, clickLeast: 0.07, clickMost: 0.14,      // the same for a click of volume or light
  pull: 0.22,            // the next song, or home
  calm: 1.3, busy: 0.6,  // slower than this it can wake and take; faster than that it is in use
  quick: 4, fall: 7,     // this quick it talks or leaves; downwards this quick the arm falls
  surge: 1.4,            // still speeding up above this: it may become a wave, so no step yet
  rest: 0.9, restMs: 350,
  inPlace: 0.16,
  closeBackMs: 120, openBackMs: 110, zeroMs: 130, settleMs: 130, homeMs: 1200,
};

export type Phase = 'away' | 'seen' | 'awake' | 'holding';
export type Hint = 'closer' | 'open' | 'still' | null;
export type What = 'press' | 'amount' | 'next' | 'previous' | 'home' | 'nothing';

export type HandEvent =
  | {type: 'wake'} | {type: 'sleep'} | {type: 'take'; id: string}
  | {type: 'step'; id: string; way: Way}
  /** So many clicks up (or down) since it took hold. */
  | {type: 'turn'; clicks: number}
  /** The page was let go while it moved: palms a second, down is positive. */
  | {type: 'run'; speed: number}
  | {type: 'did'; what: What; id: string; clicks: number};

export interface HandView {
  phase: Phase;
  hint: Hint;
  points: readonly Point[] | null;
  /** The palm, in picture heights. */
  size: number;
  /** 0–1 on the way to awake. */
  waking: number;
}
/** How far the open hand is on its way to the next thing (null: the edge). */
export interface Lean {way: Way; share: number; to: string | null}
/** Where the closed hand has gone since it decided its way: right and down are positive. */
export interface Pull {
  axis: 'x' | 'y' | null;
  moved: number;
  /** Clicks up since it took hold, with the part of the next one. */
  clicks: number;
}

interface Shape {
  palm: number;
  center: Point;
  pinch: number;
  reach: number;
  upright: boolean;
}
interface Entry {t: number; dx: number; dy: number; axis: 'x' | 'y' | null; clicks: number; speed: number}
interface Held {t: number; id: string; from: Point; zero: Point; axis: 'x' | 'y' | null; start: number;
  clicks: number; openAt: number | null; log: Entry[]}
interface Hover {x: number; y: number; steps: number}

const NONE: Point = {x: 0, y: 0};
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const median = (list: readonly number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
const between = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export function shapeOf({points}: Pick<SeenHand, 'points'>): Shape {
  const p = (index: number) => points[index] ?? NONE;
  const [wrist, index, middle, little] = [p(0), p(5), p(9), p(17)];
  const long = distance(wrist, middle);
  const wide = distance(index, little);
  // The width over the knuckles keeps the measure up when the hand tips forwards or back.
  const palm = Math.max(long, 1.25 * wide, 1e-6);
  const tilt = Math.abs(Math.atan2(middle.x - wrist.x, wrist.y - middle.y)) * 180 / Math.PI;
  return {
    palm, pinch: distance(p(4), p(8)) / palm,
    // The palm steers, never a fingertip: it stands still while the fingers work.
    center: {x: (wrist.x + index.x + middle.x + little.x) / 4, y: (wrist.y + index.y + middle.y + little.y) / 4},
    reach: [8, 12, 16, 20].reduce((sum, tip) => sum + distance(p(tip), wrist), 0) / 4 / palm,
    upright: tilt < FEEL.tiltMax && wide / Math.max(long, 1e-6) > FEEL.flat,
  };
}

// The hand's place in palms from where it was first seen, its speed, and how much it trembles. Two readings of the
// place: x and y, steady, decide (a click or a step must not come from a tremble); `at` is what is drawn, close behind
// the hand.
class Track {
  x = 0;
  y = 0;
  /** Palms a second. */
  vx = 0;
  vy = 0;
  /** The palm, in picture heights. */
  palm = 0;
  center = NONE;
  private readonly calm = {x: new Calm(), y: new Calm()};
  private origin: Point | null = null;
  private raw: Point[] = [];
  private sizes: number[] = [];
  private quiet = 0;
  private spread = 0;

  get speed() { return Math.hypot(this.vx, this.vy); }
  get tremble() { return Math.sqrt(this.spread); }

  /** `fixed`: the scale stands still while something is held; a closing hand must not look like a moving one. */
  add({palm, center}: Shape, t: number, seconds: number, fixed: boolean) {
    this.sizes.push(palm);
    if (this.sizes.length > 9) this.sizes.shift();
    const size = median(this.sizes);
    const before = this.palm;
    if (!before) this.palm = size;
    else if (!fixed) this.palm += (size - before) * Math.min(1, seconds * 4);
    this.origin ??= center;
    // The place in palms stays as it was when the scale changes.
    const kept = this.palm / (before || this.palm);
    this.origin = {x: center.x - (center.x - this.origin.x) * kept, y: center.y - (center.y - this.origin.y) * kept};
    this.center = center;
    const now = {x: (center.x - this.origin.x) / this.palm, y: (center.y - this.origin.y) / this.palm};
    const last = this.raw.at(-1) ?? now;
    const share = (hertz: number) => 1 - Math.exp(-2 * Math.PI * hertz * seconds);
    this.vx += ((now.x - last.x) / seconds - this.vx) * share(2.2);
    this.vy += ((now.y - last.y) / seconds - this.vy) * share(2.2);
    this.x += (now.x - this.x) * share(1.5 + 2.2 * Math.abs(this.vx));
    this.y += (now.y - this.y) * share(1.5 + 2.2 * Math.abs(this.vy));
    this.raw.push(now);
    if (this.raw.length > 4) this.raw.shift();
    this.spread ||= (0.0011 / palm) ** 2;
    this.quiet = this.speed < 0.45 ? this.quiet + 1 : 0;
    const first = this.raw[0];
    if (this.quiet > 6 && first && this.raw.length === 4) {
      // How far the reading jumps in three pictures while the hand is calm.
      const jump = ((now.x - first.x) ** 2 + (now.y - first.y) ** 2) / 2 / 1.65;
      this.spread += (Math.min(jump, this.spread * 9) - this.spread) * 0.02;
    }
    this.calm.x.add(now.x, t / 1000);
    this.calm.y.add(now.y, t / 1000);
  }

  at(t: number): Point { return {x: this.calm.x.at(t / 1000) ?? 0, y: this.calm.y.at(t / 1000) ?? 0}; }
}

export class HandEngine {
  /** The user's own choice of step: 1 as measured, below shorter, above longer. */
  stride = 1;
  private readonly wall: Wall;
  private phase: Phase = 'away';
  private hint: Hint = null;
  private track = new Track();
  private points: readonly Point[] | null = null;
  private seenAt = 0;
  private usedAt = 0;
  private waking = 0;
  /** It fell asleep while held up: it must move or close before it can wake again. */
  private spent = false;
  /** Where the hand rests while the wall sleeps under it; it follows a slow drift. */
  private rest: Point = {x: 0, y: 0};
  private readyAt = -Infinity;
  private shutAt: number | null = null;
  private held: Held | null = null;
  private hover: Hover | null = null;
  private notch = {step: FEEL.least, click: FEEL.clickLeast};
  /** Where the hand was, and what it had, the last moments. */
  private trail: {t: number; x: number; y: number; focus: string | null}[] = [];
  /** A press waits a moment: a hand that leaves at once did not mean it. */
  private pressed: {t: number; x: number; y: number; id: string} | null = null;
  /** After a pull or a lift the hand goes back to where it is comfortable: so much of that way is no wish. */
  private owed: {t: number; x: number; y: number; last: Point} | null = null;
  /** What it had the last time it rested. */
  private sure: string | null = null;
  private restFrom: number | null = null;
  private restless = false;
  private steppedAt = -Infinity;
  private lastSpeed = 0;
  private events: HandEvent[] = [];

  constructor(wall: Wall) { this.wall = wall; }

  /** Forget the hand (the camera stopped). */
  reset() {
    this.phase = 'away';
    this.track = new Track();
    this.points = null;
    this.waking = 0;
    this.spent = false;
    this.readyAt = -Infinity;
    this.shutAt = null;
    this.held = null;
    this.trail = [];
    this.pressed = null;
    this.owed = null;
    this.unwalk();
  }

  /** Something else took over (an alarm): what is held is let go, and nothing is done. */
  drop() {
    this.held = null;
    this.pressed = null;
    this.owed = null;
    this.trail = [];
    this.readyAt = -Infinity;
    this.unwalk();
    if (this.phase === 'holding') this.phase = 'awake';
  }

  update(now: number, seen: readonly SeenHand[]): {view: HandView; events: HandEvent[]} {
    this.events = [];
    const found = this.pick(seen);
    if (found) this.see(now, found);
    else if (this.phase !== 'away' && now - this.seenAt > FEEL.lostMs) {
      this.hint = this.track.palm < FEEL.farPalm ? 'closer' : null;
      // On its way down it nudged too.
      if (this.seenAt - this.steppedAt < 900) this.backToSure();
      this.sleep(false);
      this.reset();
    }
    return {events: this.events,
      view: {phase: this.phase, hint: this.hint, points: this.points, size: this.track.palm, waking: this.waking}};
  }

  /** The open hand's way right now (also between two camera pictures). */
  lean(now: number): Lean | null {
    const {hover} = this;
    if (!hover) return null;
    const {way, far} = this.way(hover, this.track.at(now));
    const to = this.wall.next(way);
    return {way, to, share: Math.min(1, far / (to ? this.need(hover) : this.notch.step * FEEL.first))};
  }

  /** Where the open or closed hand is, in palms. */
  place(now: number): Point { return this.track.at(now); }

  /** The closed hand's way right now. */
  pull(now: number): Pull | null {
    const {held} = this;
    if (!held) return null;
    const at = this.track.at(now);
    return {axis: held.axis, moved: held.axis ? at[held.axis] - held.zero[held.axis] - held.start : 0,
      clicks: (held.zero.y - at.y) / this.notch.click};
  }

  // The hand that is followed: the same as before, otherwise the largest.
  private pick(seen: readonly SeenHand[]) {
    const all = seen.map(hand => ({points: hand.points, score: hand.score, shape: shapeOf(hand)}))
      .filter(({score, shape}) => score >= FEEL.minScore && shape.palm >= FEEL.minPalm);
    if (this.phase === 'away') return all.sort((a, b) => b.shape.palm - a.shape.palm)[0];
    const {center, palm} = this.track;
    // A jump of more than two palms is another hand, or a mistake.
    return all.filter(({shape}) => distance(shape.center, center) < 2.2 * palm)
      .sort((a, b) => distance(a.shape.center, center) - distance(b.shape.center, center))[0];
  }

  private see(now: number, {shape, points}: {shape: Shape; points: readonly Point[]}) {
    const {track} = this;
    const seconds = this.phase === 'away' ? 1 / 30 : between((now - this.seenAt) / 1000, 0.005, 0.2);
    track.add(shape, now, seconds, this.held !== null);
    this.seenAt = now;
    this.points = points;
    if (this.phase === 'away') {
      this.phase = 'seen';
      this.usedAt = now;
    }
    if (track.speed > FEEL.busy) this.usedAt = now;
    if (!this.held) {
      const {tremble} = track;
      this.notch = {step: this.stride * between(FEEL.steady * tremble, FEEL.least, FEEL.most),
        click: this.stride * between(FEEL.clickSteady * tremble, FEEL.clickLeast, FEEL.clickMost)};
    }
    if (this.held) this.hold(now, shape, this.held);
    else this.free(now, shape, seconds);
    this.lastSpeed = track.speed;
  }

  private free(now: number, shape: Shape, seconds: number) {
    const {track} = this;
    this.settlePress(now);
    this.trail.push({t: now, x: track.x, y: track.y, focus: this.wall.focus});
    while ((this.trail[0]?.t ?? now) < now - 600) this.trail.shift();
    const open = shape.pinch > FEEL.pinchOff && shape.reach > FEEL.open;
    const falling = track.vy > FEEL.fall;
    const ready = open && shape.upright && track.speed < FEEL.calm && !falling;
    if (ready) this.readyAt = now;
    if (this.phase === 'seen' && !this.wake(now, seconds, ready, open)) return;
    if (falling || now - this.usedAt > FEEL.idleMs) {
      if (falling && now - this.steppedAt < 900) this.backToSure();
      this.sleep(!falling);
      return;
    }
    if (shape.pinch < FEEL.pinchOn && shape.reach > FEEL.loose) {
      this.shutAt ??= now;
      this.hover = null;
      if (now - this.shutAt >= FEEL.shutMs) this.take(now, this.shutAt);
      return;
    }
    this.shutAt = null;
    // Fingers on their way push the hand: the walk waits until they are open again.
    if (!open || shape.pinch < FEEL.apart) this.hover = null;
    else this.walk(now);
  }

  /** True once it is awake. */
  private wake(now: number, seconds: number, ready: boolean, open: boolean) {
    const {track, rest} = this;
    // It slept under a hand that was held still. A nudge has it back at once, and is a step; a drift is not.
    const nudged = this.spent && ready && distance(track, rest) > this.notch.step * FEEL.first;
    if (nudged) this.hover = {x: rest.x, y: rest.y, steps: 0};
    if (!open || nudged) this.spent = false;
    if (nudged) this.waking = 1;
    const share = Math.min(1, seconds * 1000 / FEEL.restsMs);
    rest.x += (track.x - rest.x) * share;
    rest.y += (track.y - rest.y) * share;
    this.waking = ready && !this.spent ? this.waking + seconds * 1000 / FEEL.wakeMs : this.waking - seconds * 4;
    this.waking = between(this.waking, 0, 1);
    this.hint = open ? 'still' : 'open';
    if (this.waking < 1) return false;
    this.phase = 'awake';
    this.hint = null;
    this.usedAt = now;
    this.sure = this.wall.focus;
    this.events.push({type: 'wake'});
    return true;
  }

  private sleep(spent: boolean) {
    if (this.held) this.letFall(this.held);
    if (this.phase === 'awake' || this.phase === 'holding') this.events.push({type: 'sleep'});
    this.phase = 'seen';
    this.waking = 0;
    this.spent = spent;
    this.rest = {x: this.track.x, y: this.track.y};
    this.unwalk();
  }

  private unwalk() {
    this.hover = null;
    this.restless = false;
    this.restFrom = null;
    this.sure = null;
  }

  // ---- the open hand

  private walk(now: number) {
    const {track, wall} = this;
    const {speed} = track;
    if (speed > FEEL.quick) {
      // It talks or leaves: the hold goes back to what the hand last rested on.
      if ((this.hover?.steps ?? 0) > 0 || now - this.steppedAt < 900) this.backToSure();
      this.restless = true;
      this.hover = null;
      return;
    }
    if (speed < FEEL.rest) {
      this.restFrom ??= now;
      if (now - this.restFrom > 200) this.sure = wall.focus;
    } else this.restFrom = null;
    if (this.restless) {
      this.hover = null;
      if (this.restFrom === null || now - this.restFrom < FEEL.restMs) return;
      this.restless = false;
    }
    if (!this.hover) {
      if (speed > FEEL.calm) return;
      this.hover = {x: track.x, y: track.y, steps: 0};
    }
    const {hover} = this;
    this.wayHome(now, hover);
    const {way, axis, far, sign} = this.way(hover, track);
    const next = wall.next(way);
    if (!next) {
      // At the wall's edge the small space comes along, so the way back is short.
      hover[axis] += sign * Math.max(0, far - this.notch.step * FEEL.first / 2);
      return;
    }
    const surging = speed > FEEL.surge && speed > this.lastSpeed;
    const need = this.need(hover);
    if (surging || far < need) return;
    // The next one is counted from the notch, so one must come a whole step back to undo it: a tremble cannot flicker
    // between two things. The drift across is forgotten a little, so a slanted nudge stays straight.
    const across = axis === 'x' ? 'y' : 'x';
    hover[axis] += sign * need;
    hover[across] += (track[across] - hover[across]) * 0.7;
    hover.steps += 1;
    this.steppedAt = now;
    this.usedAt = now;
    wall.step(way);
    this.events.push({type: 'step', id: next, way});
  }

  private backToSure() {
    if (this.sure !== null && this.sure !== this.wall.focus) this.wall.hold(this.sure);
  }

  private need(hover: Hover) { return this.notch.step * (hover.steps ? 1 : FEEL.first); }

  private way(from: Point, to: Point): {way: Way; axis: 'x' | 'y'; far: number; sign: number} {
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    const gone = axis === 'x' ? dx : dy;
    const way = axis === 'x' ? gone > 0 ? 'right' : 'left' : gone > 0 ? 'down' : 'up';
    return {way, axis, far: Math.abs(gone), sign: Math.sign(gone)};
  }

  private wayHome(now: number, hover: Hover) {
    const {owed, track} = this;
    if (!owed) return;
    if (now - owed.t > FEEL.homeMs) {
      this.owed = null;
      return;
    }
    for (const axis of ['x', 'y'] as const) {
      const went = track[axis] - owed.last[axis];
      if (went * owed[axis] >= 0) continue;
      const part = Math.sign(went) * Math.min(Math.abs(went), Math.abs(owed[axis]) * 1.15);
      hover[axis] += part;
      owed[axis] += part;
    }
    owed.last = {x: track.x, y: track.y};
  }

  // ---- the closed hand

  private take(now: number, shutAt: number) {
    const {track, trail, wall} = this;
    const from = trail.findLast(entry => entry.t <= shutAt - FEEL.closeBackMs) ?? trail[0];
    if (typeof from?.focus !== 'string' || now - this.readyAt > FEEL.readyMs || track.speed > FEEL.calm * 1.6
      || distance(track, from) > FEEL.inPlace) return;
    if (from.focus !== wall.focus) wall.hold(from.focus);
    this.sure = from.focus;
    const here = {x: track.x, y: track.y};
    this.held = {t: now, id: from.focus, from: here, zero: here, axis: null, start: 0, clicks: 0, openAt: null,
      log: []};
    this.phase = 'holding';
    this.events.push({type: 'take', id: from.focus});
  }

  private hold(now: number, shape: Shape, held: Held) {
    const {track} = this;
    this.usedAt = now;
    if (track.vy > FEEL.fall) {
      this.sleep(false);
      return;
    }
    // While the fingers settle, the zero comes along.
    if (!held.axis && now - held.t < FEEL.zeroMs) held.zero = {x: track.x, y: track.y};
    if (shape.pinch > FEEL.pinchOff || shape.reach < FEEL.slack) {
      held.openAt ??= now;
      if (now - held.openAt >= FEEL.openMs) {
        this.letGo(now, held, held.openAt);
        return;
      }
    } else held.openAt = null;
    const [dx, dy] = [track.x - held.zero.x, track.y - held.zero.y];
    // From the first sign of opening the hand no longer steers.
    if (held.openAt === null) this.steer(held, dx, dy);
    held.log.push({t: now, dx, dy, axis: held.axis, clicks: held.clicks, speed: track.vy});
    if (held.log.length > 60) held.log.shift();
  }

  private steer(held: Held, dx: number, dy: number) {
    const {click} = this.notch;
    if (!held.axis && Math.hypot(dx, dy) > 1.1 * click) {
      held.axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      held.start = held.axis === 'y' ? dy : dx;
    }
    if (held.axis !== 'y' || this.kind(held) === 'plain') return;
    // A click is given back later than it was taken.
    const raw = -dy / click;
    if (Math.abs(raw - held.clicks) <= 0.7) return;
    held.clicks = Math.round(raw);
    this.events.push({type: 'turn', clicks: held.clicks});
  }

  private kind({id}: Held) { return this.wall.thing(id)?.kind ?? 'plain'; }

  private letGo(now: number, held: Held, openAt: number) {
    const {track} = this;
    const was = held.log.findLast(entry => entry.t <= openAt - FEEL.openBackMs) ?? held.log[0];
    this.held = null;
    this.phase = 'awake';
    this.shutAt = null;
    this.readyAt = now;
    this.hover = null;
    // A page that was pulled moved the hold along.
    this.sure = this.wall.focus;
    this.owed = {t: now, x: track.x - held.from.x, y: track.y - held.from.y, last: {x: track.x, y: track.y}};
    if (!was?.axis) {
      this.pressed = {t: now, x: track.x, y: track.y, id: held.id};
      return;
    }
    const kind = this.kind(held);
    if (was.axis === 'y') {
      if (kind === 'plain') this.events.push({type: 'run', speed: was.speed});
      else this.did('amount', held.id, was.clicks);
      return;
    }
    const far = Math.abs(was.dx) > FEEL.pull * this.stride && track.speed < 2 * FEEL.calm;
    if (far && kind === 'music') this.did(was.dx < 0 ? 'next' : 'previous', held.id);
    else this.did(far && was.dx > 0 && this.wall.home ? 'home' : 'nothing', held.id);
  }

  // The hand was lost or fell while it held on: what was set stands, nothing else happens.
  private letFall(held: Held) {
    const calm = held.log.at(-6) ?? held.log[0];
    this.held = null;
    if (calm?.axis === 'y' && this.kind(held) !== 'plain') this.did('amount', held.id, calm.clicks);
    else this.did('nothing', held.id);
  }

  private settlePress(now: number) {
    const {pressed, track} = this;
    if (!pressed) return;
    if (track.vy > FEEL.fall || distance(track, pressed) > FEEL.inPlace * 1.6) this.did('nothing', pressed.id);
    else if (now - pressed.t >= FEEL.settleMs) this.did('press', pressed.id);
    else return;
    this.pressed = null;
  }

  private did(what: What, id: string, clicks = 0) { this.events.push({type: 'did', what, id, clicks}); }
}

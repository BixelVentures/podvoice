// The practice music and tiles a hand works on: what it aims at, what it holds, and what it did. All of it is made up;
// nothing here reaches Home Assistant or a speaker, and there is no sound.
//
// The hand never points at a spot on the screen (the camera sits at its side, so that would be off by a hand's width
// or more). It steps: about 12 cm of travel is one thing over, and the aim always rests on the nearest one.
import type {Grip, HandEvent, HandView} from './engine';
import type {Point} from './poses';

export type Did = 'next' | 'previous' | 'pause' | 'up' | 'down' | 'open' | 'back';

/** One thing to aim at: its middle and size on the page, in px. */
export interface Target {id: string; x: number; y: number; w: number; h: number}

export const MUSIC = 'music';
/** One step, in palms (about 12 cm). */
export const STEP = 1.2;
/** A pull changes the song from here (palms); short of it the cover goes back. */
export const PULL_AT = 0.6;
/** An open page is let go from here: moved to any side, or pushed towards the screen. */
export const PUSH_AT = 0.7;
export const GROW_AT = 0.16;
/** Volume per palm of lift, and the first bit that does nothing. */
export const LIFT = 36;
export const LIFT_DEAD = 0.2;
/** A pinch held longer than this without moving is no tap. */
export const TAP_MS = 1300;
/** The next thing must be this much nearer (in steps) before the aim moves on. */
const HOLD_ON = 0.12;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export class Stage {
  focus = MUSIC;
  track = 0;
  playing = true;
  volume = 30;
  open: string | null = null;
  /** Where the aim is on the page (px). */
  cursor: Point = {x: 0, y: 0};
  /** Aiming is off: the test asks for one thing at a time. */
  locked = false;
  private targets: readonly Target[] = [];
  private step: Point = {x: 1, y: 1};
  private volumeFrom: number | null = null;
  /** How far the hand went while it held on (palms). It comes that far back before the aim moves again. */
  private owed: Point = {x: 0, y: 0};

  /** Where everything stands, and how far apart (px) two neighbours are. */
  place(targets: readonly Target[], step: Point) {
    this.targets = targets;
    this.step = step;
    if (!targets.some(target => target.id === this.focus)) this.focus = targets[0]?.id ?? MUSIC;
    this.centre();
  }

  target(id = this.focus) {
    return this.targets.find(target => target.id === id) ?? null;
  }

  aimAt(id: string) {
    this.focus = id;
    this.centre();
  }

  private centre() {
    const target = this.target();
    if (target) this.cursor = {x: target.x, y: target.y};
  }

  /** One picture from the camera: moves the aim or what is held, and says what the hand did, if anything. */
  update(view: HandView, events: readonly HandEvent[]): Did | null {
    let did: Did | null = null;
    for (const event of events) {
      if (event.type === 'wake') {
        this.owed = {x: 0, y: 0};
        this.centre();
      } else if (event.type === 'grab') this.volumeFrom = this.volume;
      else if (event.type === 'lost') this.putBack();
      else if (event.type === 'drop') did = this.dropped(event.grip) ?? did;
    }
    if (view.phase === 'awake') {
      const moved = {x: this.back('x', view.moved.x), y: this.back('y', view.moved.y)};
      if (!this.open && !this.locked) this.aim(moved);
    }
    if (view.phase === 'holding' && view.grip) {
      this.owed = {x: this.owed.x + view.moved.x, y: this.owed.y + view.moved.y};
      this.lift(view.grip);
    }
    return did;
  }

  // What is left of a move once the way back has been taken off it.
  private back(axis: 'x' | 'y', moved: number) {
    const owed = this.owed[axis];
    if (owed * moved >= 0) return moved;
    const taken = Math.sign(moved) * Math.min(Math.abs(moved), Math.abs(owed));
    this.owed = {...this.owed, [axis]: owed + taken};
    return moved - taken;
  }

  private aim(moved: Point) {
    if (!this.targets.length) return;
    const xs = this.targets.map(target => target.x);
    const ys = this.targets.map(target => target.y);
    this.cursor = {
      x: clamp(this.cursor.x + moved.x / STEP * this.step.x, Math.min(...xs) - this.step.x * 0.3,
        Math.max(...xs) + this.step.x * 0.3),
      y: clamp(this.cursor.y + moved.y / STEP * this.step.y, Math.min(...ys) - this.step.y * 0.3,
        Math.max(...ys) + this.step.y * 0.3),
    };
    // From the thing's edge, not its middle: a large one is as easy to hold on to as it looks.
    const away = (target: Target) => Math.hypot(
      Math.max(0, Math.abs(this.cursor.x - target.x) - target.w * 0.3) / this.step.x,
      Math.max(0, Math.abs(this.cursor.y - target.y) - target.h * 0.3) / this.step.y);
    const nearest = [...this.targets].sort((a, b) => away(a) - away(b))[0];
    const now = this.target();
    if (nearest && (!now || away(nearest) < away(now) - HOLD_ON)) this.focus = nearest.id;
  }

  private lift(grip: Grip) {
    if (this.open || this.focus !== MUSIC || grip.axis !== 'y' || this.volumeFrom === null) return;
    this.volume = this.lifted(grip, this.volumeFrom);
  }

  private lifted(grip: Grip, from: number) {
    const past = Math.sign(grip.dy) * Math.max(0, Math.abs(grip.dy) - LIFT_DEAD);
    return Math.round(clamp(from + past * LIFT, 0, 100));
  }

  private putBack() {
    if (this.volumeFrom !== null) this.volume = this.volumeFrom;
    this.volumeFrom = null;
  }

  private dropped(grip: Grip): Did | null {
    const from = this.volumeFrom;
    this.putBack();
    if (this.open) {
      if (pushed(grip) < 1) return null;
      this.open = null;
      return 'back';
    }
    if (this.focus !== MUSIC) {
      if (grip.axis || grip.ms > TAP_MS) return null;
      this.open = this.focus;
      return 'open';
    }
    if (!grip.axis) {
      if (grip.ms > TAP_MS) return null;
      this.playing = !this.playing;
      return 'pause';
    }
    if (grip.axis === 'x') {
      if (Math.abs(grip.dx) < PULL_AT) return null;
      const next = grip.dx < 0;
      this.track += next ? 1 : -1;
      return next ? 'next' : 'previous';
    }
    if (from === null) return null;
    this.volume = this.lifted(grip, from);
    if (this.volume === from) return null;
    return this.volume > from ? 'up' : 'down';
  }
}

/** How far an open page has been pushed away: 1 and up lets it go. */
export const pushed = (grip: Grip) =>
  Math.max(Math.hypot(grip.dx, grip.dy) / PUSH_AT, grip.grow / GROW_AT);

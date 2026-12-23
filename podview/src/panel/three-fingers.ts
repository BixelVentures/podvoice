// Three fingers side by side (owner, 23 Dec): to the right on Hjem they open the house, to the left on the house they
// go back. Nothing on the wall says so. From the third finger until the last one is up the hand presses, drags, scrolls
// and holds nothing else.
//
// Only a hand that lands together counts: exactly three touches within LAND_MS that have not started anything else, no
// palm, no wider than a hand. It opens as soon as all three have gone COMMIT_PX together, mainly sideways (iOS may take
// the touches from the page once its own swipe is sure), or when they are thrown a shorter way. A fourth finger, a
// pinch, another direction, a finger that stays or lifts midway, and a cancelled touch all end it: nothing happens.
//
// It listens to touch events: the browser ends pointer events as soon as it starts a scroll, touch events go on. On an
// iPad every listener is passive (ui/scroll-guard.ts, WebKit #306598); there a scroll is stopped by its scroller
// standing still in CSS (styles/app.css, data-pv-hand).
import {cssOverscrollOnly} from '../ui/scroll-guard';
import {COMMIT_VELOCITY, Velocity} from '../ui/rest-gesture';
import {holdTouches, releaseTouches} from '../ui/tap';
import {onPanelInterrupt} from './interrupt';

export interface Finger {
  id: number;
  x: number;
  y: number;
  /** Half the touch's width: a palm is much wider than a fingertip. */
  r: number;
}

/** 1 to the right, -1 to the left, 0: three fingers mean nothing here. */
export type Direction = 1 | -1 | 0;

const LAND_MS = 300;
const LAND_PX = 24;
const HAND_PX = 560;
const PALM_PX = 60;
const JUDGE_PX = 24;
const COMMIT_PX = 96;
const THROW_PX = 40;
const LIFT_MS = 150;
const LONGEST_MS = 1500;
const PINCH_PX = 90;
// 30 degrees off the level.
const SLANT = 0.58;

const widest = (fingers: readonly Finger[]) => Math.max(0, ...fingers.flatMap((a, index) =>
  fingers.slice(index + 1).map(b => Math.hypot(a.x - b.x, a.y - b.y))));

export function threeFingers() {
  const landed = new Map<number, Finger>();
  let began = 0;
  let phase: 'idle' | 'landing' | 'swiping' | 'lifting' | 'over' = 'idle';
  let held = false;
  let way: Direction = 0;
  let from: Finger[] = [];
  let latest: readonly Finger[] = [];
  let third = 0;
  let lifted = 0;
  let velocity = new Velocity();

  const reset = () => {
    landed.clear();
    phase = 'idle';
    held = false;
  };
  // How far each finger is on its way (positive: the right way), and the hand's mean.
  const travel = (fingers: readonly Finger[]) => {
    const each = from.map(start => {
      const now = fingers.find(finger => finger.id === start.id) ?? start;
      return {x: (now.x - start.x) * way, y: now.y - start.y};
    });
    const mean = (axis: 'x' | 'y') => each.reduce((sum, finger) => sum + finger[axis], 0) / Math.max(1, each.length);
    return {each, x: mean('x'), y: mean('y')};
  };

  return {
    /** The page belongs to the hand: from the third finger until all are up. */
    held: () => held,
    /** A finger landed; `fingers` are all on the glass now. */
    down(fingers: readonly Finger[], now: number, direction: Direction) {
      if (!landed.size) {
        began = now;
        phase = 'landing';
      }
      for (const finger of fingers) if (!landed.has(finger.id)) landed.set(finger.id, finger);
      if (fingers.length > 3 || phase !== 'landing') phase = 'over';
      if (phase !== 'landing' || fingers.length < 3) return;
      const still = fingers.every(finger => {
        const start = landed.get(finger.id) ?? finger;
        return Math.hypot(finger.x - start.x, finger.y - start.y) <= LAND_PX;
      });
      if (!direction || landed.size > 3 || now - began > LAND_MS || !still || widest(fingers) > HAND_PX ||
        fingers.some(finger => finger.r > PALM_PX)) {
        phase = 'over';
        return;
      }
      phase = 'swiping';
      held = true;
      way = direction;
      from = [...fingers];
      latest = from;
      third = now;
      velocity = new Velocity();
      velocity.add(now, 0, 0);
    },
    /** True once: the hand has swiped. */
    move(fingers: readonly Finger[], now: number): boolean {
      if (phase !== 'swiping') return false;
      latest = fingers;
      const {each, x, y} = travel(fingers);
      velocity.add(now, x, y);
      const far = Math.max(...each.map(finger => Math.hypot(finger.x, finger.y)));
      if (now - third > LONGEST_MS || Math.abs(widest(fingers) - widest(from)) > PINCH_PX ||
        fingers.some(finger => finger.r > PALM_PX) ||
        (far > JUDGE_PX * 2 && (x < JUDGE_PX || each.some(finger => finger.x < 0))) ||
        (Math.hypot(x, y) > JUDGE_PX && Math.abs(y) > x * SLANT)) {
        phase = 'over';
        return false;
      }
      if (x < COMMIT_PX || each.some(finger => finger.x < COMMIT_PX / 2)) return false;
      phase = 'over';
      return true;
    },
    /** A finger lifted; `fingers` are those still down. True: the hand was thrown. */
    up(fingers: readonly Finger[], now: number): boolean {
      if (phase === 'landing') phase = 'over';
      if (phase === 'swiping') {
        const {each, x} = travel(latest);
        const thrown = x >= THROW_PX && each.every(finger => finger.x >= THROW_PX / 2) &&
          // A busy page may hear of a whole throw as one move: then its mean speed says it.
          Math.max(velocity.get(now).x, x / Math.max(1, now - third)) >= COMMIT_VELOCITY;
        phase = thrown ? 'lifting' : 'over';
        lifted = now;
      }
      if (fingers.length) return false;
      const thrown = phase === 'lifting' && now - lifted <= LIFT_MS;
      reset();
      return thrown;
    },
    /** The system took the touches; `fingers` are those it left. */
    cancel(fingers: readonly Finger[]) {
      phase = 'over';
      if (!fingers.length) reset();
    },
  };
}

const CLICK_MS = 350;

const fingersOf = (touches: TouchList): Finger[] => Array.from(touches, touch => ({
  id: touch.identifier, x: touch.clientX, y: touch.clientY, r: Math.max(touch.radiusX || 0, touch.radiusY || 0),
}));

/** Listens for the hand in this window. `direction` says what three fingers may do right now; `swiped` does it. */
export function installThreeFingers({direction, landed, swiped, win = window}: {
  direction: () => Direction;
  /** The third finger is down (what it may open can get ready). */
  landed: () => void;
  swiped: (direction: 1 | -1) => void;
  win?: Window;
}): () => void {
  const hand = threeFingers();
  const root = win.document.documentElement;
  const passive = cssOverscrollOnly(win);
  let holding = false;
  let way: Direction = 0;
  let quietUntil = 0;

  const release = () => {
    if (!holding) return;
    holding = false;
    root.removeAttribute('data-pv-hand');
    releaseTouches();
    // A browser may still send the click of a finger that has just lifted.
    quietUntil = performance.now() + CLICK_MS;
  };
  const settle = () => {
    if (!hand.held()) release();
  };
  const go = () => {
    // Asked again: something may have come over the screen while the hand moved.
    if (way && direction() === way) swiped(way);
  };
  // The fingers' own time, not when a busy page got round to them.
  const start = (event: TouchEvent) => {
    way = event.touches.length === 3 ? direction() : 0;
    hand.down(fingersOf(event.touches), event.timeStamp, way);
    if (hand.held() && !holding) {
      holding = true;
      root.setAttribute('data-pv-hand', '');
      landed();
    }
    // Every finger of the hand, also one that lands after the third.
    if (holding) holdTouches(win);
  };
  const move = (event: TouchEvent) => {
    if (hand.move(fingersOf(event.touches), event.timeStamp)) go();
    if (holding && !passive && event.cancelable) event.preventDefault();
  };
  const end = (event: TouchEvent) => {
    if (hand.up(fingersOf(event.touches), event.timeStamp)) go();
    settle();
  };
  const cancel = (event: TouchEvent) => {
    hand.cancel(fingersOf(event.touches));
    settle();
  };
  const interrupt = () => {
    hand.cancel([]);
    settle();
  };
  const click = (event: MouseEvent) => {
    if (!holding && performance.now() >= quietUntil) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const press = () => { quietUntil = 0; };
  const quiet = {capture: true, passive: true};
  win.addEventListener('pointerdown', press, quiet);
  win.addEventListener('touchstart', start, quiet);
  win.addEventListener('touchmove', move, {capture: true, passive});
  win.addEventListener('touchend', end, quiet);
  win.addEventListener('touchcancel', cancel, quiet);
  win.addEventListener('click', click, true);
  const off = onPanelInterrupt(interrupt, win);
  return () => {
    interrupt();
    off();
    win.removeEventListener('pointerdown', press, true);
    win.removeEventListener('touchstart', start, true);
    win.removeEventListener('touchmove', move, true);
    win.removeEventListener('touchend', end, true);
    win.removeEventListener('touchcancel', cancel, true);
    win.removeEventListener('click', click, true);
  };
}

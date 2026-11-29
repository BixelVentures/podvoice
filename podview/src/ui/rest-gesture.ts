// Ro's gestures (owner, 28 Nov), as plain numbers so they can be tested on their own:
// - a swipe up leaves Ro and opens Hjem, as an iPad unlocks: Ro follows the finger, rubber-bands past its resting
//   place, and opens when it is let go past a quarter of the height or thrown upwards; otherwise it springs back;
// - a horizontal swipe pages the photos the same way (a quarter of the width, or thrown);
// - a touch that starts in the bottom 40 pt is never a swipe: that is the iPad's own home gesture in kiosk mode;
// - a touch that never travels further than a tap's slop is a tap (it only brings the hint forward).
import {TAP_SLOP} from './tap';

// The iPad's home gesture owns the bottom of the screen (40 pt).
export const EDGE_PT = 40;
// Let go past a quarter of the way, or faster than 0.5 px/ms (500 pt/s), and the move completes.
export const COMMIT_FRACTION = 0.25;
export const COMMIT_VELOCITY = 0.5;
// The finger's velocity: its travel over the last 80 ms (a finger that rests before it lifts has none).
export const VELOCITY_WINDOW_MS = 80;

export type Axis = 'x' | 'y';

/** Whether a touch at `y` (px from the top of a screen `height` high) may start a swipe. */
export const startsSwipe = (y: number, height: number) => y < height - EDGE_PT;

/** The axis a touch has chosen once it travelled past the slop (null: still a tap). */
export function axisOf(dx: number, dy: number): Axis | null {
  if (Math.hypot(dx, dy) <= TAP_SLOP) return null;
  return Math.abs(dy) > Math.abs(dx) ? 'y' : 'x';
}

/** iOS's rubber band: the further past the edge, the less it follows (never more than `size`). */
export const rubber = (offset: number, size: number) =>
  Math.sign(offset) * (1 - 1 / ((Math.abs(offset) * 0.55) / size + 1)) * size;

/** Where Ro is drawn for a finger `dy` from where it went down: up 1:1 (at most the whole height), down a rubber
 *  band. */
export const liftOffset = (dy: number, height: number) => (dy <= 0 ? Math.max(dy, -height) : rubber(dy, height));

/** How far Ro is lifted, 0 (resting) to 1 (gone). */
export const liftOf = (y: number, height: number) => (height > 0 ? Math.min(1, Math.max(0, -y / height)) : 0);

/** Let go at offset `dy` with velocity `vy` (px/ms, negative is up): does Ro open Hjem? A throw down never does. */
export const opens = (dy: number, vy: number, height: number) =>
  vy < -COMMIT_VELOCITY || (-dy > height * COMMIT_FRACTION && vy <= COMMIT_VELOCITY);

/** Let go at offset `dx` with velocity `vx` (px/ms): 1 to the next photo (the finger went left), -1 to the previous,
 *  0 back to the one shown. */
export function pageStep(dx: number, vx: number, width: number): -1 | 0 | 1 {
  if (vx < -COMMIT_VELOCITY || (dx < -width * COMMIT_FRACTION && vx <= COMMIT_VELOCITY)) return 1;
  if (vx > COMMIT_VELOCITY || (dx > width * COMMIT_FRACTION && vx >= -COMMIT_VELOCITY)) return -1;
  return 0;
}

/** The finger's velocity (px/ms) from its recent positions. */
export class Velocity {
  private samples: {t: number; x: number; y: number}[] = [];

  add(t: number, x: number, y: number) {
    this.samples.push({t, x, y});
    while (this.samples.length > 2 && t - (this.samples[0]?.t ?? t) > VELOCITY_WINDOW_MS) this.samples.shift();
  }

  get(now: number): {x: number; y: number} {
    const recent = this.samples.filter(sample => now - sample.t <= VELOCITY_WINDOW_MS);
    const first = recent[0];
    const last = recent.at(-1);
    if (!first || !last || last.t - first.t < 1) return {x: 0, y: 0};
    const dt = last.t - first.t;
    return {x: (last.x - first.x) / dt, y: (last.y - first.y) / dt};
  }
}

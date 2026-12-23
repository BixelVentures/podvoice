// A press is a tap, never the end of a drag, and inside a list it looks like one only once it is one (iOS: a
// UIScrollView delays its content's touches): the kit's press look waits PRESS_DELAY_MS inside a ScrollArea
// (styles/app.css), a move past the slop takes the look away at once (data-pv-moved on the pressed control), and a
// quick tap that lifted before the look showed still gets it, once, as it lifts. React Aria fires a press (and a label toggles its checkbox) when the
// finger lifts over the control it went down on, however far it travelled in between; on the wall a horizontal drag
// that starts on a lamp row (a swipe back, a scroll that the browser did not take) must never switch the lamp.
// One listener per window follows each pointer from down to up; `wasDrag()` says whether the pointer that just
// lifted moved further than a tap's slop, was cancelled (the browser took it as a scroll), or went down on a list that
// was still moving (iOS: a touch on a gliding list only stops it, it never chooses a row). The kit's presses ask it
// before they act (`tapOnly`, built into TapButton and TapToggle in Button.tsx).

// How far (px) a finger may wander and still tap: Apple's own tap slop is about 10 pt.
export const TAP_SLOP = 10;
// A key with nothing to scroll or drag under it: a finger that slides on it still means the key (owner, 23 Dec: a
// quick tap on Tilbage sank and did nothing). React Aria still asks that it lifts over the key. styles/app.css gives
// the same keys touch-action none, or the browser itself takes the slide as a scroll and cancels the press.
export const KEY_SLOP = 60;
// A list that shows everything has nothing to scroll, and one that scrolls up and down takes no slide across it (iOS:
// the same); but a row is still never switched by a drag along it.
export const FIT_SLOP = 24;
// What can take a slide: a list with more to see, a sheet taller than the stage, and what is dragged itself.
const ACROSS = '[data-pv-scroll=x]:not([data-edge=""]),[data-pv-drag]';
const DOWN = '[data-pv-scroll=y]:not([data-edge=""]),[data-pv-overflows]';
// A release this old no longer explains a press (a keyboard or assistive-technology press after a drag).
const RELEASE_MS = 600;

// iOS shows a press inside a scroller after ~100 ms at rest (owner, 27 Nov: »≈ 80–100 ms«).
export const PRESS_DELAY_MS = 100;
// A scroller that scrolled this recently is still moving (a glide after a flick scrolls every frame).
export const MOVING_MS = 100;
// A glide is a run of scrolls, one per frame: a scroller moves only when its last two scrolls came within MOVING_MS of
// each other. A single jump (a scroll into view, an anchor holding a group still, a tool's scroll before its tap) has
// ended when it fires; a touch right after it is a tap (Green 8 + 10 Dec: Find musik's tile tapped 23-48 ms after a
// scroll into view started nothing).

type Slop = readonly [x: number, y: number];

interface Track {
  x: number;
  y: number;
  far: boolean;
  /** How far this finger may wander on each axis: TAP_SLOP where something can take the slide. */
  slop: Slop;
  at: number;
  /** The pressable control under the finger, when it sits in a ScrollArea. */
  control: HTMLElement | null;
}

function slopAt(target: EventTarget | null): Slop {
  if (!(target instanceof Element) || target.closest(ACROSS)) return [TAP_SLOP, TAP_SLOP];
  if (target.closest(DOWN)) return [FIT_SLOP, TAP_SLOP];
  return target.closest('[data-pv-scroll]') ? [FIT_SLOP, FIT_SLOP] : [KEY_SLOP, KEY_SLOP];
}

const wandered = (event: PointerEvent, {x, y, slop}: Track) =>
  Math.hypot((event.clientX - x) / slop[0], (event.clientY - y) / slop[1]) > 1;

function scrollControl(target: EventTarget | null): HTMLElement | null {
  const element = target instanceof Element ? target : null;
  const control = element?.closest<HTMLElement>('[data-react-aria-pressable],[role=switch],button') ?? null;
  return control?.closest('[data-pv-scroll]') ? control : null;
}

// The press look a quick tap missed (it lifted before PRESS_DELAY_MS): shown once as it lifts, on the compositor.
function flash(control: HTMLElement) {
  if (typeof control.animate !== 'function') return;
  const win = control.ownerDocument.defaultView;
  if (win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  control.animate([{scale: '1', filter: 'brightness(1)'}, {scale: '.97', filter: 'brightness(.92)', offset: 0.35},
    {scale: '1', filter: 'brightness(1)'}], {duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)'});
}

let last: {far: boolean; at: number} | null = null;
const installed = new WeakMap<Window, Map<number, Track>>();
// When each scroller last scrolled, and the scroll before that.
const scrolled = new WeakMap<EventTarget, {last: number; before: number}>();

// Whether the finger went down on a list that is still moving (it stops the list; it is no tap).
function onMovingList(target: EventTarget | null, now: number): boolean {
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    const at = scrolled.get(node);
    if (at && now - at.last < MOVING_MS && at.last - at.before < MOVING_MS) return true;
  }
  return false;
}

function install(win: Window) {
  if (installed.has(win)) return;
  const tracks = new Map<number, Track>();
  installed.set(win, tracks);
  const options = {capture: true, passive: true};
  // A scroll does not bubble; the window still hears it on the way down.
  win.addEventListener('scroll', event => {
    if (!event.target) return;
    const now = performance.now();
    scrolled.set(event.target, {last: now, before: scrolled.get(event.target)?.last ?? -Infinity});
  }, options);
  // A finished list can take the next tap immediately. Only forget this scroller, never
  // the decision already made on pointerdown for a finger that stopped its momentum.
  // Browsers without scrollend keep the conservative two-scroll timing check.
  win.addEventListener('scrollend', event => {
    if (event.target) scrolled.delete(event.target);
  }, options);
  win.addEventListener('pointerdown', event => {
    const now = performance.now();
    const control = scrollControl(event.target);
    const stops = onMovingList(event.target, now);
    if (stops) control?.setAttribute('data-pv-moved', '');
    tracks.set(event.pointerId, {x: event.clientX, y: event.clientY, far: stops, at: now, control,
      slop: slopAt(event.target)});
  }, options);
  win.addEventListener('pointermove', event => {
    const track = tracks.get(event.pointerId);
    if (track && !track.far && wandered(event, track)) {
      track.far = true;
      // A scroll or a drag never looks like a press.
      track.control?.setAttribute('data-pv-moved', '');
    }
  }, options);
  const end = (event: PointerEvent) => {
    const track = tracks.get(event.pointerId);
    tracks.delete(event.pointerId);
    if (!track) return;
    track.control?.removeAttribute('data-pv-moved');
    // pointerup's own position counts too: a drag can lift without a move event in between.
    const far = track.far || wandered(event, track);
    const cancelled = event.type === 'pointercancel';
    last = {far: cancelled || far, at: performance.now()};
    if (!cancelled && !far && track.control && performance.now() - track.at < PRESS_DELAY_MS &&
      !track.control.matches('[data-disabled],:disabled')) flash(track.control);
  };
  win.addEventListener('pointerup', end, options);
  win.addEventListener('pointercancel', end, options);
  // WebKit can suspend the panel mid-press without sending up/cancel. Finish only this document's
  // outstanding pointers through the same document listener React Aria uses to end a press. A release
  // would activate the control (e.g. Svar); a cancellation clears its hold timer without a command.
  const interrupt = () => { cancelPendingTaps(win); };
  win.document.addEventListener('visibilitychange', () => {
    if (win.document.visibilityState === 'hidden') interrupt();
  });
  win.addEventListener('pagehide', interrupt);
}

// The containing HA page can be suspended without WebKit dispatching pagehide in this frame.
export function cancelPendingTaps(win: Window): void {
  const tracks = installed.get(win);
  if (!tracks?.size) return;
  for (const pointerId of [...tracks.keys()]) {
    win.document.dispatchEvent(new PointerEvent('pointercancel', {pointerId, bubbles: true}));
  }
}

// Three fingers together (panel/three-fingers.ts): what each finger had started is called off, not finished.
let handed = false;

/** Calls off everything the fingers on the glass have started; nothing new starts until releaseTouches(). */
export function holdTouches(win: Window): void {
  handed = true;
  const pointers = [...installed.get(win)?.keys() ?? []];
  cancelPendingTaps(win);
  // React Aria's slider track lets go of a finger that has not moved only when it lifts (never on a cancellation).
  for (const pointerId of pointers) win.dispatchEvent(new PointerEvent('pointerup', {pointerId}));
}

export function releaseTouches(): void {
  handed = false;
}

/** The fingers on the glass are one hand's gesture: a level they moved goes back to where it was (Slider.tsx). */
export const touchesHeld = () => handed;

/** Starts following pointers in this window (the kit's pressables call it on mount; it is idempotent). */
export function installTapGuard(win?: Window): void {
  const target = win ?? (typeof window === 'undefined' ? null : window);
  if (target) install(target);
}

/** The pointer that just lifted was dragged, not tapped. */
export function wasDrag(): boolean {
  return !!last && last.far && performance.now() - last.at < RELEASE_MS;
}

/** Wraps a press handler so a drag's release never runs it (keyboard and assistive presses always do). */
export function tapOnly<A extends unknown[]>(handler: (...args: A) => void): (...args: A) => void;
export function tapOnly<A extends unknown[]>(handler: ((...args: A) => void) | undefined):
  ((...args: A) => void) | undefined;
export function tapOnly<A extends unknown[]>(handler: ((...args: A) => void) | undefined):
  ((...args: A) => void) | undefined {
  if (!handler) return undefined;
  return (...args: A) => {
    if (wasDrag()) return;
    handler(...args);
  };
}

/** For tests: forget the last release. */
export function resetTapGuard(): void {
  last = null;
  if (typeof window !== 'undefined') installed.get(window)?.clear();
}

installTapGuard();

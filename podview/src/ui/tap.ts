// A press is a tap, never the end of a drag, and inside a list it looks like one only once it is one (iOS: a
// UIScrollView delays its content's touches): the kit's press look waits PRESS_DELAY_MS inside a ScrollArea
// (styles/app.css), a move past the slop takes the look away at once (data-pv-moved on the pressed control), and a
// quick tap that lifted before the look showed still gets it, once, as it lifts. React Aria fires a press (and a label toggles its checkbox) when the
// finger lifts over the control it went down on, however far it travelled in between; on the wall a horizontal drag
// that starts on a lamp row (a swipe back, a scroll that the browser did not take) must never switch the lamp.
// One listener per window follows each pointer from down to up; `wasDrag()` says whether the pointer that just
// lifted moved further than a tap's slop. The kit's presses ask it before they act (`tapOnly`).

// How far (px) a finger may wander and still tap: Apple's own tap slop is about 10 pt.
export const TAP_SLOP = 10;
// A release this old no longer explains a press (a keyboard or assistive-technology press after a drag).
const RELEASE_MS = 600;

// iOS shows a press inside a scroller after ~100 ms at rest (owner, 27 Nov: »≈ 80–100 ms«).
export const PRESS_DELAY_MS = 100;

interface Track {
  x: number;
  y: number;
  far: boolean;
  at: number;
  /** The pressable control under the finger, when it sits in a ScrollArea. */
  control: HTMLElement | null;
}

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

const tracks = new Map<number, Track>();
let last: {far: boolean; at: number} | null = null;
const installed = new WeakSet<Window>();

function install(win: Window) {
  if (installed.has(win)) return;
  installed.add(win);
  const options = {capture: true, passive: true};
  win.addEventListener('pointerdown', event => {
    tracks.set(event.pointerId, {x: event.clientX, y: event.clientY, far: false, at: performance.now(),
      control: scrollControl(event.target)});
  }, options);
  win.addEventListener('pointermove', event => {
    const track = tracks.get(event.pointerId);
    if (track && !track.far && Math.hypot(event.clientX - track.x, event.clientY - track.y) > TAP_SLOP) {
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
    const far = track.far || Math.hypot(event.clientX - track.x, event.clientY - track.y) > TAP_SLOP;
    const cancelled = event.type === 'pointercancel';
    last = {far: cancelled || far, at: performance.now()};
    if (!cancelled && !far && track.control && performance.now() - track.at < PRESS_DELAY_MS &&
      !track.control.matches('[data-disabled],:disabled')) flash(track.control);
  };
  win.addEventListener('pointerup', end, options);
  win.addEventListener('pointercancel', end, options);
}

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
  tracks.clear();
}

installTapGuard();

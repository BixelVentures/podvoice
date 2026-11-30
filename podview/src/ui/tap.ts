// A press is a tap, never the end of a drag, and inside a list it looks like one only once it is one (iOS: a
// UIScrollView that can scroll delays its content's touches): the kit's press look waits PRESS_DELAY_MS inside a
// ScrollArea that can scroll (data-pv-scrollable, styles/app.css), a move past the slop takes the look away at once
// (data-pv-moved on the pressed control), and a quick tap that lifted before the look showed gets it as it lifts, as
// iOS does: pressed at once and fading out (one way, 200 ms), never a dip after the lift.
// React Aria fires a press (and a label toggles its checkbox) when the finger lifts over the control it went down on,
// however far it travelled in between; on the wall a horizontal drag that starts on a lamp row (a swipe back, a
// scroll that the browser did not take) must never switch the lamp. And a touch that lands on a list still moving
// (within MOMENTUM_MS of its last scroll) stops the list: as on iOS it is a drag, never a tap on the row under it.
// One listener per window follows each pointer from down to up; `wasDrag()` says whether the pointer that just
// lifted moved further than a tap's slop or caught a scroll. The kit's presses ask it before they act (`tapOnly`).

// How far (px) a finger may wander and still tap: Apple's own tap slop is about 10 pt.
export const TAP_SLOP = 10;
// A release this old no longer explains a press (a keyboard or assistive-technology press after a drag).
const RELEASE_MS = 600;

// iOS shows a press inside a scroller after ~100 ms at rest (owner, 27 Nov: »≈ 80–100 ms«).
export const PRESS_DELAY_MS = 100;
// A touch this soon (ms) after a scroller under it last scrolled caught it in flight: a drag, never a tap.
export const MOMENTUM_MS = 100;
// A list coasts this long (ms) at most after the finger that threw it lifted: only a scroll of the list that finger
// dragged, in that window (or under the finger still dragging), is momentum. A scroll the page makes itself (a
// control scrolled into view, a screen's reset) never is.
export const COAST_MS = 3000;
// The quick tap's press look fades out over this long (ms), from pressed to rest (DUR.release in review-interaction).
export const RELEASE_FADE_MS = 200;

interface Track {
  x: number;
  y: number;
  far: boolean;
  at: number;
  /** The pressable control under the finger. */
  control: HTMLElement | null;
  /** Its press look waits PRESS_DELAY_MS (it sits in a scroller that can scroll). */
  delayed: boolean;
  /** Where the finger went down. */
  start: Element | null;
}

const PRESSABLE = '[data-react-aria-pressable],[role=switch],button';

/** The pressable control under the finger. */
function pressedControl(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>(PRESSABLE) : null;
}

// When each scroller last scrolled (a finger's scroll or its momentum).
let scrolled = new WeakMap<Element, number>();
// The last drag (a pointer past the slop, or one the browser took for its scroll): where it began and when it lifted.
let lastDrag: {start: Element; at: number} | null = null;

/** The scroller `node` moves under a drag that began at `start`. */
const drags = (node: Element, start: Element | null) => !!start && node.contains(start);

/** A scroller around `target` scrolled less than MOMENTUM_MS ago: the touch catches it in flight. */
function catchesScroll(target: EventTarget | null, now: number): boolean {
  let node = target instanceof Element ? target.closest('[data-pv-scroll]') : null;
  while (node) {
    const at = scrolled.get(node);
    if (at !== undefined && now - at < MOMENTUM_MS) return true;
    node = node.parentElement?.closest('[data-pv-scroll]') ?? null;
  }
  return false;
}

// The press look a quick tap missed (it lifted before PRESS_DELAY_MS): it starts pressed as the finger lifts and
// fades out to rest, one way (iOS's highlight on a quick tap), on the compositor.
function flash(control: HTMLElement) {
  if (typeof control.animate !== 'function') return;
  const win = control.ownerDocument.defaultView;
  if (win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  control.animate([{scale: '.97', filter: 'brightness(.92)'}, {scale: '1', filter: 'brightness(1)'}],
    {duration: RELEASE_FADE_MS, easing: 'cubic-bezier(.2,0,0,1)'});
}

const tracks = new Map<number, Track>();
let last: {far: boolean; at: number} | null = null;
const installed = new WeakSet<Window>();

function install(win: Window) {
  if (installed.has(win)) return;
  installed.add(win);
  const options = {capture: true, passive: true};
  // Scroll events do not bubble: one capturing listener sees every scroller's.
  win.addEventListener('scroll', event => {
    const now = performance.now();
    const node = event.target;
    if (!(node instanceof Element)) return;
    const thrown = [...tracks.values()].some(track => track.far && drags(node, track.start)) ||
      (!!lastDrag && now - lastDrag.at < COAST_MS && drags(node, lastDrag.start));
    if (thrown) scrolled.set(node, now);
  }, options);
  win.addEventListener('pointerdown', event => {
    const now = performance.now();
    const caught = catchesScroll(event.target, now);
    const control = pressedControl(event.target);
    // A touch that stops a list in flight is a drag from its first moment: no look, no press.
    if (caught) control?.setAttribute('data-pv-moved', '');
    tracks.set(event.pointerId, {x: event.clientX, y: event.clientY, far: caught, at: now, control,
      delayed: !!control?.closest('[data-pv-scrollable]'),
      start: event.target instanceof Element ? event.target : null});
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
    if ((cancelled || far) && track.start) lastDrag = {start: track.start, at: last.at};
    if (!cancelled && !far && track.control && track.delayed && performance.now() - track.at < PRESS_DELAY_MS &&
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
  scrolled = new WeakMap();
  lastDrag = null;
}

installTapGuard();

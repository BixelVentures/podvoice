// A key that is held until it is full (the owner, 23 Dec: »Vælg hold inde for Tesla«): what a finger must do, and what
// gives it up. It follows ONE finger from down to up. A finger that lets go early, slides away, is joined by another,
// lies flat (a palm), or is taken by the system gives up, and nothing happens.
//
// The fill is counted in drawn frames, never in wall time: a page that stood still counts one short frame, and it must
// have run steadily for STEADY_MS before the key can be full. So a finger that lifted while the page stood still is
// always heard first. How long it was down is read from the events' own times, not from when they were handled.

export const KEY_HOLD_MS = 1200;
// How far (px) a finger that holds may drift.
export const HOLD_STILL_PX = 24;
// The contact (px across) of a palm; a fingertip is 20 to 60.
export const HOLD_PALM_PX = 80;
// A press shorter than this is a tap: the key says what to do.
export const HOLD_TAP_MS = 350;
const STEADY_MS = 100;
// The fill waits here until what it is for may be sent.
const WAIT_SHARE = 0.94;

export type HoldEnd = 'tap' | 'released' | 'moved' | 'hand' | 'stopped';

export interface HoldRun {
  /** Whether the key may become full (the integration has answered). */
  ready: () => boolean;
  /** How full it is, 0 to 1, once per frame. */
  fill: (share: number) => void;
  full: () => void;
  gaveUp: (why: HoldEnd) => void;
}

const wide = (event: PointerEvent) => event.pointerType === 'touch' &&
  Math.max(event.width, event.height) > HOLD_PALM_PX;

/** A press by VoiceOver or another assistive technology (React Aria's own rule: a contact without a size). */
export const assistivePointer = (event: PointerEvent) => event.width === 0 && event.height === 0;

/** Not one fingertip alone on the glass. */
export const isHand = (event: PointerEvent) => !event.isPrimary || wide(event);

// Something has come over the key (an alarm, a question): the finger is no longer on it.
function covered(key: HTMLElement): boolean {
  const {left, top, width, height} = key.getBoundingClientRect();
  const over = key.ownerDocument.elementFromPoint(left + width / 2, top + height / 2);
  return !!over && !key.contains(over);
}

/** Follows the finger that went down on `key`; the returned function gives it up. */
export function followHold(down: PointerEvent, key: HTMLElement, run: HoldRun): (why: HoldEnd) => void {
  const doc = key.ownerDocument;
  const heard = new AbortController();
  let share = 0;
  let steady = 0;
  let last = performance.now();
  let frame = 0;
  const end = () => {
    heard.abort();
    cancelAnimationFrame(frame);
  };
  const giveUp = (why: HoldEnd) => {
    if (heard.signal.aborted) return;
    end();
    run.gaveUp(why);
  };
  const step = (now: number) => {
    if (heard.signal.aborted) return;
    const gap = Math.max(0, now - last);
    last = now;
    steady = gap <= STEADY_MS ? steady + gap : 0;
    share = Math.min(run.ready() ? 1 : WAIT_SHARE, share + Math.min(gap, STEADY_MS) / KEY_HOLD_MS);
    run.fill(share);
    if (share < 1 || steady < STEADY_MS) {
      frame = requestAnimationFrame(step);
    } else if (covered(key)) {
      giveUp('stopped');
    } else {
      end();
      run.full();
    }
  };
  // On the window, on the way down: tap.ts's own cancellations (an interrupted page, three fingers) are heard too.
  const on = (target: EventTarget, type: string, handler: (event: Event) => void) => {
    target.addEventListener(type, handler, {capture: true, passive: true, signal: heard.signal});
  };
  const own = (type: string, handler: (event: PointerEvent) => void) => {
    on(window, type, event => {
      if ((event as PointerEvent).pointerId === down.pointerId) handler(event as PointerEvent);
    });
  };
  on(window, 'pointerdown', event => {
    if (event !== down) giveUp('hand');
  });
  own('pointermove', event => {
    if (event.pointerType === 'mouse' && !event.buttons) giveUp('released');
    else if (wide(event)) giveUp('hand');
    else if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > HOLD_STILL_PX) giveUp('moved');
  });
  own('pointerup', event => {
    giveUp(event.timeStamp - down.timeStamp < HOLD_TAP_MS ? 'tap' : 'released');
  });
  own('pointercancel', () => {
    giveUp('stopped');
  });
  // The page's own; the key that had focus until now also blurs, and the window hears it.
  on(window, 'blur', event => {
    if (event.target === window) giveUp('stopped');
  });
  on(window, 'pagehide', () => {
    giveUp('stopped');
  });
  on(doc, 'visibilitychange', () => {
    giveUp('stopped');
  });
  frame = requestAnimationFrame(step);
  return giveUp;
}

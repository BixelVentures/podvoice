// A key's hold as the eye sees it (key-hold.ts has the rules): under the finger the key turns light and grows a ring
// outside itself, which a fingertip never covers, and the dark fills it from the left; full, it is done and the finger
// may let go. Let go early, the dark runs out again. A short tap says »Hold nede«. Reduced motion: the fill comes in
// six steps and nothing grows.
import {useEffect, useRef, useState} from 'react';
import type {PointerEvent as ReactPointerEvent, ReactNode} from 'react';
import {animate, motion, useMotionValue, useReducedMotion, useTransform} from 'motion/react';
import type {MotionValue} from 'motion/react';
import {TRANSITION} from '../lib/motion/tokens';
import {assistivePointer, followHold, isHand} from './key-hold';
import type {HoldEnd} from './key-hold';

export const HOLD_HINT = 'Hold nede';
export const HAND_HINT = 'Brug én finger';
const HINT_MS = 1800;
const REDUCED_STEPS = 6;

/** The held key's look, over its own: only the growing is a transition (the press look's delay in a list never holds
 *  the light and the ring back). */
export const KEY_HELD = 'bg-pv-surface text-pv-ink '
  + 'shadow-[inset_0_0_0_2px_var(--color-pv-ink),0_0_0_6px_rgb(var(--pv-rgb)/.12)] '
  + 'transition-[transform] duration-200 data-[pressed]:scale-100 data-[pressed]:brightness-100 '
  + 'motion-safe:[transform:scale(1.05)]';

export interface KeyHoldStep {
  /** Whether what the key does may be sent now; until then it does not get full. */
  ready: () => boolean;
  /** Full: once. */
  full: () => void;
  /** The finger gave up. */
  gaveUp: () => void;
}

export interface KeyHold {
  /** On an element around the key (React Aria keeps the press itself to itself). */
  onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => void;
  held: boolean;
  fill: MotionValue<number>;
  hint: string | null;
  /** The press that just ended began as a hold: its release presses nothing, whatever the key says by then. */
  tookPress: () => boolean;
}

/**
 * A key that is held. `begin`: a finger went down on it (null: nothing to hold now). `what` names what the key does: a
 * key that comes to mean something else under the finger gives the hold up.
 */
export function useKeyHold({holds, what, begin}: {holds: boolean; what: string; begin: () => KeyHoldStep | null}):
  KeyHold {
  const reduced = useReducedMotion() ?? false;
  const fill = useMotionValue(0);
  const [held, setHeld] = useState(false);
  const [hint, setHint] = useState<{text: string} | null>(null);
  const giveUp = useRef<((why: HoldEnd) => void) | null>(null);
  const draining = useRef<{stop: () => void} | null>(null);
  const took = useRef(false);
  useEffect(() => () => {
    giveUp.current?.('stopped');
  }, [what]);
  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => {
      setHint(null);
    }, HINT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [hint]);
  const drain = () => {
    if (reduced) fill.set(0);
    const run = animate(fill, 0, TRANSITION.fade);
    draining.current = run;
    void run.then(() => {
      if (draining.current === run) setHeld(false);
    });
  };
  const onPointerDownCapture = (event: ReactPointerEvent<HTMLElement>) => {
    took.current = holds;
    const key = (event.target as Element).closest('button');
    if (!holds || !key || event.button !== 0 || assistivePointer(event.nativeEvent)) return;
    if (isHand(event.nativeEvent)) {
      setHint({text: HAND_HINT});
      return;
    }
    const step = begin();
    if (!step) return;
    draining.current?.stop();
    draining.current = null;
    fill.set(0);
    setHint(null);
    setHeld(true);
    giveUp.current = followHold(event.nativeEvent, key, {
      ready: step.ready,
      fill: share => {
        fill.set(share);
      },
      full: () => {
        fill.set(0);
        setHeld(false);
        step.full();
      },
      gaveUp: why => {
        if (why === 'tap') setHint({text: HOLD_HINT});
        if (why === 'hand') setHint({text: HAND_HINT});
        drain();
        step.gaveUp();
      },
    });
  };
  return {onPointerDownCapture, held, fill, hint: hint?.text ?? null, tookPress: () => took.current};
}

/** The dark that fills a held key, with the key's own words on it. */
export function KeyFill({fill, children}: {fill: MotionValue<number>; children: ReactNode}) {
  const reduced = useReducedMotion() ?? false;
  const clipPath = useTransform(fill, share => {
    const shown = reduced ? Math.floor(share * REDUCED_STEPS + 0.001) / REDUCED_STEPS : share;
    return `inset(0 ${(100 - 100 * shown).toFixed(2)}% 0 0)`;
  });
  return (
    <motion.span className={'absolute inset-0 flex items-center justify-center gap-[inherit] rounded-[inherit] '
      + 'bg-pv-ink px-[inherit] text-pv-on-dark'} style={{clipPath}} data-key-fill="" aria-hidden="true">
      {children}
    </motion.span>
  );
}

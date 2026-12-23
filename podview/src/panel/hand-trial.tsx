// The way into the hidden try-out page »Håndstyring« (panel/hand/): a long press on the version line in Skærm og
// enhed. This is all of it that the rest of PodView carries; the page is its own chunk and is fetched when it opens.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {Suspense, useEffect, useRef} from 'react';
import {create} from 'zustand';
import {TRANSITION} from '../lib/motion/tokens';
import {IconKey, TAP_SLOP} from '../ui';
import {ScreenBoundary} from './boundary';
import {lazyScreen} from './lazy-screen';

export const HAND_HOLD_MS = 1000;

export const useHandTrial = create<{open: boolean}>(() => ({open: false}));

export const openHandTrial = () => { useHandTrial.setState({open: true}); };
export const closeHandTrial = () => { useHandTrial.setState({open: false}); };

// Not one of screen-chunks.ts's: the warm-up never fetches it.
const {Screen: HandTrial} = lazyScreen(() => import('./hand/HandTrial').then(module => module.HandTrial));

/** Handlers for an element that answers only a press held for HAND_HOLD_MS; a tap or a scroll does nothing. */
export function useSecretHold(onHold: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const from = useRef({x: 0, y: 0});
  const stop = () => { clearTimeout(timer.current); };
  useEffect(() => () => { clearTimeout(timer.current); }, []);
  return {
    onPointerDown: (event: {clientX: number; clientY: number}) => {
      stop();
      from.current = {x: event.clientX, y: event.clientY};
      timer.current = setTimeout(onHold, HAND_HOLD_MS);
    },
    onPointerMove: (event: {clientX: number; clientY: number}) => {
      if (Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) > TAP_SLOP) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onPointerLeave: stop,
  };
}

/** The page over everything but the evening's dusk, Ro and a timer's alarm. Its key out works before the chunk came. */
export function HandTrialHost() {
  const open = useHandTrial(state => state.open);
  const reduced = useReducedMotion() ?? false;
  return (
    <AnimatePresence>
      {open ? (
        <motion.div key="hand" role="dialog" aria-modal="true" aria-label="Håndstyring" tabIndex={-1}
          className="fixed inset-0 z-[700] flex flex-col overflow-hidden bg-pv-bg px-6 font-pv text-pv-ink outline-none"
          ref={node => { node?.focus(); }} onKeyDown={event => { if (event.key === 'Escape') closeHandTrial(); }}
          initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.fade}>
          <IconKey icon="close" aria-label="Luk" onPress={closeHandTrial}
            className="absolute top-[26px] left-6 z-10 bg-pv-surface" />
          <ScreenBoundary name="hand">
            <Suspense fallback={null}><HandTrial /></Suspense>
          </ScreenBoundary>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

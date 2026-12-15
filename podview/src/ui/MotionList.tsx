// The one way a list's rows come and go (owner, 30 Nov: »blødere … elegant«), first written for the robot's
// »Seneste hændelser« (EventList) and now the kit's: a row that arrives opens from height 0 while it fades in, a row
// that leaves fades and closes to 0, together with every other row leaving, on the smooth spring (SPRING.smooth,
// critically damped: no overshoot). The rows that stay are never animated themselves: the list's flow carries them,
// so they move as one block, and nothing is measured again or reflows when the move ends (no popLayout, no layout
// ids). A row keeps its element while its key stays, so a row that changes role (a queue row that becomes the one
// playing) changes in place. Reduced motion: a fade, no height.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useRef} from 'react';
import type {ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';

/** The list's rows (each a MotionRow with its own key). `onSettled` follows the last leaving row's end. */
export function MotionList({children, onSettled}: {children: ReactNode; onSettled?: () => void}) {
  return (
    <AnimatePresence initial={false} {...(onSettled ? {onExitComplete: onSettled} : {})}>{children}</AnimatePresence>
  );
}

/** One row of a MotionList. It clips its content only while it opens or closes (a row's own ring, hairline or
 *  pressed look may reach past its box at rest). */
export function MotionRow({children, className, enter = true, ...data}: {
  children: ReactNode; className?: string; enter?: boolean;
} &
  Record<`data-${string}`, string | undefined>) {
  const reduced = useReducedMotion() ?? false;
  const node = useRef<HTMLDivElement>(null);
  const clip = (on: boolean) => {
    if (node.current) node.current.style.overflow = on ? 'hidden' : '';
  };
  return (
    <motion.div ref={node} {...data} className={className}
      initial={!enter ? false : reduced ? {opacity: 0} : {opacity: 0, height: 0}}
      animate={reduced ? {opacity: 1} : {opacity: 1, height: 'auto'}}
      exit={reduced ? {opacity: 0} : {opacity: 0, height: 0}}
      transition={reduced ? TRANSITION.reduced : {...TRANSITION.smooth, opacity: TRANSITION.fade}}
      onAnimationStart={() => {
        clip(true);
      }}
      onAnimationComplete={() => {
        clip(false);
      }}>
      {children}
    </motion.div>
  );
}

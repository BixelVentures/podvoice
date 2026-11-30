// A part that opens in place (FoldRow's panel, »Mere ▾«, a follow-up or a notice in a Svar card): its height springs
// from 0 to its measured height and back on the smooth spring, the opacity on the fade, clipped only while it moves,
// so what is under it follows softly instead of jumping (review-ui §16). Reduced motion: it fades at its height.
// Spread on a motion element inside AnimatePresence; its margins and padding belong to a child, so 0 is really 0.
import {TRANSITION} from '../lib/motion/tokens';

export function foldMotion(reduced: boolean) {
  const closed = reduced ? {opacity: 0} : {height: 0, opacity: 0, overflow: 'hidden' as const};
  return {
    initial: closed,
    animate: reduced ? {opacity: 1} : {height: 'auto', opacity: 1, transitionEnd: {overflow: 'visible' as const}},
    exit: closed,
    transition: reduced ? TRANSITION.reduced : {...TRANSITION.smooth, opacity: TRANSITION.fade},
  };
}

// The evening look (owner, 22 Dec): in Natskærm's hours the whole panel wears warm, dark colours, and is light again
// in the morning. One attribute on the page (data-evening) swaps the colour tokens' values (styles/evening.css).
// Colours are never animated across the page: a plain layer in the ground that comes fades in over it, the page
// changes under it, and the layer fades away. On the first paint, out of sight, under Ro and with reduced motion it
// changes at once.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useEffect, useLayoutEffect, useState} from 'react';
import {useDocumentVisible} from '../lib/hooks/clock';
import {TRANSITION} from '../lib/motion/tokens';
import {paintPanelHost} from './document';
import {darkHours, useMinute} from './Rest';
import {useScreenSettings} from './screen-settings';

// The layer's fade, each way.
export const DUSK_MS = 600;
// The two grounds: --color-pv-bg by evening (styles/evening.css) and by day (styles/tokens.css).
export const GROUND = {evening: '#1C1815', day: '#E9E7E2'};

export function Evening({covered}: {covered: boolean}) {
  const now = useMinute();
  // The hours may change under us (Skærm og enhed).
  const settings = useScreenSettings();
  const due = darkHours(now, settings);
  const [worn, setWorn] = useState(due);
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-evening', worn);
    paintPanelHost();
  }, [worn]);
  const visible = useDocumentVisible();
  const reduced = useReducedMotion() ?? false;
  const wait = visible && !covered && !reduced ? DUSK_MS : 0;
  useEffect(() => {
    if (worn === due) return;
    const timer = window.setTimeout(() => { setWorn(due); }, wait);
    return () => { window.clearTimeout(timer); };
  }, [due, worn, wait]);
  return (
    <AnimatePresence>
      {worn !== due && wait ? (
        <motion.i key="dusk" aria-hidden="true" data-dusk="" className="pointer-events-none fixed inset-0 z-[800] block"
          style={{backgroundColor: due ? GROUND.evening : GROUND.day}} initial={{opacity: 0}} animate={{opacity: 1}}
          exit={{opacity: 0}} transition={{...TRANSITION.fade, duration: DUSK_MS / 1000}} />
      ) : null}
    </AnimatePresence>
  );
}

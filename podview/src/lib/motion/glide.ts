// A part whose place changes because something beside it came, went or got other words: it is laid out in its new place
// at once and glides there on the compositor. Only `transform` moves; nothing is laid out along the way, and a page that
// stands still (the microphone opening) does not hold it back.
import {animate, useReducedMotion} from 'motion/react';
import {useLayoutEffect, useRef} from 'react';
import type {RefObject} from 'react';
import {TRANSITION} from './tokens';

/** Where a part is laid out from the page's left edge, whatever is moving it (or the screen around it) just now. */
export function place(node: HTMLElement) {
  let left = 0;
  for (let at: Element | null = node; at instanceof HTMLElement; at = at.offsetParent) left += at.offsetLeft;
  return left;
}

/** How far a running glide still has it from its place. */
function away(node: HTMLElement) {
  const {transform} = getComputedStyle(node);
  return transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
}

/** `part` glides to each new place. `by` is what the eye follows in it, when that is not its left edge. */
export function useGlide(part: RefObject<HTMLElement | null>, by: RefObject<HTMLElement | null> = part) {
  const reduced = useReducedMotion() ?? false;
  const was = useRef<{node: HTMLElement; left: number} | null>(null);
  const move = useRef<{stop: () => void} | null>(null);
  useLayoutEffect(() => {
    const node = part.current;
    const seen = by.current;
    if (!node || !seen) {
      was.current = null;
      return;
    }
    const left = place(seen);
    const from = was.current?.node === seen ? was.current.left : left;
    was.current = {node: seen, left};
    if (from === left || reduced) return;
    const start = from - left + away(node);
    move.current?.stop();
    move.current = animate(node, {transform: [`translateX(${String(start)}px)`, 'translateX(0px)']}, TRANSITION.nav);
  });
  useLayoutEffect(() => () => { move.current?.stop(); }, []);
}

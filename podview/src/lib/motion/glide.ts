// A part whose place changes because something beside it came, went or got other words: it is laid out in its new place
// at once and glides there on the compositor. Only `transform` moves; nothing is laid out along the way, and a page that
// stands still (the microphone opening) does not hold it back.
import {animate, useReducedMotion} from 'motion/react';
import {Component, useLayoutEffect, useRef} from 'react';
import type {RefObject} from 'react';
import {TRANSITION} from './tokens';

/** Where a part is laid out from the page's left (or top) edge, whatever is moving it or the screen around it. */
function place(node: HTMLElement, edge: 'offsetLeft' | 'offsetTop' = 'offsetLeft') {
  let from = 0;
  for (let at: Element | null = node; at instanceof HTMLElement; at = at.offsetParent) from += at[edge];
  return from;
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

interface Stood {left: number; top: number; width: number; height: number}

/** A part on its way out is `absolute` (its class, so that all that leave together have left the layout before any of
 *  them is placed) and stays exactly where it stood, in its own size, while it fades.
 *  Read just before the page changes (the one place React lets it be read); a page at rest costs nothing. It is
 *  motion's popLayout without the stylesheet that one injects. */
export class Stays extends Component<{part: RefObject<HTMLElement | null>; present: boolean}> {
  override getSnapshotBeforeUpdate(before: {present: boolean}): Stood | null {
    const node = this.props.part.current;
    if (!node || !before.present || this.props.present) return null;
    return {left: place(node), top: place(node, 'offsetTop'), width: node.offsetWidth, height: node.offsetHeight};
  }

  override componentDidUpdate(before: {present: boolean}, _: unknown, stood: Stood | null) {
    const node = this.props.part.current;
    if (!node) return;
    if (stood) {
      const within = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
      Object.assign(node.style, {
        left: `${String(stood.left - (within ? place(within) : 0))}px`,
        top: `${String(stood.top - (within ? place(within, 'offsetTop') : 0))}px`,
        width: `${String(stood.width)}px`,
        height: `${String(stood.height)}px`,
      });
    } else if (this.props.present && !before.present) {
      Object.assign(node.style, {left: '', top: '', width: '', height: ''});
    }
  }

  override render() {
    return null;
  }
}

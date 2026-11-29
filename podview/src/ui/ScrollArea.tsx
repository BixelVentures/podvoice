// The kit's one scroller (owner, 27 Nov: »one kit ScrollArea for every vertical and horizontal list«), as the old
// wall page scrolled:
// - native momentum inside the area; the area never hands an overscroll on (overscroll-behavior: contain), and the
//   stage itself never moves (scroll-guard.ts: no rubber band and no pull-to-refresh outside a list);
// - its edges fade where there is more to see (data-edge: »start«, »end«), never where the content ends; a list
//   that does not overflow has no fade at all;
// - the indicator is the platform's own, at the area's own edge (never hidden, never under the player);
// - a press inside it waits ~100 ms before it shows, and a move past the tap slop or a scroll cancels it (tap.ts);
// - `snap` where the design snaps (hours, shelves).
// The edges are written straight to the DOM when they change (one attribute), so a scroll never re-renders React.
// A horizontal list fades with a mask (a short strip; the mask only changes at an edge); a screen fades with
// ScrollFades, two sticky gradients in the page's colour that cost no frame.
import {motion} from 'motion/react';
import type {HTMLMotionProps} from 'motion/react';
import type {HTMLAttributes, ReactNode, Ref} from 'react';
import {useCallback, useEffect, useRef} from 'react';
import {cx} from './tv';

export type ScrollAxis = 'x' | 'y';

/** Which ends have more content past them: »start«, »end«, both (»start end«) or none (''). */
export function scrollEdge(position: number, viewport: number, content: number): string {
  const start = position > 1;
  const end = position + viewport < content - 1;
  return [start ? 'start' : '', end ? 'end' : ''].filter(Boolean).join(' ');
}

/** Follows a scroller's edges into its `data-edge` (and `onEdge`, e.g. the topbar's divider while scrolled). */
export function useScrollEdges(axis: ScrollAxis, onEdge?: (edge: string) => void) {
  const node = useRef<HTMLElement | null>(null);
  const report = useRef(onEdge);
  useEffect(() => {
    report.current = onEdge;
  });
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback((element: HTMLElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    node.current = element;
    if (!element) return;
    let frame = 0;
    let last: string | null = null;
    const read = () => {
      frame = 0;
      const edge = axis === 'y'
        ? scrollEdge(element.scrollTop, element.clientHeight, element.scrollHeight)
        : scrollEdge(Math.abs(element.scrollLeft), element.clientWidth, element.scrollWidth);
      if (edge === last) return;
      last = edge;
      element.dataset.edge = edge;
      report.current?.(edge);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    element.addEventListener('scroll', schedule, {passive: true});
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    sizes?.observe(element);
    for (const child of element.children) sizes?.observe(child);
    // New content (a list that grows) is a new size too.
    const added = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      for (const child of element.children) sizes?.observe(child);
      schedule();
    });
    added?.observe(element, {childList: true});
    cleanup.current = () => {
      element.removeEventListener('scroll', schedule);
      sizes?.disconnect();
      added?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [axis]);
}

// The fade's length along the axis: the old wall page's 48 px for a row, 24 for a vertical list.
const MASK: Record<ScrollAxis, string> = {
  x: 'data-[edge=end]:[mask-image:linear-gradient(90deg,#000_calc(100%-48px),transparent)] ' +
    'data-[edge=start]:[mask-image:linear-gradient(90deg,transparent,#000_48px)] ' +
    'data-[edge="start_end"]:[mask-image:linear-gradient(90deg,transparent,#000_48px,#000_calc(100%-48px),' +
    'transparent)]',
  y: 'data-[edge=end]:[mask-image:linear-gradient(#000_calc(100%-24px),transparent)] ' +
    'data-[edge=start]:[mask-image:linear-gradient(transparent,#000_24px)] ' +
    'data-[edge="start_end"]:[mask-image:linear-gradient(transparent,#000_24px,#000_calc(100%-24px),transparent)]',
};

/** The kit scroller's classes, for a scroller that must be another element (a motion.div with layoutScroll): it
 *  also needs `data-pv-scroll` and `useScrollEdges`. */
export function scrollClasses(axis: ScrollAxis, {snap = false, fade = true, bare = false} = {}) {
  return cx(
    // No touch-action here: it would be ANDed into every list inside (a screen's hours, its Cover Flow).
    axis === 'y' ? 'overflow-x-hidden overflow-y-auto overscroll-contain'
      : 'overflow-x-auto overflow-y-hidden overscroll-x-contain',
    snap && (axis === 'y' ? 'snap-y snap-mandatory' : 'snap-x snap-mandatory'),
    bare && '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
    fade && MASK[axis],
  );
}

export interface ScrollAreaProps extends HTMLAttributes<HTMLElement> {
  axis?: ScrollAxis;
  /** The element (a list is an ol/ul/dl). */
  as?: 'div' | 'ol' | 'ul' | 'dl';
  /** Snap item by item (the hours, the shelves); the items say where (`snap-start`). */
  snap?: boolean;
  /** The edges fade (default); false for a list whose design has its own edge. */
  fade?: boolean;
  /** The scroll indicator is hidden (a short row that snaps, as the canvas draws it). */
  bare?: boolean;
  onEdge?: (edge: string) => void;
  /** Its rows move with motion's layout animations (a list that grows at the top): the area is a motion element that
   *  measures its own scroll offset (layoutScroll), so a row glides from where it stood even while scrolled. Always a
   *  div. */
  layoutScroll?: boolean;
  ref?: Ref<HTMLElement>;
  children?: ReactNode;
}

/** Hands an element to a ref of either kind (the kit's scrollers take a caller's ref beside their own). */
export function assignRef<T>(ref: Ref<T> | undefined, element: T | null) {
  if (typeof ref === 'function') ref(element);
  else if (ref) ref.current = element;
}

export function ScrollArea({axis = 'y', as: Element = 'div', snap = false, fade = true, bare = false, onEdge,
  layoutScroll = false, className, ref, children, ...props}: ScrollAreaProps) {
  const edges = useScrollEdges(axis, onEdge);
  const both = useCallback((element: HTMLElement | null) => {
    edges(element);
    assignRef(ref, element);
  }, [edges, ref]);
  if (layoutScroll) {
    // A motion div (React's and motion's event props differ in type only).
    return (
      <motion.div {...(props as unknown as HTMLMotionProps<'div'>)} ref={both} layoutScroll data-pv-scroll={axis}
        className={cx(scrollClasses(axis, {snap, fade, bare}), className)}>
        {children}
      </motion.div>
    );
  }
  return (
    <Element {...props} ref={both} data-pv-scroll={axis}
      className={cx(scrollClasses(axis, {snap, fade, bare}), className)}>
      {children}
    </Element>
  );
}

/** A screen's fades (stack.tsx): sticky strips in the page's colour at the top and bottom of its scroller, shown
 *  where there is more to see. They go first and last in the scroller; they take no space and no tap. */
export function ScrollFades({at}: {at: 'start' | 'end'}) {
  return (
    <div aria-hidden="true" className={cx('pointer-events-none sticky z-[5] h-0 shrink-0',
      at === 'start' ? 'top-0' : 'bottom-0')}>
      <i className={cx('absolute inset-x-0 block h-6 opacity-0 transition-opacity duration-(--duration-pv-tap)',
        at === 'start'
          ? 'top-0 bg-linear-to-b from-pv-bg group-data-[edge~=start]/scroll:opacity-100'
          : 'bottom-0 bg-linear-to-t from-pv-bg group-data-[edge~=end]/scroll:opacity-100')} />
    </div>
  );
}

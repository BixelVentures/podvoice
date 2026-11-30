// The kit's one scroller (owner, 27 Nov: »one kit ScrollArea for every vertical and horizontal list«), as the old
// wall page scrolled:
// - native momentum inside the area; the area never hands an overscroll on (overscroll-behavior: contain), and the
//   stage itself never moves (scroll-guard.ts: no rubber band and no pull-to-refresh outside a list);
// - its edges fade where there is more to see (data-edge: »start«, »end«), never where the content ends; a list
//   that does not overflow has no fade at all;
// - the indicator is the platform's own, in its own lane (owner, 29 Nov: it never runs into the content): a vertical
//   area reaches SCROLL_GUTTER past its content's right edge (a negative margin and the same padding, so the content
//   keeps its width) and the indicator runs there, never over text, a card or a control;
// - a press inside it waits ~100 ms before it shows, and a move past the tap slop or a scroll cancels it (tap.ts);
// - `snap` where the design snaps (hours, shelves).
// The edges are written straight to the DOM when they change (one attribute), so a scroll never re-renders React.
// A horizontal list fades with a mask (a short strip; the mask only changes at an edge) on a frame that does not
// scroll: WebKit drops a mask on the scroller itself while a finger drags it (owner, 30 Nov: both fades went while
// a shelf was dragged), so the fades follow the scroll position only, never a touch. A screen fades with
// ScrollFades, two sticky gradients in the page's colour that cost no frame.
import {motion} from 'motion/react';
import type {HTMLMotionProps} from 'motion/react';
import type {HTMLAttributes, ReactNode, Ref} from 'react';
import {useCallback, useEffect, useRef} from 'react';
import {cx} from './tv';

export type ScrollAxis = 'x' | 'y';

/** The scroll indicator's lane (px) right of a vertical list's content (`gutter`; a screen's scroller, stack.tsx). */
export const SCROLL_GUTTER = 12;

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
      // A horizontal list's fade frame (ScrollArea) shows the same edges.
      const fadeFrame = element.parentElement;
      if (fadeFrame?.dataset.pvFade !== undefined) fadeFrame.dataset.edge = edge;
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
    // One unbroken string: Tailwind finds a class only whole (split, the middle of a row had no fade at all).
    'data-[edge="start_end"]:[mask-image:linear-gradient(90deg,#0000,#000_48px,#000_calc(100%-48px),#0000)]',
  y: 'data-[edge=end]:[mask-image:linear-gradient(#000_calc(100%-24px),transparent)] ' +
    'data-[edge=start]:[mask-image:linear-gradient(transparent,#000_24px)] ' +
    'data-[edge="start_end"]:[mask-image:linear-gradient(transparent,#000_24px,#000_calc(100%-24px),transparent)]',
};

/** The kit scroller's classes, for a scroller that must be another element (a motion.div with layoutScroll): it
 *  also needs `data-pv-scroll` and `useScrollEdges`. */
export function scrollClasses(axis: ScrollAxis, {snap = false, fade = true, bare = false, gutter}: {snap?: boolean;
  fade?: boolean; bare?: boolean; gutter?: boolean} = {}) {
  const lane = gutter ?? (axis === 'y' && !bare);
  return cx(
    // No touch-action here: it would be ANDed into every list inside (a screen's hours, its Cover Flow).
    axis === 'y' ? 'overflow-x-hidden overflow-y-auto overscroll-contain'
      : 'overflow-x-auto overflow-y-hidden overscroll-x-contain',
    snap && (axis === 'y' ? 'snap-y snap-mandatory' : 'snap-x snap-mandatory'),
    bare && '[scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
    // The indicator's lane: the area reaches 12 px (SCROLL_GUTTER) past its slot and pads its content back in.
    lane && '-mr-3 pr-3',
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
  /** A horizontal list's fade frame (the element that carries the mask and does not scroll): its place in the
   *  layout (margins, `mt-auto`), so the fade reaches where the row does. */
  frameClassName?: string;
  /** The scroll indicator is hidden (a short row that snaps, as the canvas draws it). */
  bare?: boolean;
  /** A vertical area's indicator runs in its own 12 px lane right of the content (default); false where the area's
   *  own padding already keeps it clear (a padded card that scrolls inside itself). */
  gutter?: boolean;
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

export function ScrollArea({axis = 'y', as: Element = 'div', snap = false, fade = true, bare = false,
  gutter = axis === 'y' && !bare, onEdge, layoutScroll = false, frameClassName, className, ref, children, ...props}:
  ScrollAreaProps) {
  const edges = useScrollEdges(axis, onEdge);
  const both = useCallback((element: HTMLElement | null) => {
    edges(element);
    assignRef(ref, element);
  }, [edges, ref]);
  if (layoutScroll) {
    // A motion div (React's and motion's event props differ in type only).
    return (
      <motion.div {...(props as unknown as HTMLMotionProps<'div'>)} ref={both} layoutScroll data-pv-scroll={axis}
        className={cx(scrollClasses(axis, {snap, fade, bare, gutter}), className)}>
        {children}
      </motion.div>
    );
  }
  if (axis === 'x' && fade) {
    // The mask on a frame that does not scroll (see the head): the fades depend on the scroll position only.
    return (
      <div data-pv-fade="" className={cx('min-w-0', MASK.x, frameClassName)}>
        <Element {...props} ref={both} data-pv-scroll={axis}
          className={cx(scrollClasses(axis, {snap, fade: false, bare, gutter}), className)}>
          {children}
        </Element>
      </div>
    );
  }
  return (
    <Element {...props} ref={both} data-pv-scroll={axis}
      className={cx(scrollClasses(axis, {snap, fade, bare, gutter}), className)}>
      {children}
    </Element>
  );
}

/** A screen's fades (stack.tsx): sticky strips in the page's colour at the top and bottom of its scroller, shown
 *  where there is more to see. They go first and last in the scroller; they take no space and no tap. They span the
 *  content, not the indicator's lane. `divider` is the hairline at the very top while the screen is scrolled: the
 *  scroller starts at the topbar's foot, so it divides the bar from the content exactly there, as wide as the column
 *  (owner, 29 Nov); it fades in on the tap token and never moves. */
export function ScrollFades({at, divider = false}: {at: 'start' | 'end'; divider?: boolean}) {
  return (
    <div aria-hidden="true" className={cx('pointer-events-none sticky z-[5] mr-3 h-0 shrink-0',
      at === 'start' ? 'top-0' : 'bottom-0')}>
      {divider ? (
        <i className="absolute inset-x-0 top-0 z-[1] block h-px bg-pv-ink/10 opacity-0 transition-opacity
          duration-(--duration-pv-tap) group-data-[edge~=start]/scroll:opacity-100" data-scroll-divider="" />
      ) : null}
      <i className={cx('absolute inset-x-0 block h-6 opacity-0 transition-opacity duration-(--duration-pv-tap)',
        at === 'start'
          ? 'top-0 bg-linear-to-b from-pv-bg group-data-[edge~=start]/scroll:opacity-100'
          : 'bottom-0 bg-linear-to-t from-pv-bg group-data-[edge~=end]/scroll:opacity-100')} />
    </div>
  );
}

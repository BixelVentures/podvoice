// K-Notice, the kit's message line: fejl (red), handling (amber), info (grey) or ok (a confirmation, ✓), only in the
// product's own words. Full: a 72-px line; compact: one 40-px line inside a hero.
// NoticeSlot is its lifecycle: one at a time; it opens from 0 while it fades in (the content under it is pushed
// softly, on the smooth spring), closes the same way, and a new notice cross-fades over the old one in place. Fejl
// and handling cannot be closed (they stand while their state holds), info has its ×, and a confirmation goes by
// itself after 3 s.
import {animate, AnimatePresence, motion, useIsPresent, useMotionValue, useReducedMotion} from 'motion/react';
import {useEffect, useLayoutEffect, useRef} from 'react';
import type {ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {pressable, TapButton} from './Button';
import {Glyph} from './glyphs';
import {cx, tv} from './tv';

export type NoticeLevel = 'fejl' | 'handling' | 'info' | 'ok';

const notice = tv({
  slots: {
    box: 'flex items-center font-pv',
    mark: 'flex flex-none items-center justify-center rounded-full font-extrabold text-pv-on-danger',
  },
  variants: {
    level: {
      fejl: {box: 'bg-pv-danger-tint text-pv-notice-error-ink', mark: 'bg-pv-danger'},
      handling: {box: 'bg-pv-notice-action text-pv-notice-action-ink', mark: 'bg-pv-alert'},
      info: {box: 'bg-pv-notice-info text-pv-ink-2', mark: 'bg-pv-notice-info-icon'},
      ok: {box: 'bg-pv-notice-info text-pv-ink-2', mark: 'bg-pv-ok'},
    },
    compact: {
      true: {box: 'inline-flex h-10 max-w-full gap-2.5 rounded-xl pr-3.5 pl-2', mark: 'size-6 text-sm'},
      false: {box: 'min-h-[72px] w-full gap-4 rounded-[20px] px-5 py-3.5', mark: 'size-9 text-[19px]'},
    },
  },
});

export function Notice({level, title, text = '', compact = false, wrap = false, onClose, className}: {
  level: NoticeLevel;
  title: string;
  text?: string;
  compact?: boolean;
  /** Compact only: a narrow place, where a long sentence takes a second line (42 px) instead of being cut. */
  wrap?: boolean;
  /** Info only: the × that closes it. */
  onClose?: () => void;
  className?: string;
}) {
  const {box, mark} = notice({level, compact});
  const glyph = level === 'info' ? 'i' : level === 'ok' ? '✓' : '!';
  if (compact) {
    return (
      <div role="status" className={box({className: cx(wrap && 'h-auto min-h-10 py-px text-left', className)})}>
        <span className={mark()} aria-hidden="true">{glyph}</span>
        <span className={cx('text-[15px] leading-5', wrap ? 'line-clamp-2 min-w-0 text-balance break-words'
          : 'truncate')}><b className="font-extrabold">{title}</b>
          {text ? ` · ${text}` : ''}</span>
      </div>
    );
  }
  return (
    <div role="status" className={box({className})}>
      <span className={mark()} aria-hidden="true">{glyph}</span>
      <span className="flex min-w-0 flex-col">
        <span className="text-[17px] leading-[22px] font-extrabold">{title}</span>
        {text ? <span className="text-[15px] leading-5 font-medium">{text}</span> : null}
      </span>
      {level === 'info' && onClose ? (
        <TapButton aria-label="Luk besked" onPress={onClose}
          className={cx(pressable, 'ml-auto flex size-11 flex-none items-center justify-center rounded-pv-pill')}>
          <Glyph name="close" size={18} stroke={2.2} />
        </TapButton>
      ) : null}
    </div>
  );
}

export interface ShownNotice {
  /** A new id is a new event (an info closed before comes back with the next one). */
  id: string;
  level: NoticeLevel;
  title: string;
  text?: string;
}

const OK_MS = 3000;

export function NoticeSlot({notice: shown, compact = false, onClose, className}: {
  notice: ShownNotice | null;
  compact?: boolean;
  /** Info's × and a confirmation's own end. */
  onClose?: (id: string) => void;
  className?: string;
}) {
  const reduced = useReducedMotion() ?? false;
  useEffect(() => {
    if (shown?.level !== 'ok' || !onClose) return;
    const handle = setTimeout(() => {
      onClose(shown.id);
    }, OK_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [shown, onClose]);
  // K-Notice (»content pushed softly«): the slot opens from 0 to the notice's height while it fades in, and closes the
  // same way, on the smooth spring, so what is under it glides instead of jumping (compact too). A new notice in
  // place of another cross-fades over it in the same place, with no gap between them, while the slot's height glides
  // from the old one's to the new one's.
  return (
    <AnimatePresence initial={false}>
      {shown ? (
        <NoticeFrame key="slot" reduced={reduced} className={className}>
          <AnimatePresence initial={false}>
            <NoticeLayer key={shown.id} reduced={reduced}>
              <Notice level={shown.level} title={shown.title} compact={compact}
                {...(shown.text ? {text: shown.text} : {})}
                {...(shown.level === 'info' && onClose ? {onClose: () => {
                  onClose(shown.id);
                }} : {})} />
            </NoticeLayer>
          </AnimatePresence>
        </NoticeFrame>
      ) : null}
    </AnimatePresence>
  );
}

// The slot: its height follows the notice in it on the smooth spring (measured, so a taller notice in place of a
// shorter one glides too), from 0 when it arrives and back to 0 when it leaves. It clips only its own box.
function NoticeFrame({reduced, className, children}: {reduced: boolean; className?: string | undefined;
  children: ReactNode}) {
  const inner = useRef<HTMLDivElement>(null);
  const height = useMotionValue<number | 'auto'>(reduced ? 'auto' : 0);
  useLayoutEffect(() => {
    const node = inner.current;
    if (!node || reduced || typeof ResizeObserver === 'undefined') {
      height.set('auto');
      return;
    }
    let move: ReturnType<typeof animate> | null = null;
    const fit = () => {
      move?.stop();
      move = animate(height, node.offsetHeight, TRANSITION.smooth);
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(node);
    return () => {
      watch.disconnect();
      move?.stop();
    };
  }, [reduced, height]);
  return (
    <motion.div className={cx('overflow-hidden', className)} style={{height}}
      initial={{opacity: 0}} animate={{opacity: 1}} exit={reduced ? {opacity: 0} : {opacity: 0, height: 0}}
      transition={reduced ? TRANSITION.reduced : {...TRANSITION.smooth, opacity: TRANSITION.fade}}>
      <div ref={inner} className="relative grid">{children}</div>
    </motion.div>
  );
}

// One notice in the slot. Leaving, it steps out of the flow (over the new one, fading), so the slot takes the new
// one's height at once and glides there.
function NoticeLayer({reduced, children}: {reduced: boolean; children: ReactNode}) {
  const present = useIsPresent();
  return (
    <motion.div className={present ? 'col-start-1 row-start-1' : 'pointer-events-none absolute inset-x-0 top-0'}
      initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
      transition={reduced ? TRANSITION.reduced : TRANSITION.fade}>
      {children}
    </motion.div>
  );
}


// Musik-Koe, the player's »Nu og kø« (design canvas): the heading »Kø« (with a line only when the rows are missing
// or late; owner 30 Nov: no »20 numre · Køkkenalrum«), then one card of rows. The current song is just row 1 (no separate card, no »Næste«): bold dark ink with three moving
// bars (owner decision 25 Nov: no coral, coral is the timer's), or a pause mark while paused. A tapped row is pressed
// at once (grey surface, a small press) and shows a spinner in its number's place (its words stay) until the player
// confirms; only then does the caller reorder (nothing moves under the finger). No drag sorting, no handle (16 Nov). Presentational: every
// press is the caller's. A row is chosen by a tap only: scrolling the queue never starts a song (TapButton).
import {motion, useReducedMotion} from 'motion/react';
import type {ReactNode, Ref} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {Button, pressable, TapButton} from './Button';
import {CoverPlaceholder, useCover} from './Cover';
import {Glyph} from './glyphs';
import {cx} from './tv';

export type QueueMark = 'playing' | 'paused' | 'starting' | null;

export interface QueueCardProps {
  heading: string;
  /** Find musik already owns scrolling, including the last queue row. */
  embedded?: boolean;
  /** The line at the right of the heading: why there are no rows, or nothing. */
  meta?: ReactNode;
  /** Ready, loading (placeholders) or why the rows are missing (a status for assistive technology and tests). */
  status?: 'ready' | 'loading' | 'error' | 'quiet';
  busy?: boolean;
  /** A key at the right of the heading (Afspiller's »Find musik«, G7 ruling). */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** The queue's column: »Kø« and its line, then the card that holds the rows (it scrolls; the bottom fades). */
export function QueueCard({heading, meta = '', status = 'ready', busy = false, embedded = false,
  action, children, className}:
  QueueCardProps) {
  const id = embedded ? 'find-queue' : 'queue';
  return (
    <section className={cx('flex min-h-0 flex-col gap-4 font-pv text-pv-ink', className)}
      aria-labelledby={id + '-title'}>
      <div className={cx('flex shrink-0 justify-between gap-4', action ? 'h-11 items-center' : 'h-8 items-baseline',
        embedded && !meta && 'sr-only')}>
        <h2 id={id + '-title'} className={embedded ? 'sr-only' : 'text-2xl font-extrabold'}>{heading}</h2>
        <p id={id + '-meta'} className={cx('min-w-0 truncate text-[15px] text-pv-ink-3', action && 'ml-auto')}
          role="status">{meta}</p>
        {action}
      </div>
      <div className={cx('relative min-h-0 overflow-hidden rounded-[24px] bg-pv-surface', !embedded && 'flex-1')}>
        {/* A kit scroller (data-pv-scroll): a row shows its press only once the finger rests, as in every list. */}
        <div id={id} className={embedded ? 'px-5 py-2' : 'h-full overflow-y-auto overscroll-contain px-5 pt-2 pb-12'}
          role="group" aria-label={heading} aria-busy={busy} data-status={status}
          data-pv-scroll={embedded ? undefined : 'y'}>
          {children}
        </div>
        {!embedded ? <i className="pointer-events-none absolute inset-x-0 bottom-0 block h-12
          bg-[linear-gradient(180deg,rgba(247,246,243,0),var(--color-pv-surface))]" aria-hidden="true" /> : null}
      </div>
    </section>
  );
}

/** Three bars that move while the song plays (still with reduced motion, at their middle heights). */
export function QueueBars({still = false}: {still?: boolean}) {
  const reduced = (useReducedMotion() ?? false) || still;
  return (
    <span className="flex h-5 items-end gap-[3px]" aria-hidden="true" data-bars="">
      {[0, 0.2, 0.4].map((delay, index) => (
        <i key={delay} className={cx('block h-4 w-1 origin-bottom rounded-[2px] bg-pv-ink',
          !reduced && 'animate-pv-bars')}
          style={reduced ? {transform: `scaleY(${String(([9, 16, 12][index] ?? 9) / 16)})`}
            : {transform: 'scaleY(.3125)', animationDelay: `${String(delay)}s`}} />
      ))}
    </span>
  );
}

function Spinner() {
  const reduced = useReducedMotion() ?? false;
  return (
    <span className={cx('block size-5 rounded-full border-[2.5px] border-pv-ink/25 border-t-pv-ink',
      !reduced && 'animate-pv-spin')} aria-hidden="true" data-spinner="" />
  );
}

export interface QueueRowProps {
  /** The row's place in the list (1 is the current song). */
  index: number;
  title: string;
  artist: string;
  cover?: string | null;
  mark?: QueueMark;
  /** A short line in place of the artist (a choice that did not play: »Kunne ikke afspilles«). */
  note?: string | null;
  /** The row's accessible name (what a tap does). */
  label: string;
  isDisabled?: boolean;
  onPress?: () => void;
  options?: {label: string; onPress: () => void};
  ref?: Ref<HTMLButtonElement>;
  [data: `data-${string}`]: string | undefined;
}

export function QueueRow({index, title, artist, cover, mark = null, note = null, label, isDisabled = false, onPress,
  ref, options, ...data}: QueueRowProps) {
  const current = mark === 'playing' || mark === 'paused';
  const starting = mark === 'starting';
  const reduced = useReducedMotion() ?? false;
  const art = useCover(cover);
  const row = (
    <TapButton
      {...data}
      ref={ref}
      className={cx(pressable, 'grid h-[72px] grid-cols-[32px_56px_minmax(0,1fr)]',
        options ? '-ml-3 min-w-0 flex-1' : '-mx-3 w-[calc(100%+24px)]',
        'items-center gap-3.5 rounded-[14px] px-3 text-left data-[pressed]:bg-pv-surface-2',
        'data-[focus-visible]:outline-offset-0 data-[disabled]:opacity-100',
        index > 1 && 'shadow-[inset_0_1px_0_rgba(23,23,26,.07)]')}
      aria-label={label}
      {...(current ? {'aria-current': 'true' as const} : {})}
      data-mark={mark ?? 'none'}
      isDisabled={isDisabled}
      {...(onPress ? {onPress} : {})}
    >
      <span className="flex h-8 items-center justify-center">
        {mark === 'playing' ? <QueueBars /> : mark === 'paused' ? <Glyph name="pause" size={20} />
          : starting ? <Spinner /> : (
            <span className="font-pv-mono text-[15px] font-medium text-pv-ink-3">{index}</span>
          )}
      </span>
      <span className="relative size-14 overflow-hidden rounded-lg bg-pv-placeholder text-pv-grey">
        {art.src ? (
          <motion.img className="block size-14 object-cover" src={art.src} alt="" loading="lazy" decoding="async"
            draggable={false} initial={false} animate={{scale: starting ? 0.94 : 1}}
            transition={reduced ? TRANSITION.reduced : TRANSITION.quick} onError={art.onError} />
        ) : <CoverPlaceholder size={24} />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className={cx('truncate text-[17px]', current ? 'font-extrabold' : 'font-bold')}>{title}</span>
        {/* Starting, the row keeps its words: the pending mark in the number's place says it (owner, 30 Nov: no
            »Afspil« → »Starter…« → »Spiller« flash). */}
        <span className={cx('truncate text-[15px]', note && !starting ? 'text-pv-ink-2' : 'text-pv-ink-3')}>
          {starting ? artist : note ?? artist}</span>
      </span>
    </TapButton>
  );
  return (
    <>
      {row}
      {options ? <Button icon="options" variant="quiet" size={44} aria-label={options.label}
        aria-haspopup="dialog" data-queue-options="" onPress={options.onPress} /> : null}
    </>
  );
}

/** A row's place while the queue is read: the real row's size, pulsing softly, hidden from assistive technology. */
export function QueuePlaceholder({index}: {index: number}) {
  const reduced = useReducedMotion() ?? false;
  return (
    <div className={cx('-mx-3 grid h-[72px] grid-cols-[32px_56px_minmax(0,1fr)] items-center gap-3.5 px-3',
      index > 1 && 'shadow-[inset_0_1px_0_rgba(23,23,26,.07)]')} data-placeholder="true" aria-hidden="true">
      <span />
      <motion.span className="size-14 rounded-lg bg-pv-surface-2" initial={{opacity: 0.6}}
        {...(reduced ? {} : {animate: {opacity: [0.6, 1, 0.6]}, transition: TRANSITION.ambient()})} />
      <motion.span className="flex flex-col gap-2" initial={{opacity: 0.6}}
        {...(reduced ? {} : {animate: {opacity: [0.6, 1, 0.6]}, transition: TRANSITION.ambient()})}>
        <i className="block h-4 w-40 rounded bg-pv-surface-2" />
        <i className="block h-3.5 w-24 rounded bg-pv-surface-2" />
      </motion.span>
    </div>
  );
}

/** A line in the card instead of rows (empty queue, other account, error). */
export function QueueNote({children}: {children: ReactNode}) {
  return <p className="py-4 text-[17px] text-pv-ink-3" data-empty="true">{children}</p>;
}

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
import {MusicArtwork} from './Cover';
import {Glyph} from './glyphs';
import {cx} from './tv';

export type QueueMark = 'playing' | 'paused' | 'starting' | null;

export interface QueueCardProps {
  heading: string;
  /** The reason rows are missing or delayed, otherwise nothing. */
  meta?: ReactNode;
  /** Ready, loading (placeholders) or why the rows are missing (a status for assistive technology and tests). */
  status?: 'ready' | 'loading' | 'error' | 'quiet';
  busy?: boolean;
  children: ReactNode;
  className?: string;
}

/** Find musik owns scrolling and fades. Kø is the title in the top bar, never repeated above the rows. */
export function QueueCard({heading, meta = '', status = 'ready', busy = false, children, className}: QueueCardProps) {
  return (
    <section className={cx('flex min-h-0 flex-col gap-4 font-pv text-pv-ink', className)}
      aria-labelledby="queue-title">
      <h2 id="queue-title" className="sr-only">{heading}</h2>
      <p id="queue-meta" className={cx('h-8 min-w-0 truncate text-[15px] text-pv-ink-3', !meta && 'sr-only')}
        role="status">{meta}</p>
      <div className="relative min-h-0 overflow-hidden rounded-[24px] bg-pv-surface">
        <div id="queue" className="px-5 py-2" role="group" aria-label={heading} aria-busy={busy} data-status={status}>
          {children}
        </div>
      </div>
    </section>
  );
}

/** A room without a queue (nothing plays, or radio): what is so, what to do, and the key that does it. It stands in the
 * middle of the free page, never as an empty card (owner, 23 Dec). */
export function QueueEmpty({title, text, action}: {title: string; text: string; action: ReactNode}) {
  return (
    <section id="queue" className="flex flex-1 flex-col items-center justify-center gap-6 pb-16 text-center font-pv
      text-pv-ink" role="group" aria-label="Kø" data-status="quiet">
      <span className="grid size-24 place-items-center rounded-full bg-pv-surface text-pv-ink-3">
        <Glyph name="queue" size={40} />
      </span>
      <div className="grid justify-items-center gap-2">
        <p id="queue-meta" className="m-0 text-pv-title font-bold" role="status">{title}</p>
        <p className="m-0 max-w-[34ch] text-balance text-pv-body text-pv-ink-2">{text}</p>
      </div>
      {action}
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

export function QueueSpinner() {
  const reduced = useReducedMotion() ?? false;
  return (
    <span className={cx('block size-5 rounded-full border-[2.5px] border-pv-ink/25 border-t-pv-ink',
      !reduced && 'animate-pv-spin')} aria-hidden="true" data-spinner="" />
  );
}

// The line between two rows: straight and as wide as the list, not bent by the row's round corners. Beside a row stands
// its options key (44 px, 16 px from it), which the line passes over.
const LINE = 'before:absolute before:left-3 before:top-0 before:h-px before:bg-pv-ink/7';

export interface QueueRowProps {
  /** The row's place in the list (1 is the current song). */
  index: number;
  title: string;
  artist: string;
  cover?: string | null;
  mark?: QueueMark;
  /** Where the song comes from, quiet at the row's end. It takes only the room the title leaves, so the words never
   *  move when it arrives late; without room for a word of it, it is not shown. */
  from?: string;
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

export function QueueRow({index, title, artist, cover, mark = null, from = '', note = null, label,
  isDisabled = false, onPress, ref, options, ...data}: QueueRowProps) {
  const current = mark === 'playing' || mark === 'paused';
  const starting = mark === 'starting';
  const reduced = useReducedMotion() ?? false;
  const row = (
    <TapButton
      {...data}
      ref={ref}
      className={cx(pressable, 'grid h-[72px] grid-cols-[32px_56px_minmax(0,1fr)]',
        options ? '-ml-3 min-w-0 flex-1' : '-mx-3 w-[calc(100%+24px)]',
        'items-center gap-3.5 rounded-[14px] px-3 text-left data-[pressed]:bg-pv-surface-2',
        'data-[focus-visible]:outline-offset-0 data-[disabled]:opacity-100',
        'relative', index > 1 && [LINE, options ? 'before:-right-15' : 'before:right-3'])}
      aria-label={label}
      {...(current ? {'aria-current': 'true' as const} : {})}
      data-mark={mark ?? 'none'}
      isDisabled={isDisabled}
      {...(onPress ? {onPress} : {})}
    >
      <span className="flex h-8 items-center justify-center">
        {mark === 'playing' ? <QueueBars /> : mark === 'paused' ? <Glyph name="pause" size={20} />
          : starting ? <QueueSpinner /> : (
            <span className="text-[15px] font-medium text-pv-ink-3 tabular-nums">{index}</span>
          )}
      </span>
      <motion.span className="relative size-14 overflow-hidden rounded-lg bg-pv-placeholder"
        initial={false} animate={{scale: starting ? 0.94 : 1}}
        transition={reduced ? TRANSITION.reduced : TRANSITION.quick}>
        <MusicArtwork title={title} src={cover} />
      </motion.span>
      {/* One line of a wrapping row: what does not fit beside the words falls under it, out of sight. */}
      <span className={cx('flex h-14 min-w-0 flex-wrap content-start gap-x-pv-s2 overflow-hidden', from && '-mr-4')}>
        <span className={cx('flex h-full min-w-0 flex-auto flex-col justify-center',
          from ? 'max-w-[calc(100%-16px)]' : 'max-w-full')}>
          <span className={cx('truncate text-[17px]', current ? 'font-extrabold' : 'font-bold')}>{title}</span>
          {/* Starting, the row keeps its words: the pending mark in the number's place says it (owner, 30 Nov: no
              »Afspil« → »Starter…« → »Spiller« flash). */}
          <span className={cx('truncate text-[15px]', note && !starting ? 'text-pv-ink-2' : 'text-pv-ink-3')}>
            {starting ? artist : note ?? artist}</span>
        </span>
        {from ? (
          <span className="flex h-full max-w-[200px] flex-[1000_1_96px] items-center justify-end" data-from="">
            <span className="truncate text-[15px] text-pv-ink-3">{from}</span>
          </span>
        ) : null}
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
      'relative', index > 1 && [LINE, 'before:right-3'])} data-placeholder="true" aria-hidden="true">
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

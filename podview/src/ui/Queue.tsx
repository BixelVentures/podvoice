// Musik-Koe, »Før og nu« (owner, 23 Dec: »'nu spiller' skal ligesom stå øverst og så kan man så scrolle modsat og se
// afspilte«): one card of rows in the order they are heard. The songs heard before lie above, dimmed; the one that
// plays is marked in its place; what comes follows. No numbers and no word for where a song comes from. The heading
// »Kø« has a line only when the rows are missing or late (owner, 30 Nov). A tapped row is pressed at once and waits
// on its picture (its words stay) until the player confirms. No drag sorting, no handle (16 Nov). Presentational:
// every press is the caller's. A row is chosen by a tap only: scrolling the queue never starts a song (TapButton).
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

/** Every row is this tall, so the list knows where a row stands without measuring it. */
export const QUEUE_ROW = 80;

export interface QueueRowProps {
  title: string;
  artist: string;
  cover?: string | null;
  mark?: QueueMark;
  /** A song that was heard: it lies above the one that plays, dimmed. */
  heard?: boolean;
  /** The card's first row has no line above it, and nor has a row beside the song that plays. */
  line?: boolean;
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

/** One song. Its mark (the moving bars, a pause, the wait for a chosen song) stands on its picture, so the title has
 * the row to itself. The song that plays stands on a grey surface. */
export function QueueRow({title, artist, cover, mark = null, heard = false, line = true, note = null, label,
  isDisabled = false, onPress, ref, options, ...data}: QueueRowProps) {
  const current = mark === 'playing' || mark === 'paused';
  const starting = mark === 'starting';
  const reduced = useReducedMotion() ?? false;
  return (
    <div className={cx('relative -mx-3 flex h-20 items-center gap-2 rounded-[18px]', options && 'pr-3',
      current && 'bg-pv-surface-2',
      line && 'before:absolute before:inset-x-3 before:top-0 before:h-px before:bg-pv-ink/7')}>
      <TapButton
        {...data}
        ref={ref}
        className={cx(pressable, 'grid h-20 min-w-0 flex-1 grid-cols-[56px_minmax(0,1fr)] items-center gap-4',
          'rounded-[18px] px-3 text-left data-[pressed]:bg-pv-surface-2 data-[focus-visible]:outline-offset-0',
          'data-[disabled]:opacity-100')}
        aria-label={label}
        {...(current ? {'aria-current': 'true' as const} : {})}
        data-mark={mark ?? 'none'}
        isDisabled={isDisabled}
        {...(onPress ? {onPress} : {})}
      >
        <motion.span className="relative size-14 overflow-hidden rounded-lg bg-pv-placeholder"
          initial={false} animate={{scale: starting ? 0.94 : 1}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.quick}>
          <span className={cx('absolute inset-0', heard && !starting && 'opacity-45')}>
            <MusicArtwork title={title} src={cover} />
          </span>
          {mark ? (
            <span className="absolute inset-0 grid place-items-center bg-pv-surface/80">
              {mark === 'playing' ? <QueueBars /> : mark === 'paused' ? <Glyph name="pause" size={22} />
                : <QueueSpinner />}
            </span>
          ) : null}
        </motion.span>
        <span className="flex min-w-0 flex-col justify-center">
          <span className={cx('truncate text-pv-label font-bold', heard && !starting && 'text-pv-ink-3')}>{title}</span>
          {/* Starting, the row keeps its words: the pending mark on its picture says it (owner, 30 Nov: no »Afspil« →
              »Starter…« → »Spiller« flash). */}
          <span className={cx('truncate text-pv-body', note && !starting ? 'text-pv-ink-2' : 'text-pv-ink-3')}>
            {starting ? artist : note ?? artist}</span>
        </span>
      </TapButton>
      {options ? <Button icon="options" variant="quiet" size={44} aria-label={options.label}
        aria-haspopup="dialog" data-queue-options="" onPress={options.onPress} /> : null}
    </div>
  );
}

/** A row's place while the queue is read: the real row's size, pulsing softly, hidden from assistive technology. */
export function QueuePlaceholder({line = true}: {line?: boolean}) {
  const reduced = useReducedMotion() ?? false;
  return (
    <div className={cx('relative -mx-3 grid h-20 grid-cols-[56px_minmax(0,1fr)] items-center gap-4 px-3',
      line && 'before:absolute before:inset-x-3 before:top-0 before:h-px before:bg-pv-ink/7')}
      data-placeholder="true" aria-hidden="true">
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

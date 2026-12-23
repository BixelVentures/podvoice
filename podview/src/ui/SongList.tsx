// Songs that belong together (a playlist, an album, what was heard last, a search's songs) stand on one card with a
// thin line between them, as in Kø (owner, 23 Dec: separate cards read as separate songs, not as a list).
import type {ReactNode} from 'react';
import {pressable, TapButton} from './Button';
import {QueueBars, QueueSpinner} from './Queue';
import {ShelfCover} from './Shelf';
import {cx} from './tv';

export function SongList({label, columns = 1, children}: {label: string; columns?: 1 | 2; children: ReactNode}) {
  return (
    <div role="group" aria-label={label} className={cx('grid overflow-hidden rounded-[24px] bg-pv-surface px-2 py-2',
      '[&>*]:relative [&>*]:before:absolute [&>*]:before:inset-x-3 [&>*]:before:top-0 [&>*]:before:h-px',
      columns === 2 ? 'grid-cols-2 gap-x-2 [&>*:nth-child(n+3)]:before:bg-pv-ink/7'
        : '[&>*:nth-child(n+2)]:before:bg-pv-ink/7')}>
      {children}
    </div>
  );
}

export interface SongRowProps {
  title: string;
  /** The artist, or what it is. */
  line: string;
  cover: string | null;
  label: string;
  /** Its place in a list that has an order (a playlist, an album). Without it the marks stand on the cover. */
  index?: number;
  busy?: boolean;
  playing?: boolean;
  disabled?: boolean;
  /** A separately pressable key at the row's end. */
  action?: ReactNode;
  onPress: () => void;
}

export function SongRow({title, line, cover, label, index, busy = false, playing = false, disabled = false, action,
  onPress}: SongRowProps) {
  const mark = busy ? <QueueSpinner /> : playing ? <QueueBars /> : null;
  return (
    <div className="flex min-w-0 items-center pr-1">
      <TapButton
        className={cx(pressable, 'flex h-[72px] min-w-0 flex-1 items-center gap-3.5 rounded-[16px] px-3 text-left',
          'text-pv-ink data-[pressed]:bg-pv-surface-2 data-[focus-visible]:outline-offset-0')}
        aria-label={label}
        {...(playing ? {'aria-current': 'true' as const} : {})}
        data-busy={busy ? 'true' : undefined}
        data-playing={playing ? 'true' : undefined}
        isDisabled={disabled}
        onPress={onPress}
      >
        {index === undefined ? null : (
          <span className="flex w-8 flex-none justify-center text-[15px] font-medium text-pv-ink-3 tabular-nums">
            {mark ?? index}</span>
        )}
        <span className="relative flex-none overflow-hidden rounded-lg">
          <ShelfCover title={title} src={cover} size={64} className="!size-14" />
          {index === undefined && mark ? (
            <span className="absolute inset-0 grid place-items-center bg-pv-surface/80">{mark}</span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span lang="da" className={cx('line-clamp-2 text-[17px] leading-5 break-words hyphens-auto',
            playing ? 'font-extrabold' : 'font-bold')}>{title}</span>
          {line ? <span className="truncate text-[15px] leading-5 text-pv-ink-3">{line}</span> : null}
        </span>
      </TapButton>
      {action}
    </div>
  );
}

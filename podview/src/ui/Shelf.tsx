// Find musik B's pieces (design canvas »Find musik koncepter«, Hylder.dc.html): the quick-pick grid's tile (64 high,
// the cover square at the left, the title and one line), a shelf (its 22/800 title, the kit's »AI« tag when the AI
// chose it, one subtitle line, then one horizontal row of 136-px cover tiles that scrolls and snaps), the cover tile
// itself, the search's top result, and the 56-px search field above the shelves (PARITY decision 5) with its clear
// key. Presentational: the screen gives the items and presses.
import {motion, useReducedMotion} from 'motion/react';
import {useId, useRef, useState} from 'react';
import type {ReactNode, SyntheticEvent} from 'react';
import {Button as AriaButton, Input, SearchField} from 'react-aria-components';
import {TRANSITION} from '../lib/motion/tokens';
import {AiTag} from './AiTag';
import {Button, pressable} from './Button';
import {IconKey} from './Controls';
import {Glyph} from './glyphs';
import {QueueBars} from './Queue';
import {ScrollArea} from './ScrollArea';
import {tapOnly} from './tap';
import {cx} from './tv';

/** A cover that fades in (opacity only) once decoded; until then the tile's own surface shows. */
export function ShelfCover({src, size = 136, round = false, className}: {src: string | null; size?: 64 | 136;
  round?: boolean; className?: string}) {
  const [ready, setReady] = useState(false);
  const reduced = useReducedMotion();
  return (
    <span className={cx('relative block flex-none overflow-hidden bg-pv-surface-2 [transform:translateZ(0)]',
      size === 136 ? 'size-[136px]' : 'size-16', round ? 'rounded-full' : size === 136 ? 'rounded-[16px]' : '',
      className)}>
      {src ? (
        <motion.img
          className="pointer-events-none block size-full object-cover"
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          initial={false}
          animate={{opacity: ready ? 1 : 0}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.fade}
          onLoad={() => {
            setReady(true);
          }}
        />
      ) : (
        // No cover: a calm grey note on the tile's own surface (as the player's empty cover).
        <span className="flex size-full items-center justify-center text-pv-grey" aria-hidden="true">
          <Glyph name="disc" size={size === 136 ? 48 : 28} stroke={1.4} />
        </span>
      )}
    </span>
  );
}

export interface ShelfTileProps {
  title: string;
  line: string;
  cover: string | null;
  label: string;
  describedBy?: string | undefined;
  busy?: boolean;
  /** It plays now (the speaker confirmed the start): the queue's moving bars and »Spiller« (G7 #14). */
  playing?: boolean;
  disabled?: boolean;
  kind?: string;
  /** A round cover (an artist, as Hylder draws »Jeres kunstnere«). */
  round?: boolean;
  onPress: () => void;
}

// The playing mark on a tile: the queue's three bars in a white disc on the cover's corner.
function PlayingMark({size}: {size: 64 | 136}) {
  return (
    <span className={cx('absolute flex items-center justify-center rounded-full bg-pv-surface',
      'shadow-pv-lift', size === 136 ? 'right-2 bottom-2 size-9' : 'right-1 bottom-1 size-7')}
    data-playing-mark="">
      <span className={size === 136 ? '' : 'origin-center scale-[.8]'}><QueueBars /></span>
    </span>
  );
}

/** One 136-px cover with its title and one line; a start on its way dims the cover. */
export function ShelfTile({title, line, cover, label, describedBy, busy = false, playing = false,
  disabled = false, kind, round = false, onPress}: ShelfTileProps) {
  return (
    <AriaButton
      className={cx(pressable, 'group/tile flex w-[136px] flex-none snap-start flex-col gap-2 text-left text-pv-ink')}
      data-kind={kind}
      data-busy={busy ? 'true' : undefined}
      data-playing={playing ? 'true' : undefined}
      aria-label={label}
      {...(describedBy ? {'aria-describedby': describedBy} : {})}
      isDisabled={disabled}
      onPress={tapOnly(onPress)}
    >
      <span className="relative">
        <ShelfCover src={cover} round={round} className="group-data-[busy]/tile:opacity-60" />
        {playing ? <PlayingMark size={136} /> : null}
      </span>
      <strong className="truncate text-[16px] leading-[1.2] font-bold">{title}</strong>
      <span className={cx('-mt-1 truncate text-[14px] leading-[normal] text-pv-ink-3',
        playing && 'font-bold text-pv-ink')}>
        {playing ? 'Spiller' : line}
      </span>
    </AriaButton>
  );
}

/** A tile's place while its shelf fetches: one card's height, invisible (the page does not shrink and spring back). */
export function ShelfTileSpace() {
  return (
    <span className="invisible flex w-[136px] flex-none flex-col gap-2" aria-hidden="true">
      <span className="block size-[136px]" />
      <strong className="text-[16px] leading-[1.2]">&nbsp;</strong>
      <span className="-mt-1 text-[14px] leading-[normal]">&nbsp;</span>
    </span>
  );
}

export interface ShelfProps {
  id: string;
  title: string;
  /** The AI chose it: the kit's »AI« tag after the title's last word (as on Vejr). */
  ai?: boolean;
  /** The one subtitle line under the title (every shelf has one; same place and look on all). */
  why?: string | undefined;
  /** The product's own status line (a failure, nothing found) and its »Prøv igen«. */
  status?: string;
  retry?: (() => void) | undefined;
  busy?: boolean;
  /** Opened under a chip (Stemning/Humør): the chip is its title, so the heading is for assistive technology only,
   *  and the row opens under the chips (height and opacity together on the kit's spring), then the page scrolls
   *  smoothly until it is fully in view. */
  bare?: boolean;
  /** Its tiles are known when it opens (a row re-opened from the cache): it stands at once, in place, with no height
   *  or fade, so the rows below it do not move and spring back (green-check F5). */
  settled?: boolean;
  /** A key at the heading's right, centred on the title's line; it never adds height (owner, 30 Nov). */
  action?: ReactNode;
  /** The row's tiles; a function gets the ids that describe an AI tile (the tag and the line). */
  children: ReactNode | ((describedBy: string | undefined) => ReactNode);
}

/** One heading block: the 22/800 title (with the »AI« tag) and one subtitle line, the same on every shelf. A key at
 *  its right (`action`) is centred on the title's line in a box of no height: it takes its width beside the title
 *  but never makes the heading taller, so the title-to-subtitle spacing is the same with or without one. */
export function ShelfHeading({id, title, why, ai = false, tagId, whyId, action, className}: {id: string;
  title: string; why?: string | undefined; ai?: boolean; tagId?: string; whyId?: string; action?: ReactNode;
  className?: string}) {
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <div className="flex min-w-0 items-center gap-2.5">
        <h2 id={id} className="min-w-0 flex-1 text-[22px] leading-[1.2] font-extrabold tracking-[-0.4px]">
          {title}
          {ai ? <AiTag {...(tagId ? {id: tagId} : {})} data-badge="ai" className="mt-[3px]" /> : null}
        </h2>
        {action ? <span className="flex h-0 flex-none items-center" data-shelf-action="">{action}</span> : null}
      </div>
      {why ? <p {...(whyId ? {id: whyId} : {})} className="truncate text-[15px] leading-5 text-pv-ink-2">{why}</p>
        : null}
    </div>
  );
}

export function Shelf({id, title, ai = false, why, status, retry, busy, bare = false, settled = false, action,
  children}: ShelfProps) {
  const reduced = useReducedMotion();
  const uid = useId();
  const node = useRef<HTMLElement>(null);
  const described = ai && why ? `${uid}-badge ${uid}-why` : undefined;
  // A row opened under its chip that lands below the fold: the page scrolls smoothly until it is all in view.
  const reveal = () => {
    // A test's DOM (jsdom) has no scrollIntoView.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    node.current?.scrollIntoView?.({block: 'nearest', behavior: reduced ? 'auto' : 'smooth'});
  };
  return (
    <motion.section
      ref={node}
      className={cx('flex min-w-0 flex-col gap-2.5 [transform:translateZ(0)]', bare && 'overflow-hidden')}
      aria-labelledby={`find-${id}`}
      initial={reduced || settled ? false : bare ? {opacity: 0, height: 0} : {opacity: 0}}
      animate={bare ? {opacity: 1, height: 'auto'} : {opacity: 1}}
      transition={bare ? TRANSITION.smooth : TRANSITION.fade}
      {...(bare ? {onAnimationComplete: reveal} : {})}
    >
      <ShelfHeading id={`find-${id}`} title={title} why={why} ai={ai} tagId={`${uid}-badge`} whyId={`${uid}-why`}
        action={action} className={bare ? 'sr-only' : ''} />
      {status ? (
        <p className="text-pv-body leading-[normal] text-pv-ink-2" role="status">
          {status}{' '}
          {retry ? <Button variant="sekundaer" size={44} onPress={retry}>Prøv igen</Button> : null}
        </p>
      ) : null}
      {/* The kit's row scroller: snaps tile by tile and fades at an edge with more to see (owner, 27 Nov). */}
      <ScrollArea axis="x" snap bare className="flex gap-pv-s2 empty:hidden" role="group" aria-label={title}
        aria-busy={busy}>
        {typeof children === 'function' ? children(described) : children}
      </ScrollArea>
    </motion.section>
  );
}

export interface QuickPickProps {
  title: string;
  /** What it is (»Playliste«, »Album«). */
  line: string;
  cover: string | null;
  label: string;
  busy?: boolean;
  /** It plays now: the playing mark on the cover (G7 #14). */
  playing?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

/** A quick pick (the grid of six at the top of Find musik): 64 high, the cover at the left, title and one line. */
export function QuickPick({title, line, cover, label, busy = false, playing = false, disabled = false, onPress}:
  QuickPickProps) {
  return (
    <AriaButton
      className={cx(pressable, 'group/tile flex h-16 min-w-0 items-center gap-3 overflow-hidden rounded-[14px]',
        'bg-pv-surface pr-3 text-left text-pv-ink')}
      data-busy={busy ? 'true' : undefined}
      data-playing={playing ? 'true' : undefined}
      aria-label={label}
      isDisabled={disabled}
      onPress={tapOnly(onPress)}
    >
      <span className="relative flex-none">
        <ShelfCover src={cover} size={64} className="group-data-[busy]/tile:opacity-60" />
        {playing ? <PlayingMark size={64} /> : null}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        {/* Up to two lines (»Børnejul - De Bedste Julesange For Børn«), never cut mid-title on one. */}
        <span className="line-clamp-2 text-[16px] leading-5 font-bold break-words">{title}</span>
        {playing ? <span className="truncate text-[13px] leading-4 font-bold">Spiller</span>
          : line ? <span className="truncate text-[13px] leading-4 text-pv-ink-3">{line}</span> : null}
      </span>
    </AriaButton>
  );
}

/** The search's top result (Spotify's own page leads with it): one card, the cover large, the name and what it is. */
export function TopResult({title, line, cover, round = false, label, busy = false, playing = false, disabled = false,
  onPress}: {title: string; line: string; cover: string | null; round?: boolean; label: string; busy?: boolean;
  playing?: boolean; disabled?: boolean; onPress: () => void}) {
  return (
    <AriaButton
      className={cx(pressable, 'group/tile flex h-[138px] min-w-0 items-center gap-5 rounded-[16px] bg-pv-surface',
        'pr-5 pl-[13px] text-left text-pv-ink')}
      data-busy={busy ? 'true' : undefined}
      data-playing={playing ? 'true' : undefined}
      aria-label={label}
      isDisabled={disabled}
      onPress={tapOnly(onPress)}
    >
      <span className="relative flex-none">
        <ShelfCover src={cover} round={round} className={cx('size-28 group-data-[busy]/tile:opacity-60',
          !round && 'rounded-[12px]')} />
        {playing ? <PlayingMark size={64} /> : null}
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="line-clamp-2 text-[24px] leading-7 font-extrabold tracking-[-0.4px] break-words">
          {title}
        </span>
        <span className={cx('truncate text-[15px] leading-5 text-pv-ink-2', playing && 'font-bold text-pv-ink')}>
          {playing ? 'Spiller' : line}
        </span>
      </span>
    </AriaButton>
  );
}

/** The 56-px search field with its clear key (×, »Ryd søgning«; Escape too) and its »Søg« key (one search per
 *  submitted query). */
export function SearchBox({value, onChange, onSubmit, onClear, label, placeholder}: {value: string;
  onChange: (value: string) => void; onSubmit: () => void; onClear: () => void; label: string; placeholder: string}) {
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <form className="flex items-center gap-pv-s2" role="search" aria-label="Søg efter musik" onSubmit={submit}>
      {/* React Aria's search field clears on Escape and on its own button (the kit's icon key, shown with text). */}
      <SearchField className="group/search relative min-w-0 flex-1" aria-label={label} value={value}
        onChange={onChange} onClear={onClear}>
        <Input className="h-14 w-full rounded-pv-pill bg-pv-surface pr-16 pl-6 text-[17px] text-pv-ink shadow-pv-edge
          outline-none placeholder:text-pv-ink-3 focus-visible:shadow-[inset_0_0_0_2px_var(--color-pv-ink)]
          [&::-webkit-search-cancel-button]:hidden" placeholder={placeholder} maxLength={160} />
        <IconKey icon="close" aria-label="Ryd søgning"
          className="absolute top-1.5 right-1.5 group-data-[empty]/search:hidden" />
      </SearchField>
      <Button variant="primaer" size={56} type="submit" isDisabled={!value.trim()}>Søg</Button>
    </form>
  );
}

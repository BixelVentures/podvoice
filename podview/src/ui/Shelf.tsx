// Find musik B's pieces (design canvas »Find musik koncepter«, Hylder.dc.html): the quick-pick grid's tile (64 high,
// the cover square at the left, the title and one line), a shelf (its 22/800 title, the kit's »AI« tag when the AI
// chose it, one subtitle line, then one horizontal row of 136-px cover tiles that scrolls and snaps), the cover tile
// itself, the search's top result, and the 56-px search field above the shelves (PARITY decision 5) with its clear
// key. Presentational: the screen gives the items and presses.
import {motion, useReducedMotion} from 'motion/react';
import {useId, useRef, useState} from 'react';
import type {ReactNode, RefObject, SyntheticEvent} from 'react';
import {Input, SearchField} from 'react-aria-components';
import {TRANSITION} from '../lib/motion/tokens';
import {AiTag} from './AiTag';
import {Button, pressable, TapButton} from './Button';
import {IconKey} from './Controls';
import {CoverPlaceholder, useCover} from './Cover';
import {Glyph} from './glyphs';
import {TAP_SLOP} from './tap';
import {QueueBars} from './Queue';
import {ScrollArea} from './ScrollArea';
import {cx} from './tv';

/** A cover that fades in (opacity only) once decoded; until then the tile's own surface shows. Without a picture, or
 *  when it does not load, the kit's CoverPlaceholder stands there. */
export function ShelfCover({src, size = 136, round = false, className}: {src: string | null; size?: 64 | 136;
  round?: boolean; className?: string}) {
  const [ready, setReady] = useState(false);
  const reduced = useReducedMotion();
  const cover = useCover(src);
  return (
    <span className={cx('relative block flex-none overflow-hidden bg-pv-surface-2 [transform:translateZ(0)]',
      size === 136 ? 'size-[136px]' : 'size-16', round ? 'rounded-full' : size === 136 ? 'rounded-[16px]' : '',
      className)}>
      {cover.src ? (
        <motion.img
          className="pointer-events-none block size-full object-cover"
          src={cover.src}
          alt=""
          loading="lazy"
          decoding="async"
          initial={false}
          animate={{opacity: ready ? 1 : 0}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.fade}
          onLoad={() => {
            setReady(true);
          }}
          onError={cover.onError}
        />
      ) : <CoverPlaceholder size={size === 136 ? 48 : 28} />}
    </span>
  );
}

export interface ShelfTileProps {
  action?: ReactNode;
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
  disabled = false, kind, round = false, onPress, action}: ShelfTileProps) {
  const tile = (
    <TapButton
      className={cx(pressable, 'group/tile flex w-[136px] flex-none snap-start flex-col gap-2 text-left text-pv-ink')}
      data-kind={kind}
      data-busy={busy ? 'true' : undefined}
      data-playing={playing ? 'true' : undefined}
      aria-label={label}
      {...(describedBy ? {'aria-describedby': describedBy} : {})}
      isDisabled={disabled}
      onPress={onPress}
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
    </TapButton>
  );
  return action ? (
    <div className="relative flex-none snap-start">
      {tile}
      <div className="absolute top-[84px] right-2">{action}</div>
    </div>
  ) : tile;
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

/** A tile's place while its row is read for the first time: the tile's own size and shape (the cover square, a title
 *  and a line as quiet bars, no text), breathing softly like the queue's placeholder rows. */
export function ShelfTileSkeleton() {
  const reduced = useReducedMotion() ?? false;
  const breathe = reduced ? {} : {animate: {opacity: [0.6, 1, 0.6]}, transition: TRANSITION.ambient()};
  return (
    <span className="flex w-[136px] flex-none flex-col gap-2" data-placeholder="true" aria-hidden="true">
      <motion.span className="block size-[136px] rounded-[16px] bg-pv-surface-2" initial={{opacity: 0.6}}
        {...breathe} />
      <strong className="relative text-[16px] leading-[1.2]">
        &nbsp;<motion.i className="absolute inset-y-[3px] left-0 w-24 rounded bg-pv-surface-2" initial={{opacity: 0.6}}
          {...breathe} />
      </strong>
      <span className="relative -mt-1 text-[14px] leading-[normal]">
        &nbsp;<motion.i className="absolute inset-y-[3px] left-0 w-16 rounded bg-pv-surface-2" initial={{opacity: 0.6}}
          {...breathe} />
      </span>
    </span>
  );
}

/** A first-read row's skeleton: enough tiles to fill the row's width. */
export const SHELF_SKELETON_TILES = 6;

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
  /** Opened under a chip (Stemning/Humør): the chip is its title, so the heading is for assistive technology only.
   *  The row stands at its final height from its first frame (its tiles, or the kit's skeleton tiles while it is read
   *  for the first time; a status keeps that height too), so nothing below it moves twice; whoever opens it brings it
   *  into view (FindMusic's Moods). It fades in (opacity only). */
  bare?: boolean;
  /** Its tiles are known when it opens (a row re-opened from the cache): it stands at once, with no fade either. */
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
  const described = ai && why ? `${uid}-badge ${uid}-why` : undefined;
  const line = status ? (
    <p className={cx('text-pv-body leading-[normal] text-pv-ink-2', bare && 'absolute inset-x-0 top-0')}
      role="status">
      {status}{' '}
      {retry ? <Button variant="sekundaer" size={44} onPress={retry}>Prøv igen</Button> : null}
    </p>
  ) : null;
  // The kit's row scroller: snaps tile by tile and fades at an edge with more to see (owner, 27 Nov).
  const row = (
    <ScrollArea axis="x" snap bare className="flex gap-pv-s2 empty:hidden" role="group" aria-label={title}
      aria-busy={busy}>
      {typeof children === 'function' ? children(described) : children}
    </ScrollArea>
  );
  return (
    <motion.section
      className="flex min-w-0 flex-col gap-2.5 [transform:translateZ(0)]"
      aria-labelledby={`find-${id}`}
      initial={reduced || settled ? false : {opacity: 0}}
      animate={{opacity: 1}}
      transition={TRANSITION.fade}
      {...(bare ? {'data-bare-row': ''} : {})}
    >
      <ShelfHeading id={`find-${id}`} title={title} why={why} ai={ai} tagId={`${uid}-badge`} whyId={`${uid}-why`}
        action={action} className={bare ? 'sr-only' : ''} />
      {/* Under a chip a status stands in the row's own place (its height is kept by the caller's ShelfTileSpace). */}
      {bare ? <div className="relative">{line}{row}</div> : <>{line}{row}</>}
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
  /** The roomy card (88 high, the cover inset); opt-in. */
  roomy?: boolean;
  /** A separately pressable key beside the title. */
  action?: ReactNode;
  onPress: () => void;
}

/** A quick pick (the grid of six at the top of Find musik): 64 high, the cover at the left, title and one line.
 *  `roomy` (opt-in, the owner 6 Dec: »klemte«): 88 high, the cover inset 12 from the card's edges with its own
 *  corners, so a two-line title and its line breathe. */
export function QuickPick({title, line, cover, label, busy = false, playing = false, disabled = false, roomy = false,
  action, onPress}: QuickPickProps) {
  const main = (
    <TapButton
      className={cx(pressable, 'group/tile flex min-w-0 items-center overflow-hidden text-left text-pv-ink',
        'bg-pv-surface', action ? 'h-24 flex-1 gap-pv-s2 rounded-[18px] p-pv-s2 [&_.pv-qp-cover]:rounded-[10px]'
          : roomy ? 'h-[88px] gap-3.5 rounded-[18px] p-3 pr-3.5 [&_.pv-qp-cover]:rounded-[10px]'
            : 'h-16 gap-3 rounded-[14px] pr-3')}
      data-busy={busy ? 'true' : undefined}
      data-playing={playing ? 'true' : undefined}
      aria-label={label}
      isDisabled={disabled}
      onPress={onPress}
    >
      <span className={cx('relative flex-none', (roomy || action) && 'pv-qp-cover overflow-hidden')}>
        <ShelfCover src={cover} size={64} className="group-data-[busy]/tile:opacity-60" />
        {playing ? <PlayingMark size={64} /> : null}
      </span>
      <span className={cx('flex min-w-0 flex-col', action ? 'gap-1.5' : roomy ? 'gap-1' : 'gap-0.5')}>
        {/* Up to two lines (»Børnejul - De Bedste Julesange For Børn«), never cut mid-title on one. */}
        {/* Roomy: a long word is hyphenated the Danish way (»Søndags-|morgen«), never split at a bare letter. */}
        <span lang={roomy || action ? 'da' : undefined} className={cx('line-clamp-2 text-[16px] font-bold break-words',
          roomy || action ? 'leading-[21px] hyphens-auto' : 'leading-5')}>
          {title}</span>
        {playing ? <span className="truncate text-[13px] leading-4 font-bold">Spiller</span>
          : line ? (
            <span className={cx('truncate text-pv-ink-3', action ? 'text-[15px] leading-5' : 'text-[13px] leading-4')}>
              {line}
            </span>
          ) : null}
      </span>
    </TapButton>
  );
  return action ? (
    <div className="flex min-w-0 items-center rounded-[18px] bg-pv-surface pr-pv-s2">
      {main}
      {action}
    </div>
  ) : main;
}

/** The search's top result (Spotify's own page leads with it): one card, the cover large, the name and what it is. */
export function TopResult({title, line, cover, round = false, label, busy = false, playing = false, disabled = false,
  onPress}: {title: string; line: string; cover: string | null; round?: boolean; label: string; busy?: boolean;
  playing?: boolean; disabled?: boolean; onPress: () => void}) {
  return (
    <TapButton
      className={cx(pressable, 'group/tile flex h-[138px] min-w-0 items-center gap-5 rounded-[16px] bg-pv-surface',
        'pr-5 pl-[13px] text-left text-pv-ink')}
      data-busy={busy ? 'true' : undefined}
      data-playing={playing ? 'true' : undefined}
      aria-label={label}
      isDisabled={disabled}
      onPress={onPress}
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
    </TapButton>
  );
}

/** The 56-px search field with its clear key (×, »Ryd søgning«; Escape too) and its »Søg« key. Its owner decides
 *  what typing does (Find musik searches by itself once the typing pauses). */
export function SearchBox({value, onChange, onSubmit, onClear, label, placeholder, inline}: {value: string;
  inline?: {input: RefObject<HTMLInputElement | null>; active: boolean; enter: () => void; leave: () => void};
  onChange: (value: string) => void; onSubmit: () => void; onClear: () => void; label: string; placeholder: string}) {
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    onSubmit();
  };
  if (inline) {
    const {input, active, enter, leave} = inline;
    return (
      <form role="search" aria-label={label} onSubmit={submit}
        className="relative flex h-[52px] min-w-0 flex-1 items-center gap-3 rounded-pv-pill bg-pv-surface pr-1 pl-5
          text-pv-ink-3 shadow-pv-edge focus-within:shadow-[inset_0_0_0_2px_var(--color-pv-ink)]">
        <Glyph name="search" size={20} />
        <input type="search" enterKeyHint="search" aria-label={label} placeholder={placeholder}
          ref={input} maxLength={160} value={value} onFocus={enter}
          className="min-w-0 flex-1 text-[17px] text-pv-ink outline-none placeholder:text-pv-ink-3
            [&::-webkit-search-cancel-button]:hidden"
          onKeyDown={e => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              leave();
            }
          }}
          onChange={e => { onChange(e.currentTarget.value); }} />
        {active ? (
          <IconKey icon="close" aria-label={value ? 'Ryd' : 'Luk'} onPress={value ? onClear : leave} />
        ) : null}
      </form>
    );
  }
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

/** Three album covers across the rail. Touch and trackpads use the native scroller. Mouse drags follow the
 *  same tap threshold as the rest of the kit, so releasing a drag over a cover never opens it. */
export function MixStrip({children, 'aria-label': label}: {children: ReactNode; 'aria-label': string}) {
  const pointer = useRef<{id: number; x: number; start: number} | null>(null);
  const release = (event: React.PointerEvent<HTMLElement>) => {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    event.currentTarget.style.scrollSnapType = '';
  };
  return (
    <ScrollArea axis="x" bare snap fade={false} role="group" aria-label={label}
      className="@container flex cursor-grab gap-pv-s3 select-none active:cursor-grabbing"
      onPointerDown={e => {
        if (e.pointerType === 'mouse' && e.button === 0) {
          pointer.current = {id: e.pointerId, x: e.clientX, start: e.currentTarget.scrollLeft};
        }
      }}
      onPointerMove={e => {
        const drag = pointer.current;
        if (drag?.id !== e.pointerId) return;
        const node = e.currentTarget;
        if (!node.hasPointerCapture(e.pointerId)) {
          if (Math.abs(drag.x - e.clientX) < TAP_SLOP) return;
          node.setPointerCapture(e.pointerId);
          node.style.scrollSnapType = 'none';
        }
        node.scrollLeft = drag.start + drag.x - e.clientX;
      }}
      onPointerLeave={e => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) release(e);
      }}
      onPointerCancel={release} onLostPointerCapture={release} onPointerUp={release}>
      {children}
    </ScrollArea>
  );
}

interface MixCoverProps {
  title: string;
  line: string;
  cover: string | null;
  count?: number;
  playing?: boolean;
  paused?: boolean;
  onPress: () => void;
}

/** Covers open a collection. Only the supplied session can show a play or pause marker. */
export function MixCover({title, line, cover, count, playing, paused, onPress}: MixCoverProps) {
  const state = playing ? 'Spiller' : paused ? 'På pause'
    : count == null ? null : count === 1 ? '1 sang' : String(count) + ' sange';
  return (
    <TapButton aria-label={'Åbn ' + title} aria-description={state ?? undefined} onPress={onPress}
      className={cx(pressable, 'block min-w-0 shrink-0 basis-[calc((100%-48px)/3)] snap-start text-left')}>
      <span className="relative isolate block aspect-[1.46] overflow-hidden rounded-[20px] bg-pv-surface-2">
        <ShelfCover src={cover} className="absolute inset-0 -z-20 size-full rounded-none" />
        <span className="absolute inset-0 -z-10 bg-linear-to-b from-black/70 to-transparent" />
        <span className="mt-[7%] mx-[6%] line-clamp-2 text-[5.1cqw] leading-[.96] font-extrabold tracking-[-.05em]
          break-words text-white">{title}</span>
        {state ? (
          <span className="absolute bottom-3 left-3 flex items-center gap-1.5 rounded-pv-pill bg-pv-surface px-3 py-1.5
            text-[13px] font-bold text-pv-ink">
            {playing || paused ? <QueueBars still={paused ?? false} /> : null}
            {state}
          </span>
        ) : null}
      </span>
      {line ? (
        <span className="mt-3 line-clamp-2 text-[15px] leading-5 font-medium text-pv-ink-2">{line}</span>
      ) : null}
    </TapButton>
  );
}

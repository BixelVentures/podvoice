// A-Player, the room's player column (372×692; the design canvas's A-Player and Player-* boards). At the top the
// room key (»Køkkenalrum ⌄«: where the music is chosen), then by mode: `mine` (the cover, track, progress,
// transport and volume; also a speaker the family chose in »Afspil på«), `other` (another account plays here:
// shown, never controlled), `radio` (the station live), `idle` (nothing playing: »Vælg musik«) and `offline` (the
// music cannot be reached: »Prøv igen«). The cover's tone lights the column softly from behind (still with reduced
// motion). Presentational: every press is the caller's.
import {AnimatePresence, motion, useIsPresent, useReducedMotion} from 'motion/react';
import type {HTMLMotionProps} from 'motion/react';
import type {MouseEvent, ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {Button, pressable, TapButton} from './Button';
import {CoverArt, CoverPlaceholder, MusicArtwork, useCover} from './Cover';
import {GlideGroup, GlideText} from './GlideText';
import {GLYPH, Glyph} from './glyphs';
import {PendingDots} from './PendingDots';
import type {GlyphName} from './glyphs';
import {Slider} from './Slider';
import {cx} from './tv';
import {markLoaded} from './Widget';

// Music moves between speakers only through »Afspil på« (lead decision 30 Nov): the player has no move key.
export type PlayerMode = 'mine' | 'other' | 'radio' | 'idle' | 'offline';

export interface IdleRow {
  title: string;
  sub: string;
  cover?: string | null;
  /** What a tap does (»Afspil Pop Remix«). */
  label: string;
  busy?: boolean;
  onPress: () => void;
}

export interface PlayerProps {
  mode: PlayerMode;
  /** The room key at the top: its label, accessible name and press (none: it cannot be chosen here). */
  picker: {label: string; 'aria-label': string; onPress?: () => void; icon?: GlyphName};
  title?: string;
  artist?: string;
  /** Whose Spotify it plays on (»Noras Spotify«), after the artist on the same line; none for the household's. */
  whose?: string;
  cover?: string | null;
  /** The cover's tone (#rrggbb): the soft light behind the cover. */
  tone?: string | null;
  /** A short line under the artist (the speaker's own status when it is not simply playing or paused). */
  status?: string;
  progress?: {position: string; duration: string; fraction: number} | null;
  /** The timeline as a control (A5): the position in seconds of the duration; it follows the finger and seeks once
   *  on release. Without it the timeline only shows. */
  seek?: {value: number; max: number; disabled: boolean; onCommit: (seconds: number) => void} | null;
  playing?: boolean;
  /** The play/pause key's busy mark (a command in flight; the key stays enabled). */
  busy?: boolean;
  /** A start on its way: a small loading mark on the title's row (no added line, no layout change). */
  pending?: boolean;
  disabled?: boolean;
  onToggle?: (() => void) | null;
  onPrevious?: (() => void) | null;
  onNext?: (() => void) | null;
  onCover?: () => void;
  volume?: {value: number | null; disabled: boolean; onCommit: (value: number) => void;
    /** The speaker key: muted (cross, rail at 0) and its press (none: a plain mark). */
    muted?: boolean; onMute?: () => void} | null;
  /** Radio: the station, its logo and its live state. */
  radio?: {station: string; logo?: string | null; line: string; live: 'direkte' | 'forbinder' | 'stoppet'};
  /** Idle (Player-Tom, the »mellemting«): small rows under »Vælg musik« (»Til eftermiddagen«: one suggestion;
   *  »Hør igen«: two tracks), all alike; a group without rows is left out. */
  idleRows?: {label: string; rows: IdleRow[]}[];
  /** Idle, other and offline: their way on. */
  onFindMusic?: () => void;
  offline?: {note: string; retryLabel: string; onRetry: () => void};
  /** The product's own notice for the last press (a wish HA did not confirm). */
  notice?: ReactNode;
  className?: string;
  [data: `data-${string}`]: string | undefined;
}

// A #rrggbb mixed toward another colour (the canvas's cover-tone recipe).
export function mixTone(hex: string, to: string, t: number, alpha = 1) {
  const a = parseInt(hex.slice(1), 16);
  const b = parseInt(to.slice(1), 16);
  const channel = (shift: number) => Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t);
  return `rgba(${String(channel(16))},${String(channel(8))},${String(channel(0))},${String(alpha)})`;
}

const TONE = /^#[0-9a-fA-F]{6}$/;

// The three slow lights behind the cover (blurred, .42), the cover's own colours as the canvas mixes them, drifting
// while it plays and never with reduced motion. The drift is CSS (animate-pv-drift-*: the compositor's, paused while
// Ro covers the stage), never a JavaScript loop.
function Mood({tone, still}: {tone: string; still: boolean}) {
  const reduced = (useReducedMotion() ?? false) || still;
  const blobs = [
    {className: '-top-10 -left-[60px] size-[300px]', color: mixTone(tone, '#FFFFFF', 0.25),
      move: {scale: [1]}, animate: 'animate-pv-drift-1', duration: 18},
    {className: 'top-10 left-[150px] size-[280px]', color: mixTone(tone, '#E8A06A', 0.45),
      move: {scale: [1.1]}, animate: 'animate-pv-drift-2', duration: 22},
    {className: 'top-[220px] left-10 h-[220px] w-[260px]', color: mixTone(tone, '#2A3550', 0.35),
      move: {scale: [1]}, animate: 'animate-pv-drift-3', duration: 26},
  ];
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 h-[470px] overflow-hidden
      [mask-image:linear-gradient(#000_45%,transparent)]" aria-hidden="true">
      {blobs.map(blob => (
        <i key={blob.duration} className={cx('absolute block rounded-full opacity-[.42] blur-[44px]',
          blob.className, !reduced && blob.animate)}
          style={{backgroundColor: blob.color, transform: `scale(${String(blob.move.scale[0] ?? 1)})`}} />
      ))}
    </div>
  );
}

const ROUND = cx(pressable, 'flex size-14 items-center justify-center rounded-full text-pv-ink',
  'data-[pressed]:bg-pv-ink/7');
const PLAY = cx(pressable, 'flex size-20 items-center justify-center rounded-full bg-pv-ink text-pv-on-dark',
  'data-[busy=true]:opacity-90');

function Placeholder({glyph}: {glyph: 'disc' | 'offline'}) {
  return (
    <div className="mt-4 flex h-[220px] w-[324px] items-center justify-center rounded-2xl bg-pv-placeholder
      text-pv-grey"
      aria-hidden="true">
      <Glyph name={glyph} size={64} stroke={1.3} />
    </div>
  );
}

// Percentage points one tap on the volume's rail moves it.
const VOLUME_TAP_STEP = 5;

function Volume({volume}: {volume: NonNullable<PlayerProps['volume']>}) {
  const muted = volume.muted === true;
  const wave = muted ? GLYPH.mute : GLYPH.volumeWave;
  return (
    <div className="flex items-center gap-1">
      {/* The speaker is a 44×44 key (A-Player, comment 1117fa77): muted shows a cross, the rail dims to 0 and the
          level is the caller's to remember. Without onMute it is the plain mark it was. */}
      <TapButton
        className={cx(pressable, '-ml-2.5 flex size-11 items-center justify-center rounded-full',
          muted ? 'text-pv-ink' : 'text-pv-ink-3', 'data-[disabled]:opacity-100')}
        aria-label={muted ? 'Slå lyd til' : 'Slå lyd fra'}
        aria-pressed={muted}
        isDisabled={!volume.onMute || volume.disabled}
        {...(volume.onMute ? {onPress: volume.onMute} : {})}
      >
        <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={GLYPH.volume} />
          <path d={wave} />
        </svg>
      </TapButton>
      {/* A volume follows the finger (iOS, AirPlay, Spotify): it is heard while the drag runs, not only after it. It
          never jumps to the finger: a stray tap on the rail moves it one small step. */}
      <Slider className={cx('flex-1 transition-opacity duration-200', muted && 'opacity-45')} variant="player" live
        tapStep={VOLUME_TAP_STEP}
        label="Lydstyrke" value={muted ? 0 : volume.value === null ? null : Math.round(volume.value)}
        isDisabled={volume.disabled} format={value => `${String(value)} %`} onCommit={volume.onCommit} />
    </div>
  );
}

// A new track: the old title and artist lift away as the new ones rise in (6 px on the smooth spring, opacity a
// short tween); reduced motion cross-fades in place. The cover cross-fades the same way (`swap`).
const SHIFT = 6;
function useSwap(y = SHIFT) {
  const reduced = useReducedMotion() ?? false;
  return {
    initial: {opacity: 0, y: reduced ? 0 : y},
    animate: {opacity: 1, y: 0},
    exit: {opacity: 0, y: reduced ? 0 : -y},
    transition: reduced ? TRANSITION.reduced : {...TRANSITION.smooth, opacity: TRANSITION.fade},
  };
}

// A swapped part steps out of the flow while it leaves (no popLayout: its injected stylesheet recalculates the whole
// document's style on every track change).
function Leaving({className, ...props}: HTMLMotionProps<'div'>) {
  const present = useIsPresent();
  return <motion.div {...props} className={cx(className, !present && 'absolute inset-x-0 top-0')}
    aria-hidden={present ? undefined : true} />;
}

// One source's content in the player's one cell: the source that leaves dissolves under the new one in the same place
// (nothing moves), and is out of reach while it goes (no press, not read).
function SourceLayer(props: HTMLMotionProps<'div'>) {
  const present = useIsPresent();
  return <motion.div {...props} className="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col"
    aria-hidden={present ? undefined : true} inert={!present} />;
}

// A start on its way (pending) is a small loading mark on the title's own row: no line is added, nothing moves
// (owner, 30 Nov: »Starter afspilning« as a new line made the card pop).
// Title and artist share one clock, so only one of them glides at a time; a new track is a new clock, at rest.
function Track({title, artist, whose = '', status, pending = false, resting = false}: {title: string; artist: string;
  whose?: string; status?: string; pending?: boolean; resting?: boolean}) {
  const swap = useSwap();
  // Whose it is can change under the same track: only the line answers, the title stands.
  const line = <GlideText className="text-[17px] leading-[21px] text-pv-ink-3" hidden={!artist && !whose}>
    {[artist, whose].filter(Boolean).join(' · ')}</GlideText>;
  return (
    <div className="relative mt-7 flex min-w-0 flex-col">
      <AnimatePresence initial={false}>
        <Leaving key={`${title}\u0000${artist}`} {...swap} className="flex min-w-0 flex-col">
          <GlideGroup resting={resting}>
            <span className="flex min-w-0 items-center gap-2">
              {pending ? <PendingDots className="text-pv-ink-3" data-pending="true" /> : null}
              <GlideText className="text-2xl leading-[1.15] font-extrabold tracking-[-0.02em]">{title}</GlideText>
            </span>
            {whose ? <motion.span key={whose} className="flex min-w-0 flex-col" initial={{opacity: 0}}
              animate={{opacity: 1}} transition={TRANSITION.fade}>{line}</motion.span> : line}
          </GlideGroup>
        </Leaving>
      </AnimatePresence>
      {status ? <span className="truncate text-[15px] leading-[19px] text-pv-ink-3">{status}</span> : null}
    </div>
  );
}

// The play/pause key's mark morphs: the old mark shrinks and fades as the new one grows in (the quick spring), in
// the same key, which never remounts.
function Mark({name}: {name: 'play' | 'pause' | 'stop'}) {
  const reduced = useReducedMotion() ?? false;
  return (
    <span className="grid">
    <AnimatePresence initial={false}>
      <motion.span key={name} className="flex [grid-area:1/1]" initial={{opacity: 0, scale: reduced ? 1 : 0.5}}
        animate={{opacity: 1, scale: 1}} exit={{opacity: 0, scale: reduced ? 1 : 0.5}}
        transition={reduced ? TRANSITION.reduced : {...TRANSITION.quick, opacity: TRANSITION.fade}}>
        <Glyph name={name} size={26} />
      </motion.span>
    </AnimatePresence>
    </span>
  );
}

// What a press on the card leaves to itself: its controls.
const CONTROL = 'button, a, input, select, textarea, [role="slider"], [role="button"], [role="group"], [role="dialog"]';

export function Player(props: PlayerProps) {
  const {mode, picker, title = '', artist = '', whose = '', cover, tone, status, progress, playing = false,
    busy = false, disabled = false, onToggle, onPrevious, onNext, onCover, volume, radio, onFindMusic, offline,
    notice, className, idleRows, seek, pending = false, ...data} = props;
  const shownTone = tone && TONE.test(tone) ? tone : null;
  const mood = shownTone && (mode === 'mine' || (mode === 'radio' && radio?.live !== 'stoppet'));
  // The room key is always active when it has a press (G7 ruling: also while another account plays).
  const pickable = !!picker.onPress;
  const reduce = useReducedMotion() ?? false;
  // Only use a neutral placeholder when the track itself is unknown.
  const art = useCover(mode === 'mine' ? cover : null);
  // The cover cross-fades in place on a new track (no travel: the picture stays where it is): the new picture
  // dissolves in over the old one, which stays whole under it until it is covered.
  const fadeIn = reduce ? TRANSITION.reduced : TRANSITION.dissolve;
  const coverSwap = {initial: {opacity: 0}, animate: {opacity: art.loaded ? 1 : 0, zIndex: 1},
    exit: {opacity: 0, zIndex: 0, transition: {opacity: {duration: 0, delay: fadeIn.duration ?? 0.4}}},
    transition: fadeIn};
  // A press anywhere on the card that is not one of its controls (the room key, the transport, the timeline, the
  // volume, a row) opens Afspiller, in every state (owner, 30 Nov: »tapping the player doesn't show the queue«). The
  // cover stays the card's keyboard and screen-reader way in.
  const openCard = onCover ? (event: MouseEvent<HTMLElement>) => {
    // Only the card's own controls count (the card itself sits inside the shell's groups).
    const control = (event.target as Element).closest(CONTROL);
    if (control && event.currentTarget.contains(control)) return;
    onCover();
  } : undefined;
  return (
    <article
      {...data}
      {...(openCard ? {onClick: openCard} : {})}
      className={cx('relative flex h-full w-full flex-col overflow-hidden rounded-pv-hero bg-pv-surface px-6 pt-5',
        'pb-6 font-pv text-pv-ink shadow-pv-edge group-data-[link=offline]/host:opacity-55', className)}
    >
      {mood ? <Mood tone={shownTone} still={!playing} /> : null}
      <TapButton
        className={cx(pressable, 'relative flex h-11 items-center gap-2 self-center rounded-pv-pill px-3.5 text-lg',
          'font-bold data-[disabled]:opacity-100')}
        aria-label={picker['aria-label']}
        aria-haspopup={pickable ? 'dialog' : false}
        isDisabled={!pickable}
        {...(pickable && picker.onPress ? {onPress: picker.onPress} : {})}
      >
        <Glyph name={picker.icon ?? 'speaker'} size={16} />
        <span className="max-w-[260px] truncate">{picker.label}</span>
        {pickable ? <Glyph name="chevronDown" size={12} stroke={2.4} /> : null}
      </TapButton>

      {/* A new source cross-fades in place (owner, 2 Dec): both contents share one cell, the old dissolving under the
          new, so nothing cuts and nothing moves; a new track in the same source only swaps its cover (coverSwap). */}
      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-1">
        <AnimatePresence initial={false}>
          <SourceLayer key={mode} initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
            transition={fadeIn}>
            {mode === 'idle' || mode === 'offline' ? (
              <>
                <Placeholder glyph={mode === 'idle' ? 'disc' : 'offline'} />
                <span className="mt-4 text-[22px] font-extrabold tracking-[-0.02em]">
                  {mode === 'idle' ? 'Vælg musik' : 'Forbindelsen mangler'}
                </span>
                {mode === 'offline' && offline ? (
                  <span className="mt-1.5 text-[15px] text-pv-ink-3">{offline.note}</span>
                ) : null}
                {status ? <span className="mt-1.5 text-[15px] text-pv-ink-3">{status}</span> : null}
                {/* A group that arrives later (its rows read while the panel was elsewhere, often during a screen
                    change) fades in, never cuts in; what is there on first paint simply is. */}
                <GlideGroup>
                <AnimatePresence initial={false}>
                {mode === 'idle' ? (idleRows ?? []).filter(group => group.rows.length).map((group, index) => (
                  <motion.div key={group.label} className={cx('flex flex-col', index ? 'mt-2.5' : 'mt-3')} role="group"
                    aria-label={group.label} initial={{opacity: 0}} animate={{opacity: 1}}
                    transition={reduce ? TRANSITION.reduced : TRANSITION.fade}>
                    <span className="text-[15px] font-semibold text-pv-ink-3">{group.label}</span>
                    <div className="mt-1.5 flex flex-col gap-1">
                      {group.rows.map(row => (
                        <TapButton key={row.label} className={cx(pressable, 'grid h-14 grid-cols-[48px_minmax(0,1fr)]',
                          'items-center gap-3 rounded-lg text-left data-[busy=true]:opacity-60')}
                          aria-label={row.label} data-busy={row.busy ? 'true' : undefined} onPress={row.onPress}>
                          <span className="relative size-12 overflow-hidden rounded-lg bg-pv-placeholder text-pv-grey">
                            <MusicArtwork title={row.title} src={row.cover} />
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <GlideText className="text-base font-bold">{row.title}</GlideText>
                            <GlideText className="text-[15px] text-pv-ink-3">{row.sub}</GlideText>
                          </span>
                        </TapButton>
                      ))}
                    </div>
                  </motion.div>
                )) : null}
                </AnimatePresence>
                </GlideGroup>
                <div className="mt-auto flex flex-col">
                  {mode === 'offline' && offline ? (
                    <Button variant="primaer" size={56} className="w-full" onPress={offline.onRetry}>
                      {offline.retryLabel}
                    </Button>
                  ) : (
                    <Button variant="primaer" size={56} className="w-full" data-opens="find"
                      {...(onFindMusic ? {onPress: onFindMusic} : {})}>Find musik</Button>
                  )}
                </div>
              </>
            ) : null}

            {mode === 'other' ? (
              <>
                <div className="relative mt-5 size-[196px] self-center overflow-hidden rounded-pv-s bg-pv-placeholder
                  opacity-55 grayscale-[.6]" role="img" aria-label="Deres cover">
                  <MusicArtwork title={title} src={cover} />
                </div>
                <Track title={title} artist={artist} />
                <div className="mt-[22px] flex h-11 items-center gap-2 self-start rounded-pv-pill bg-pv-placeholder px-4
                  text-[15px] font-semibold text-pv-ink-2">
                  <Glyph name="lock" size={18} />
                  Bruges af en anden
                </div>
                <div className="mt-auto mb-2 flex flex-col">
                  <Button variant="primaer" size={56} icon="disc" className="w-full" data-opens="find"
                    {...(onFindMusic ? {onPress: onFindMusic} : {})}>Vælg musik</Button>
                </div>
              </>
            ) : null}

            {mode === 'radio' && radio ? (
              <>
                {radio.logo ? (
                  <img className="relative mt-5 size-[252px] self-center rounded-pv-widget data-[loaded]:shadow-pv-lift"
                    src={radio.logo} alt={radio.station} ref={markLoaded} onLoad={event => {
                      event.currentTarget.dataset.loaded = '';
                    }} />
                ) : (
                  <div className="mt-5 flex size-[252px] items-center justify-center self-center rounded-pv-widget
                    bg-pv-radio text-pv-ink" aria-hidden="true"><Glyph name="radio" size={88} stroke={1.3} /></div>
                )}
                <Track title={radio.station} artist={radio.line} resting={!playing} />
                <div className="relative mt-[22px] flex h-11 items-center justify-center gap-2.5">
                  <i className={cx('block size-2.5 rounded-full', radio.live === 'stoppet' ? 'bg-pv-grey'
                    : radio.live === 'forbinder' ? 'bg-pv-starting' : 'bg-pv-live',
                  radio.live !== 'stoppet' && 'animate-pv-pending motion-reduce:animate-none')} />
                  <span className="text-[15px] font-semibold tracking-[.12em] text-pv-ink-2 uppercase">
                    {radio.live === 'forbinder' ? 'Forbinder' : radio.live === 'stoppet' ? 'Stoppet' : 'Direkte'}
                  </span>
                </div>
                <div className="relative mt-3.5 flex justify-center">
                  <TapButton className={PLAY} aria-label={playing ? 'Stop' : 'Afspil'}
                    isDisabled={disabled || !onToggle}
                    data-busy={busy ? 'true' : undefined} {...(onToggle ? {onPress: onToggle} : {})}>
                    <Mark name={playing ? 'stop' : 'play'} />
                  </TapButton>
                </div>
                <div className="mt-auto mb-2">{volume ? <Volume volume={volume} /> : null}</div>
              </>
            ) : null}

            {mode === 'mine' ? (
              <>
                {/* Paused, the cover steps back a little (canvas .95) on the smooth spring; playing, it is full
                    size. */}
                <motion.div className="mt-5 shrink-0 self-center" initial={false} animate={{scale: playing ? 1 : 0.95}}
                  transition={reduce ? TRANSITION.reduced : TRANSITION.smooth}>
                <TapButton
                    // The kit's lift under a cover; the placeholder (no cover) lies flat, with no grey halo.
                    className={cx(pressable,
                      'relative block overflow-hidden rounded-pv-s bg-pv-placeholder text-pv-grey',
                      'size-[252px]', art.loaded && 'shadow-pv-lift')}
                    aria-label={title ? `Vis kø · ${title}${artist ? ` af ${artist}` : ''}` : 'Vis kø'}
                    data-opens="music"
                    {...(onCover ? {onPress: onCover} : {})}
                  >
                    <motion.span className="absolute inset-0 flex" initial={false}
                      animate={{opacity: art.loaded ? 0 : 1}} transition={fadeIn}>
                      {title ? <CoverArt title={title} /> : <CoverPlaceholder size={88} />}
                    </motion.span>
                    <AnimatePresence initial={false}>
                      {art.src && (
                        <motion.img key={art.src} {...coverSwap} className="absolute inset-0 size-full object-cover"
                          src={art.src} alt="" decoding="async" draggable={false} onError={art.onError}
                          onLoad={art.onLoad} ref={image => {
                            if (!art.loaded && image?.complete && image.naturalWidth > 0) art.onLoad();
                          }} />
                      )}
                    </AnimatePresence>
                  </TapButton>
                </motion.div>
                <Track title={title} artist={artist} whose={whose} pending={pending} resting={!playing}
                  {...(status ? {status} : {})} />
                <div className="mt-[22px] flex flex-col gap-2.5"
                  style={{visibility: progress ? 'visible' : 'hidden'}}>
                  {seek && progress ? (
                    // The 44-px hit area around the 4-px rail, without moving the layout.
                    <Slider className="-my-5" variant="player" label="Tidslinje" value={Math.round(seek.value)} min={0}
                      max={Math.max(1, Math.round(seek.max))} isDisabled={seek.disabled}
                      format={value => `${String(Math.floor(value / 60))}:${String(value % 60).padStart(2, '0')}`}
                      onCommit={seek.onCommit} />
                  ) : (
                    <div className="relative h-1 rounded-xs bg-pv-ink/14" role="img"
                      aria-label={progress ? `Spillet ${progress.position} af ${progress.duration}` : 'Ingen tid'}>
                      <div className="absolute inset-y-0 left-0 rounded-xs bg-pv-ink"
                        style={{width: `${String((progress?.fraction ?? 0) * 100)}%`}} />
                      <div className="absolute -top-[7px] size-[18px] rounded-full bg-pv-ink"
                        style={{left: `calc(${String((progress?.fraction ?? 0) * 100)}% - 9px)`}} />
                    </div>
                  )}
                  {/* Fixed line heights (the web font's own, 21 and 19): the column keeps its layout from the first
                      frame, before the font has loaded (owner, 30 Nov: »vertikal hop«). */}
                  <div className={cx('flex justify-between text-[15px] leading-[19px] font-medium text-pv-ink-3',
                    'tabular-nums')}>
                    <span>{progress?.position ?? '0:00'}</span>
                    <span>{progress?.duration ?? '0:00'}</span>
                  </div>
                </div>
                <div className="mt-3.5 flex items-center justify-between px-3" role="group" aria-label="Afspilning">
                  <TapButton className={ROUND} aria-label="Forrige" isDisabled={disabled || !onPrevious}
                    {...(onPrevious ? {onPress: onPrevious} : {})}>
                    <Glyph name="prev" size={28} />
                  </TapButton>
                  <TapButton className={PLAY} aria-label={playing ? 'Pause' : 'Afspil'}
                    isDisabled={disabled || !onToggle}
                    data-busy={busy ? 'true' : undefined} {...(onToggle ? {onPress: onToggle} : {})}>
                    <Mark name={playing ? 'pause' : 'play'} />
                  </TapButton>
                  <TapButton className={ROUND} aria-label="Næste" isDisabled={disabled || !onNext}
                    {...(onNext ? {onPress: onNext} : {})}>
                    <Glyph name="next" size={28} />
                  </TapButton>
                </div>
                <div className="mt-auto mb-2 flex flex-col gap-3">
                  {volume ? <Volume volume={volume} /> : null}
                </div>
              </>
            ) : null}
          </SourceLayer>
        </AnimatePresence>
      </div>
      {notice ? <div className="absolute inset-x-6 bottom-[84px] text-center text-[15px] text-pv-ink-2">{notice}</div>
        : null}
    </article>
  );
}

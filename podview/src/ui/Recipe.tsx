// The recipe pieces of the design canvas (A-Opskrifter, Opskrifter-Bog, A-Opskrift, Opskrift-TimerKoerer): the
// source's photo, the »I gang« band, the photo card, the Cover Flow of Udforsk, the hero with its portion stepper,
// an ingredient's check row, a step (its mark, its words and its timer key) and the sticky line the recipe page
// shows once its hero has scrolled away. Every press is a tap, never a drag's release (tap.ts); colours are the
// recipe domain's tokens. Texts come from the screen; nothing here invents a state.
import {
  animate, AnimatePresence, motion, useMotionValue, useReducedMotion, useTransform,
} from 'motion/react';
import type {MotionValue, PanInfo} from 'motion/react';
import {Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {KeyboardEvent, ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {Segment, ViewSelector} from './Controls';
import {pressable, TapButton, TapToggle} from './Button';
import {Stepper} from './Domain';
import {Glyph} from './glyphs';
import {cx} from './tv';

// ---- Photo -------------------------------------------------------------------------------------------------------

/** A recipe's photo from its source: it fades in once decoded (`decode()` after the load, so the fade and anything
 *  that moves it never wait on a decode), over the light surface tone; none is that ground alone. The image carries
 *  the box's radius itself (`rounded-[inherit]`), so a corner is round also where a 3D move or a fade puts it on its
 *  own layer (WebKit clips such a layer square), and nothing dark ever stands behind it. */
export function RecipePhoto({src, className, eager = false}: {src: string | undefined; className?: string;
  eager?: boolean}) {
  const [loaded, setLoaded] = useState(false);
  const reduced = useReducedMotion() ?? false;
  if (!src) return <span className={cx('block bg-pv-surface-2', className)} aria-hidden="true" />;
  // The ground stands under the photo, so a photo still on its way (or one that never comes) is the ground.
  return (
    <span className={cx('block overflow-hidden bg-pv-surface-2', className)} aria-hidden="true">
      <motion.img
        className="block size-full rounded-[inherit] object-cover"
        src={src}
        alt=""
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
        initial={false}
        animate={{opacity: loaded ? 1 : 0}}
        transition={reduced ? TRANSITION.reduced : TRANSITION.fade}
        onLoad={event => {
          const done = () => {
            setLoaded(true);
          };
          void event.currentTarget.decode().then(done, done);
        }}
      />
    </span>
  );
}

// ---- »I gang« band -------------------------------------------------------------------------------------------------

export interface ResumeBandProps {
  /** The recipe in progress. */
  recipe: string;
  /** Where it stands (»trin 2/5«, »alle trin er gjort«). */
  progress: string;
  /** The phase the step belongs to (»Hvile og hævning«), when the recipe names one. */
  phase?: string | null;
  image?: string | undefined;
  onPress: () => void;
  'aria-label': string;
  /** `line`: the 44 pill Udforsk's header carries; `band` (default): the 96 band pinned over the catalogue. */
  size?: 'band' | 'line';
  id?: string;
  [data: `data-${string}`]: string | undefined;
}

/** The recipe in progress, pinned over the catalogue: »Fortsæt: Burgerboller · trin 2/5« on the recipe tint, 96
 *  high with the photo, »I gang« and the phase over it and a dark round key at the end; in Udforsk the same words as a
 *  44 pill. The whole band is the one press. */
export function ResumeBand({recipe, progress, phase, image, onPress, size = 'band', ...props}: ResumeBandProps) {
  const words = `Fortsæt: ${recipe} · ${progress}`;
  if (size === 'line') {
    return (
      <TapButton {...props} onPress={onPress}
        className={cx(pressable, 'flex h-11 max-w-full min-w-0 items-center gap-2 rounded-pv-pill bg-pv-recipe pr-3',
          'pl-1.5 text-left font-pv text-pv-ink shadow-pv-edge')}>
        <RecipePhoto src={image} eager className="pointer-events-none size-8 shrink-0 rounded-full" />
        <span className="min-w-0 truncate text-base leading-5 font-semibold">{words}</span>
        <Glyph name="chevron" size={18} stroke={2.2} className="shrink-0 text-pv-recipe-ink" />
      </TapButton>
    );
  }
  return (
    <TapButton {...props} onPress={onPress}
      className={cx(pressable, 'flex h-24 w-full shrink-0 items-center gap-[18px] rounded-pv-widget bg-pv-recipe px-6',
        'text-left font-pv text-pv-ink shadow-pv-edge')}>
      <RecipePhoto src={image} eager className="pointer-events-none size-14 shrink-0 rounded-2xl" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[15px] leading-5 font-semibold text-pv-recipe-ink">
          {['I gang', phase].filter(Boolean).join(' · ')}</span>
        <span className="truncate text-[22px] leading-7 font-extrabold">{words}</span>
      </span>
      <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-pv-ink text-pv-on-dark">
        <Glyph name="chevron" size={22} stroke={2.4} />
      </span>
    </TapButton>
  );
}

/** The fixed line on a recipe page while another recipe is in progress: »Burgerboller er i gang · trin 2 af 5«
 *  with a quiet »Gå til«. */
export function ResumeLine({text, action, onPress, 'aria-label': label}: {text: string; action: string;
  onPress: () => void; 'aria-label': string}) {
  return (
    <div className="flex h-16 shrink-0 items-center gap-4 rounded-pv-widget bg-pv-recipe pr-3 pl-6 font-pv
      shadow-pv-edge" role="status">
      <span className="min-w-0 flex-1 truncate text-[17px] leading-6 font-semibold text-pv-ink">{text}</span>
      <TapButton aria-label={label} onPress={onPress}
        className={cx(pressable, 'flex h-11 shrink-0 items-center rounded-pv-pill bg-pv-surface px-[18px] text-base',
          'font-semibold text-pv-ink data-[pressed]:brightness-[.92]')}>{action}</TapButton>
    </div>
  );
}

// ---- Katalog | Udforsk ---------------------------------------------------------------------------------------------

export function ViewSwitch({value, onChange}: {value: 'katalog' | 'udforsk';
  onChange: (value: 'katalog' | 'udforsk') => void}) {
  return (
    <ViewSelector screen="recipes" options={[{id: 'katalog', label: 'Katalog'}, {id: 'udforsk', label: 'Udforsk'}]}
      value={value} onChange={onChange} />
  );
}

// ---- Photo card -----------------------------------------------------------------------------------------------------

export interface RecipeCardProps {
  title: string;
  /** The facts under the title (»15 stk. · 2–3 t hævning«); they wrap rather than being cut short. */
  meta: string;
  image?: string | undefined;
  /** The source, as a badge on the photo; none hides it. */
  publisher?: string | undefined;
  /** The recipe in progress: »I gang« on the photo. */
  active?: boolean;
  /** A word in the same pill when the recipe is not in progress (»Ny«: just added); `active` wins. */
  badge?: string | undefined;
  onPress: () => void;
  eager?: boolean;
  /** The photo's key: it flies to and from the page it opens (panel/photo-flight.ts). */
  flight?: string | undefined;
  [data: `data-${string}`]: string | undefined;
}

/** A-Opskrifter's card: the photo 150 high with the source on it, the title at most two lines (44 always kept), the
 *  facts pinned to the card's foot, so every card in a row stands as high as the row and its facts line up. */
export function RecipeCard({title, meta, image, publisher, active = false, badge, onPress, eager = false, flight,
  ...data}:
  RecipeCardProps) {
  const pill = active ? 'I gang' : badge;
  return (
    <TapButton {...data} onPress={onPress} aria-label={[title, active ? 'i gang' : badge?.toLocaleLowerCase('da-DK'),
      meta, publisher].filter(Boolean).join(', ')}
      className={cx(pressable, 'flex h-full w-full min-w-0 flex-col gap-3 overflow-hidden rounded-pv-widget',
        'bg-pv-surface p-3 text-left font-pv text-pv-ink shadow-pv-edge')}>
      <span className="relative block h-[150px] shrink-0 overflow-hidden rounded-2xl bg-pv-surface-2"
        data-flight={image ? flight : undefined}>
        <RecipePhoto src={image} eager={eager} className="pointer-events-none absolute inset-0 size-full" />
        {publisher ? (
          <small className="absolute bottom-2 left-2 h-7 max-w-[calc(100%-16px)] truncate rounded-pv-pill
            bg-pv-surface px-2.5 py-1 text-[15px] leading-5 font-semibold text-pv-ink-2">{publisher}</small>
        ) : null}
        {pill ? (
          <span className="absolute top-2.5 left-2.5 flex h-7 items-center rounded-pv-pill bg-pv-ink px-2.5
            text-[15px] font-semibold text-pv-on-dark">{pill}</span>
        ) : null}
      </span>
      <span className="line-clamp-2 h-11 shrink-0 text-lg leading-[22px] font-extrabold">{title}</span>
      {meta ? (
        // A fact is never broken inside itself: a line too short for both breaks between them.
        <span className="mt-auto text-[15px] leading-5 text-pv-ink-3">
          {meta.split(' · ').map((fact, index) => (
            <Fragment key={fact}>
              {index ? ' · ' : null}
              <span className="whitespace-nowrap">{fact}</span>
            </Fragment>
          ))}
        </span>
      ) : null}
    </TapButton>
  );
}

// ---- Cover Flow (Opskrifter-Bog) ------------------------------------------------------------------------------------

export interface CoverItem {
  id: string;
  title: string;
  /** Over the title, in capitals (the first category). */
  kicker: string;
  meta: string;
  image?: string | undefined;
  /** On the photo (»I gang · trin 2 af 5«). */
  badge?: string | null;
}

/** The covers stand this far apart; a finger moving this far moves one cover. */
export const COVER_PITCH = 430;
/** At most this many dots, in a window that slides with the chosen cover. */
export const COVER_DOTS = 7;

// The canvas's flow at a fractional position: the chosen cover flat, its neighbours turned 55° away and pushed back,
// further ones closer together; a cover between two places travels smoothly (the near ones ease into their turn).
export function coverPose(d: number, reduced = false) {
  const a = Math.abs(d);
  const s = Math.sign(d);
  const near = a <= 1;
  const ease = a * a * (3 - 2 * a);
  const x = near ? d * COVER_PITCH : s * (COVER_PITCH + (a - 1) * 110);
  const z = reduced ? 0 : near ? -260 * a : -260 - (a - 1) * 60;
  const turn = reduced ? 0 : near ? -s * 55 * ease : -s * 55;
  return {x, z, turn, opacity: a > 3 ? Math.max(0, 4 - a) : 1, shade: near ? 1 - 0.18 * a : 0.82,
    zIndex: 20 - Math.round(a)};
}

const poseTransform = ({x, z, turn}: {x: number; z: number; turn: number}) =>
  `translate3d(${String(x)}px,0,${String(z)}px) rotateY(${String(turn)}deg)`;

// The dots' window: at most seven, the chosen one long; an edge dot is small while more lie beyond it.
export function coverDots(index: number, count: number) {
  const shown = Math.min(COVER_DOTS, count);
  const start = Math.max(0, Math.min(index - 3, count - shown));
  return Array.from({length: shown}, (_, o) => {
    const k = start + o;
    const edge = (o === 0 && start > 0) || (o === shown - 1 && start + shown < count);
    return {k, chosen: k === index, edge};
  });
}

// The covers whose photos are decoded ahead of the finger: the flow shows four to each side.
const COVER_READY = 5;
const COVER_BOX = 'absolute top-0 left-1/2 -ml-[360px] h-[460px] w-[720px]';

// A cover follows the flow's position through motion values only: a drag or a settle writes its transform, opacity
// and dimming each frame, never React. Only transform and opacity move: the dimming is a black veil's opacity (the
// canvas's brightness, without a filter), and the cover carries no shadow (the shadows stand in their own layer).
const Cover = memo(function Cover({item, k, position, reduced, chosen, ready, willChange, onPick}: {item: CoverItem;
  k: number; position: MotionValue<number>; reduced: boolean; chosen: boolean; ready: boolean;
  willChange: MotionValue<string>; onPick: (k: number) => void}) {
  const transform = useTransform(position, p => poseTransform(coverPose(k - p, reduced)));
  const opacity = useTransform(position, p => coverPose(k - p, reduced).opacity);
  // Twice the pose's rank: a shadow stands between a cover and the one behind it.
  const zIndex = useTransform(position, p => 2 * coverPose(k - p, reduced).zIndex);
  const veil = useTransform(position, p => 1 - coverPose(k - p, reduced).shade);
  const visibility = useTransform(position, p => (Math.abs(k - p) > 4 ? 'hidden' : 'visible'));
  return (
    <motion.div className={cx(COVER_BOX, '[transform-style:preserve-3d]')}
      style={{transform, opacity, zIndex, visibility, willChange}}>
      <TapButton onPress={() => {
        onPick(k);
      }} aria-label={chosen ? `Åbn ${item.title}` : `Vælg ${item.title}`}
        aria-hidden={chosen ? undefined : true} excludeFromTabOrder={!chosen}
        className={cx('relative block size-full rounded-[22px] outline-none',
          'data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-4 data-[focus-visible]:outline-pv-ink')}>
        {/* Each layer carries the radius itself (no clipping parent, no ground behind): no square corner and no
            dark ground can show around a photo, also on a turned cover's own layer. */}
        <RecipePhoto src={item.image} eager={ready}
          className="pointer-events-none absolute inset-0 size-full rounded-[22px]" />
        <motion.span className="pointer-events-none absolute inset-0 block rounded-[22px] bg-pv-ink"
          style={{opacity: veil}} />
        {item.badge ? (
          <span className="absolute top-4 left-4 flex h-8 items-center rounded-pv-pill bg-pv-surface px-3.5
            text-[15px] font-bold text-pv-ink">{item.badge}</span>
        ) : null}
      </TapButton>
    </motion.div>
  );
});

// The covers' shadows (the kit's lift, the chosen cover's and its neighbours') as layers of their own: each stands where a
// cover rests, at that cover's pose, right under it, and only fades: there at rest, gone while the flow moves, so no
// moving cover ever carries a shadow. They end within 16 px under a cover, above the kicker and title (which also
// stand on their own layer over the flow), so a shadow never lies over the words.
function CoverShadows({at, count, fade}: {at: number; count: number; fade: MotionValue<number>}) {
  const slots = [-3, -2, -1, 0, 1, 2, 3].filter(d => at + d >= 0 && at + d < count);
  return slots.map(d => (
    <motion.span key={d} aria-hidden="true"
      className={cx(COVER_BOX, 'pointer-events-none block rounded-[22px] shadow-pv-lift')}
      style={{transform: poseTransform(coverPose(d)), zIndex: 2 * coverPose(d).zIndex - 1,
        opacity: fade}} />
  ));
}

export interface CoverFlowProps {
  items: readonly CoverItem[];
  index: number;
  onIndexChange: (index: number) => void;
  onOpen: (item: CoverItem) => void;
  'aria-label': string;
}

/** Opskrifter-Bog's Cover Flow: swipe sideways (the flow follows the finger and settles on the nearest cover with
 *  the finger's momentum), a tap on a neighbour chooses it, a tap on the chosen cover opens it; arrow keys move.
 *  The chosen cover's kicker, title and meta stand fixed under it (they cross-fade), then the dots.
 *  The finger drives one motion value (the flow's position); React renders only when the chosen cover changes. A
 *  release settles on `nav` (critically damped) from the finger's velocity; a touch during the settle catches it. */
export function CoverFlow({items, index, onIndexChange, onOpen, 'aria-label': label}: CoverFlowProps) {
  const reduced = useReducedMotion() ?? false;
  const count = items.length;
  const at = Math.max(0, Math.min(count - 1, index));
  const position = useMotionValue(at);
  const shadows = useMotionValue(1);
  const willChange = useMotionValue('auto');
  // The cover the flow is going to (the last one it was sent to); the chosen index follows it.
  const target = useRef(at);
  const start = useRef(at);
  const dragging = useRef(false);
  const caught = useRef(false);
  const settles = useRef(0);
  // A change from outside (a new catalogue, a stored index) puts the flow on its cover without a move; the index the
  // flow itself chose is already where the flow is going.
  useEffect(() => {
    if (!dragging.current && at !== target.current) {
      target.current = at;
      position.jump(at);
    }
  }, [at, position]);
  // Photos of the covers near the chosen one are decoded before they come into view.
  const ready = (k: number) => Math.abs(k - at) <= COVER_READY;
  const moving = () => {
    willChange.set('transform');
    void animate(shadows, 0, reduced ? TRANSITION.reduced : TRANSITION.fade);
  };
  const go = (to: number, velocity = 0) => {
    const k = Math.max(0, Math.min(count - 1, to));
    const settle = ++settles.current;
    target.current = k;
    moving();
    void animate(position, k, reduced ? TRANSITION.reduced : {...TRANSITION.nav, velocity}).then(() => {
      if (settle !== settles.current || dragging.current) return;
      willChange.set('auto');
      void animate(shadows, 1, reduced ? TRANSITION.reduced : TRANSITION.fade);
    });
    if (k !== at) onIndexChange(k);
  };
  const latest = useRef({go, onOpen, items, at});
  useLayoutEffect(() => {
    latest.current = {go, onOpen, items, at};
  });
  const onPick = useCallback((k: number) => {
    const now = latest.current;
    const item = now.items[k];
    if (k === now.at && item) now.onOpen(item);
    else now.go(k);
  }, []);
  // A finger that lands on a moving flow holds it where it is (iOS); lifted without a swipe, the flow settles.
  const onPointerDown = () => {
    if (!position.isAnimating()) return;
    position.stop();
    caught.current = true;
  };
  const onPointerUp = () => {
    if (!caught.current || dragging.current) return;
    caught.current = false;
    const before = settles.current;
    // A tap on a cover (its press runs first) already sent the flow somewhere.
    queueMicrotask(() => {
      if (settles.current === before) go(Math.round(position.get()));
    });
  };
  const onPanStart = () => {
    dragging.current = true;
    caught.current = false;
    settles.current++;
    position.stop();
    moving();
    start.current = position.get();
  };
  const onPan = (_: PointerEvent, info: PanInfo) => {
    const raw = start.current - info.offset.x / COVER_PITCH;
    // Past either end the flow gives a little (rubber band).
    const lo = 0, hi = count - 1;
    position.set(raw < lo ? lo + (raw - lo) / 3 : raw > hi ? hi + (raw - hi) / 3 : raw);
  };
  const onPanEnd = (_: PointerEvent, info: PanInfo) => {
    dragging.current = false;
    const velocity = -info.velocity.x / COVER_PITCH;
    go(Math.round(position.get() + velocity * 0.25), velocity);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowRight') go(target.current + 1);
    else if (event.key === 'ArrowLeft') go(target.current - 1);
    else return;
    event.preventDefault();
  };
  const current = items[at];
  return (
    // The canvas's flow (covers 460, the text 24 under them, the dots 36 under the text) tightened to 8 and 8 px so
    // the dots stand inside the panel's stage (its topbar sits 16 lower than the canvas's, and the stage keeps 24 at
    // the bottom). The flow clips at the page's edges: a cover beyond them never widens or scrolls the page, also when
    // focus moves to it. A neighbour reaching an edge fades out over the last 48 px there (the kit's horizontal list
    // fade), never a hard cut (owner, 30 Nov: »skift som cuttes«).
    <div className="relative h-[584px] w-full shrink-0 overflow-clip font-pv" role="group"
      aria-roledescription="karrusel"
      aria-label={label} onKeyDown={onKeyDown}>
      {/* Down to the words (476): the covers' shadows end inside it, so its edge mask never cuts one. */}
      <motion.div className={cx('absolute inset-x-0 top-0 z-0 h-[476px] touch-pan-y [perspective:1600px]',
        '[mask-image:linear-gradient(90deg,#0000,#000_48px,#000_calc(100%-48px),#0000)]')}
        onPointerDownCapture={onPointerDown} onPointerUp={onPointerUp}
        onPanStart={onPanStart} onPan={onPan} onPanEnd={onPanEnd}>
        <CoverShadows at={at} count={count} fade={shadows} />
        {items.map((item, k) => (
          <Cover key={item.id} item={item} k={k} position={position} reduced={reduced} chosen={k === at}
            ready={ready(k)} willChange={willChange} onPick={onPick} />
        ))}
      </motion.div>
      <div className="absolute inset-x-0 top-[476px] z-10 isolate flex flex-col items-center gap-1.5 text-center"
        aria-live="polite">
        <AnimatePresence initial={false}>
          {current ? (
            <motion.div key={current.id} className="absolute inset-x-0 top-0 flex flex-col items-center gap-1.5"
              initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
              transition={reduced ? TRANSITION.reduced : TRANSITION.fade}>
              <span className="h-5 text-[15px] leading-5 font-semibold tracking-[.08em] text-pv-recipe-ink uppercase">
                {current.kicker}</span>
              <span className="h-11 max-w-[900px] truncate text-4xl leading-[44px] font-extrabold tracking-[-0.02em]">
                {current.title}</span>
              <span className="h-6 text-[17px] leading-6 text-pv-ink-3">{current.meta}</span>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      {/* The dots change size by layout (a transform), never by animating width or height. */}
      <div className="absolute inset-x-0 top-[578px] flex justify-center gap-2" aria-hidden="true">
        {coverDots(at, count).map(dot => (
          <motion.i key={dot.k} layout className={cx('block self-center',
            dot.chosen ? 'w-7 bg-pv-ink' : cx('bg-pv-ink/22', dot.edge ? 'w-[5px]' : 'w-2'),
            dot.edge ? 'h-[5px]' : 'h-1.5')}
            style={{borderRadius: 3}}
            transition={reduced ? TRANSITION.reduced : TRANSITION.quick} />
        ))}
      </div>
    </div>
  );
}

// ---- Hero and its portion stepper -----------------------------------------------------------------------------------

export interface PortionStepperProps {
  value: number;
  /** The recipe's word for what it yields (»stk.«, »personer«, »bagels«). */
  unit: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}

/** A-Opskrift's portions as a row: »Antal stk.« at the left, the kit Stepper at the right (as A-Tesla's
 *  »Temperatur«: one stepper, one size). */
export function PortionStepper({value, unit, min, max, step, onChange}: PortionStepperProps) {
  return (
    <div className="flex items-center justify-between gap-3 font-pv" role="group" aria-label={`Antal ${unit}`}>
      <span className="text-[15px] leading-5 font-semibold text-pv-recipe-ink">{`Antal ${unit}`}</span>
      <Stepper value={value} decrementLabel={`Færre ${unit}`} incrementLabel={`Flere ${unit}`}
        canDecrement={value - step >= min} canIncrement={value + step <= max}
        onDecrement={() => {
          onChange(Math.max(min, value - step));
        }} onIncrement={() => {
          onChange(Math.min(max, value + step));
        }} />
    </div>
  );
}

/** The recipe's quiet text key (»Nulstil opskrift«): 44 high, no surface, the recipe's ink. */
export function RecipeTextKey({children, onPress, id, busy = false}: {children: ReactNode; onPress: () => void;
  id?: string;
  /** Sent and waiting (»Slet opskrift« on its way): the words pulse; the key never locks. */
  busy?: boolean}) {
  return (
    <TapButton {...(id ? {id} : {})} onPress={onPress} data-busy={busy ? 'true' : undefined}
      className={cx(pressable, 'h-11 shrink-0 rounded-pv-pill px-4 font-pv text-[15px] font-semibold',
        'text-pv-recipe-ink not-data-[pv-moved]:data-[pressed]:bg-pv-recipe-key',
        'data-[busy]:animate-pv-pulse motion-reduce:data-[busy]:animate-none')}>{children}</TapButton>
  );
}

export interface RecipeHeroProps {
  /** While the voice panel shares the page, the topbar owns the title and this row switches the visible list. */
  compact?: {
    pane: 'steps' | 'ingredients';
    select: (pane: 'steps' | 'ingredients') => void;
    done: readonly number[];
    total: number;
    step: number;
  } | null;
  /** While cooking (wide): the low field with the step, the progress and the facts. */
  cooking?: {done: readonly number[]; total: number; step: number} | null;
  title: string;
  /** Over the title (»5 trin«, »Trin 2 af 5«). */
  label: string;
  /** The source (»Meyers«), on the photo as on the catalogue's cards. */
  publisher?: string | undefined;
  /** Under the title: the source's own description, quiet. */
  description?: string | undefined;
  /** The facts at the top of the right column (»15 stk. · 2–3 t hævning«); only the ones that exist. */
  facts?: string;
  image?: string | undefined;
  /** The photo's key: it flies to and from the card with the same one (panel/photo-flight.ts). */
  flight?: string | undefined;
  /** The portions under the facts (the PortionStepper, or the locked count as quiet text). */
  children?: ReactNode;
  /** The column's foot: the one primary action at the column's full width (»Start opskrift«). */
  action?: ReactNode;
  id?: string;
}

/** One mark per step: done ink, the current one the recipe's orange, the rest pale. */
function StepBar({done, total, step, className, mark}: {done: readonly number[]; total: number; step: number;
  className: string; mark: string}) {
  return (
    <span className={cx('flex', className)} aria-hidden="true">
      {Array.from({length: total}, (_, index) => (
        <i key={index} className={cx('min-w-0 flex-1 rounded-full transition-colors',
          'duration-(--duration-pv-quick) ease-pv-out', mark, done.includes(index)
            ? 'bg-pv-ink' : index + 1 === step ? 'bg-pv-recipe-now' : 'bg-pv-recipe-ahead')} />
      ))}
    </span>
  );
}

/** A-Opskrift's hero, 221 high on the recipe tint: the photo 160 with its source, the label, the title 40/800 and the
 *  description; at the right one ordered column, 320 wide, standing on the photo's foot: the facts, the portions,
 *  and the primary action at its full width. */
export function RecipeHero({title, label, publisher, description, facts, image, flight, children, action, id,
  compact, cooking}: RecipeHeroProps) {
  if (compact) {
    const {pane, select, done, total, step} = compact;
    return (
      <section id={id} className="flex flex-col gap-2 rounded-pv-widget bg-pv-recipe px-6 py-2.5 shadow-pv-edge">
        <h2 id={id ? `${id}-title` : undefined} className="sr-only">{title}</h2>
        <div className="flex items-center gap-4">
          <span className="shrink-0 text-xl font-extrabold tracking-tight" role="status">{label}</span>
          {/* Beyond twenty 3px marks and their 4px gaps, use just the explicit step count. */}
          {!action && total <= 20 && (
            <StepBar done={done} total={total} step={step} className="w-[140px] shrink-0 gap-1" mark="h-1.5" />
          )}
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-pv-recipe-meta">{facts}</span>
          {action}
          <div className="w-[260px] shrink-0">
            <Segment aria-label="Vis i opskriften" value={pane} onChange={select} className="bg-pv-recipe-ink/10"
              options={[{id: 'steps', label: 'Trin'}, {id: 'ingredients', label: 'Ingredienser'}]} />
          </div>
        </div>
        {children}
      </section>
    );
  }
  if (cooking) {
    // The title stands in the topbar and on the sticky line: what the cook needs here is where the recipe is.
    const {done, total, step} = cooking;
    return (
      <section id={id} aria-labelledby={id ? `${id}-title` : undefined}
        className="flex h-[78px] shrink-0 items-center gap-5 rounded-pv-widget bg-pv-recipe px-6 font-pv text-pv-ink
          shadow-pv-edge">
        <h2 id={id ? `${id}-title` : undefined} className="sr-only">{title}</h2>
        <span className="shrink-0 text-[22px] font-extrabold tracking-[-0.02em]" role="status">{label}</span>
        <StepBar done={done} total={total} step={step} mark="h-2"
          className={cx('min-w-0 flex-1', total > 20 ? 'gap-0.5' : 'gap-1.5')} />
        {facts ? (
          <span className="shrink-0 text-[17px] leading-[22px] font-semibold text-pv-recipe-meta">{facts}</span>
        ) : null}
        {action}
      </section>
    );
  }
  return (
    <section id={id} aria-labelledby={id ? `${id}-title` : undefined}
      className="grid h-[221px] shrink-0 grid-cols-[160px_minmax(0,1fr)_320px] items-center gap-[22px] rounded-pv-widget
        bg-pv-recipe p-6 font-pv text-pv-ink shadow-pv-edge">
      <span className="relative block size-40 overflow-hidden rounded-2xl" data-flight={image ? flight : undefined}>
        <RecipePhoto src={image} eager className="absolute inset-0 size-full rounded-2xl" />
        {publisher ? (
          <small className="absolute bottom-2 left-2 h-7 max-w-[calc(100%-16px)] truncate rounded-pv-pill
            bg-pv-surface px-2.5 py-1 text-[15px] leading-5 font-semibold text-pv-ink-2">{publisher}</small>
        ) : null}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[15px] leading-5 font-semibold text-pv-recipe-ink" role="status">{label}</span>
        <h2 id={id ? `${id}-title` : undefined}
          className="m-0 -mb-[.14em] line-clamp-2 pb-[.14em] text-[40px] leading-[1.05] font-extrabold
            tracking-[-0.025em]">{title}</h2>
        {description ? (
          <span className="line-clamp-2 text-base leading-[22px] text-pv-recipe-meta">{description}</span>
        ) : null}
      </div>
      {/* Alone (while cooking) the facts stand at the hero's edge, on the title's height, not loose at its foot. */}
      <div className={cx('flex h-40 flex-col gap-3', children || action ? 'justify-end' : 'items-end justify-center')}
        data-hero="column">
        {facts ? <span className="text-[17px] leading-[22px] font-semibold text-pv-recipe-meta">{facts}</span> : null}
        {children}
        {action}
      </div>
    </section>
  );
}

// ---- Ingredients ---------------------------------------------------------------------------------------------------

export interface CheckRowProps {
  /** The amount column (»350 ml«); none is »—«. */
  amount: string | null;
  text: string;
  isSelected: boolean;
  onChange: (selected: boolean) => void;
  /** The amount follows a changed portion count (the recipe's brown). */
  scaled?: boolean;
  /** Ticking starts nothing yet: the row reads, it does not press. */
  isDisabled?: boolean;
}

/** An ingredient on A-Opskrift: 48 high, the box (filled when found), the amount in mono and the name; found, the
 *  row greys and is struck through. */
export function CheckRow({amount, text, isSelected, onChange, scaled = false, isDisabled = false}: CheckRowProps) {
  return (
    <TapToggle isSelected={isSelected} onChange={onChange} isDisabled={isDisabled}
      aria-label={amount ? `${amount} ${text}` : text}
      className={cx(pressable, 'grid h-12 w-full shrink-0 grid-cols-[26px_84px_minmax(0,1fr)] items-center gap-2',
        'rounded-pv-pill px-1.5 text-left font-pv text-[17px] font-medium data-[disabled]:opacity-100',
        'not-data-[pv-moved]:data-[pressed]:bg-pv-surface-2', isSelected ? 'text-pv-ink-3' : 'text-pv-ink')}>
      <i className={cx('block size-5 rounded-md transition-colors duration-(--duration-pv-tap)',
        isSelected ? 'bg-pv-recipe-ink shadow-[inset_0_0_0_1.8px_var(--color-pv-recipe-ink)]'
          : 'shadow-[inset_0_0_0_1.8px_rgb(var(--pv-rgb)/.35)]')} aria-hidden="true" />
      {/* The amount's colour follows the portions on the token tween (a colour, never a move). */}
      <span className={cx('truncate font-pv-mono text-base font-medium transition-colors',
        'duration-(--duration-pv-quick) ease-pv-out',
        scaled && amount ? 'text-pv-recipe-scaled' : isSelected ? 'text-pv-ink-3' : 'text-pv-ink')}>
        {amount ?? '—'}</span>
      <span className={cx('min-w-0', isSelected && 'line-through')}>{text}</span>
    </TapToggle>
  );
}

// ---- Steps ---------------------------------------------------------------------------------------------------------

export type StepState = 'done' | 'current' | 'todo';

export interface StepRowProps {
  number: number;
  /** While talking, completed steps with a heading need only their heading. */
  compact?: boolean;
  /** The step's phase (»Hvile og hævning«), when the recipe names one here. */
  heading?: string | null;
  text: string;
  state: StepState;
  onToggle: () => void;
  /** Without a cooking session the step only reads. */
  isInteractive?: boolean;
  /** The step's timer key or running chip: at the right, on the current step beside its large key. */
  timer?: ReactNode;
  /** The current step's one large key (»Næste trin«, on the last one left »Færdig«): it marks the step done. */
  next?: {label: string; last: boolean; onPress: () => void} | null;
}

/** A step on A-Opskrift: the mark (its number, ✓ when done) and the words are both the press that marks it done; a
 *  second press brings it back. The current step stands on the tint with a ring, its words at 24 to be read from the
 *  stove, over one large key to the next step; a done one greys and is struck through.
 *  A change moves only by transform and opacity: the words take their new size at once and a layout animation
 *  carries them there from where and how large they were (the canvas's 250 ms, `quick`), the row and its mark and
 *  timer travel by position, and the tint and ring fade. Nothing animates font-size, padding or a shadow. */
export function StepRow({number, heading, text, state, onToggle, isInteractive = true, timer, compact, next}:
  StepRowProps) {
  const done = state === 'done';
  const current = state === 'current';
  const reduced = useReducedMotion() ?? false;
  const move = reduced ? TRANSITION.reduced : TRANSITION.quick;
  // Reduced motion: no travel, the new size stands at once.
  const layout = !reduced;
  const position = reduced ? false : 'position' as const;
  const mark = (
    <span className={cx('relative flex size-8 items-center justify-center rounded-full font-pv-mono text-[15px]',
      'font-semibold transition-colors duration-[250ms]',
      done ? 'bg-pv-recipe-ink text-pv-on-dark' : current ? 'bg-pv-ink text-pv-on-dark' : 'bg-pv-step-todo text-pv-ink-3')}>
      {/* The number and the ✓ stand on top of each other (no popLayout, which measures and injects a style). */}
      <AnimatePresence initial={false}>
        <motion.span key={done ? 'done' : 'todo'} className="absolute inset-0 flex items-center justify-center" initial={{opacity: 0, scale: 0.6}} animate={{opacity: 1, scale: 1}}
          exit={{opacity: 0, scale: 0.6}}
          transition={reduced ? TRANSITION.reduced : {...TRANSITION.snappy, opacity: TRANSITION.fade}}>
          {done ? '✓' : number}
        </motion.span>
      </AnimatePresence>
    </span>
  );
  const words = (
    <>
      {heading ? (
        // The current step is 28/24, 22/19 beside Chad (never in one jump: the layout animation scales it there).
        <motion.span layout={layout} transition={move} style={{originX: 0, originY: 0}}
          className={cx('font-extrabold decoration-2 transition-colors duration-[250ms] ease-pv-out',
            'motion-reduce:transition-none',
            !current ? 'text-[19px] leading-6' : compact ? 'text-[22px] leading-7'
              : 'text-[28px] leading-[34px] tracking-[-0.015em]', done ? 'text-pv-ink-3 line-through' : '')}>
          {heading}</motion.span>
      ) : null}
      {compact && done && heading ? null : (
        <motion.span layout={layout} transition={move} style={{originX: 0, originY: 0}}
          className={cx('transition-colors duration-[250ms] ease-pv-out', 'motion-reduce:transition-none',
            !current ? 'text-[17px] leading-6' : compact ? 'text-[19px] leading-[1.4]' : 'text-[24px] leading-[34px]',
            current ? 'text-pv-step-now' : done ? 'text-pv-ink-3 line-through' : 'text-pv-ink-2')}>{text}</motion.span>
      )}
    </>
  );
  const label = done ? `Trin ${String(number)} er færdigt` : `Markér trin ${String(number)} færdigt`;
  return (
    <motion.div data-step={number} data-state={state} layout={position} transition={move}
      className={cx('relative grid grid-cols-[36px_minmax(0,1fr)_auto] items-start gap-3.5 rounded-[18px] font-pv',
        !current ? 'px-4 py-1.5' : compact ? 'p-4' : 'p-5')}>
      {/* The current step's tint and ring: a layer under the row that fades (its size is the row's at once). */}
      <motion.span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[18px] bg-pv-recipe
        shadow-[inset_0_0_0_2px_var(--color-pv-recipe-ring)]" initial={false} animate={{opacity: current ? 1 : 0}}
        transition={reduced ? TRANSITION.reduced : TRANSITION.fade} />
      <motion.div layout={position} transition={move} className="relative">
        {isInteractive ? (
          <TapButton aria-label={label} aria-pressed={done} onPress={onToggle}
            className={cx(pressable, '-m-1.5 flex size-11 items-center justify-center rounded-full')}>{mark}</TapButton>
        ) : <span className="-m-1.5 flex size-11 items-center justify-center" aria-hidden="true">{mark}</span>}
      </motion.div>
      {isInteractive ? (
        <TapButton aria-pressed={done} onPress={onToggle}
          className={cx(pressable, 'relative flex min-h-11 flex-col gap-[3px] text-left', next && 'col-span-2')}>
          {words}</TapButton>
      ) : <div className="relative flex min-h-11 flex-col gap-[3px]">{words}</div>}
      {next || timer ? (
        // One place for the keys, so a running timer stays the same press as its step becomes the current one.
        <motion.div layout={position} transition={move}
          className={next ? 'relative col-span-2 col-start-2 mt-2.5 flex gap-3' : 'relative self-center'}>
          {next ? (
            <motion.div key="next" className="flex min-w-0 flex-1" initial={{opacity: 0}} animate={{opacity: 1}}
              transition={reduced ? TRANSITION.reduced : TRANSITION.fade}>
              <TapButton onPress={next.onPress} className={cx(pressable, 'flex h-[68px] min-w-0 flex-1 items-center',
                'justify-center gap-3 rounded-pv-pill bg-pv-ink px-6 font-pv text-[22px] font-bold text-pv-on-dark',
                'data-[pressed]:brightness-[.92]')}>
                {next.last ? <Glyph name="check" size={24} stroke={2.2} /> : null}
                {next.label}
                {next.last ? null : <Glyph name="forward" size={24} stroke={2.2} />}
              </TapButton>
            </motion.div>
          ) : null}
          <Fragment key="timer">{timer}</Fragment>
        </motion.div>
      ) : null}
    </motion.div>
  );
}

export interface StepTimerProps {
  /** »30 min«, »2 t«. */
  duration: string;
  /** On the current step the key says »Start timer · 30 min«; elsewhere it is a grey 48 with the time alone. */
  current: boolean;
  /** Beside the current step's large key: as high as it, and light, so there is one dark key. */
  large?: boolean;
  /** The step's timer is running: the dark chip with its ring and count (the topbar's chip). */
  running?: {count: string; left: number} | null;
  onStart: () => void;
  /** The running chip's press (the Timer page). */
  onOpen?: () => void;
  isDisabled?: boolean;
}

/** A step's timer (Opskrift-TimerKoerer): one tap starts a timer named after the step; while it runs, the step shows
 *  the same chip as the topbar. */
export function StepTimer({duration, current, large = false, running, onStart, onOpen, isDisabled = false}:
  StepTimerProps) {
  const ring = 2 * Math.PI * 9;
  if (running) {
    return (
      <TapButton {...(onOpen ? {onPress: onOpen} : {})} aria-label={`Timer kører · ${running.count}`}
        data-opens="timers"
        className={cx(pressable, 'flex shrink-0 items-center gap-2.5 rounded-pv-pill bg-pv-ink',
          'text-pv-on-dark data-[pressed]:brightness-[.92]', large ? 'h-[68px] pr-6 pl-5' : 'h-11 pr-3.5 pl-2.5')}>
        <svg width={24} height={24} viewBox="0 0 24 24" aria-hidden="true">
          <circle cx={12} cy={12} r={9} fill="none" className="stroke-pv-timer-track" strokeWidth={3} />
          <circle cx={12} cy={12} r={9} fill="none" className="stroke-pv-timer-accent" strokeWidth={3}
            strokeLinecap="round" transform="rotate(-90 12 12)"
            strokeDasharray={`${(ring * Math.max(0, Math.min(1, running.left))).toFixed(1)} ${ring.toFixed(1)}`} />
        </svg>
        <span className={cx('font-pv-mono font-medium tracking-[-0.03em]', large ? 'text-[22px]' : 'text-lg')}>
          {running.count}</span>
      </TapButton>
    );
  }
  return (
    <TapButton onPress={onStart} isDisabled={isDisabled}
      aria-label={`Start timer på ${duration}`}
      className={cx(pressable, 'flex shrink-0 items-center gap-2 rounded-pv-pill font-pv font-semibold',
        'whitespace-nowrap data-[pressed]:brightness-[.92]', large ? 'h-[68px] bg-pv-surface px-6 text-lg text-pv-ink'
          : cx('px-4 text-[15px]', current ? 'h-14 bg-pv-ink text-pv-on-dark' : 'h-12 bg-pv-step-todo text-pv-ink'))}>
      <Glyph name="timer" size={large ? 20 : 18} stroke={2} />
      {current ? `Start timer · ${duration}` : duration}
    </TapButton>
  );
}

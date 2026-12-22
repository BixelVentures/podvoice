// The domain pages' own surfaces (A-Robot, A-Tesla, Robot-Sticky*): the status hero with its art, eyebrow, big
// title, sub line or compact notice and its foot; the »Mere ▾« key and what it opens (a drawer under the hero, or a
// menu under the sticky line); the sticky action line that slides down from the topbar when the hero has scrolled
// away; the robot's progress cells; the room chip with its dot; the options card and its rows (a main choice and the
// fine-tuning under it); the −/+ stepper; a maintenance meter and an event row. Each press is a tap, never a drag's
// release (tap.ts); colours come from the tokens.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useState} from 'react';
import type {ReactNode, Ref} from 'react';
import {useShown} from '../lib/motion/shown';
import {TRANSITION} from '../lib/motion/tokens';
import {MotionList, MotionRow} from './MotionList';
import {RollingText} from './ActionTile';
import {Button, pressable, TapButton} from './Button';
import {Glyph} from './glyphs';
import type {GlyphName} from './glyphs';
import {NoticeSlot} from './Notice';
import type {ShownNotice} from './Notice';
import {segmentWidth} from './Controls';
import {cx, tv} from './tv';

// ---- Status hero -------------------------------------------------------------------------------------------------

/** The hero's surface: the domain's tint, a little warmer while the robot works or the car is live. */
export type HeroSurface = 'robot' | 'robotActive' | 'tesla' | 'teslaLive';
const SURFACE: Record<HeroSurface, string> = {
  robot: 'bg-pv-robot',
  robotActive: 'bg-pv-robot-active',
  tesla: 'bg-pv-tesla',
  teslaLive: 'bg-pv-tesla-live',
};
/** The title's colour: ink, red for a fault, grey for an unknown state, Tesla's deep green while live. */
export type HeroTitleTone = 'ink' | 'danger' | 'muted' | 'teslaOn';
const TITLE: Record<HeroTitleTone, string> = {
  ink: 'text-pv-ink',
  danger: 'text-pv-danger',
  muted: 'text-pv-ink-2',
  teslaOn: 'text-pv-tesla-on',
};

const hero = tv({
  slots: {
    root: 'relative flex shrink-0 flex-col overflow-hidden rounded-pv-widget font-pv text-pv-ink shadow-pv-edge',
    head: 'relative flex justify-between',
    eyebrow: 'text-[15px] font-semibold text-pv-ink-3',
    title: 'm-0 font-extrabold [word-spacing:.1em]',
    sub: 'm-0 font-semibold text-pv-ink-2',
  },
  variants: {
    variant: {
      // Nothing above the foot gives way (shrink-0): a few px more on the wall push the keys into the padding, never
      // clip the sub line (the owner's photo, 6 Dec: »Senest: …« cut at its foot).
      robot: {head: '-mt-1.5 h-8 shrink-0 items-center', title: 'relative mt-2 shrink-0 leading-none tracking-[-0.035em]',
        sub: 'relative mt-3 h-7 shrink-0 truncate text-[19px] leading-7'},
      tesla: {root: 'px-7 py-6', head: 'items-baseline',
        title: 'text-[40px] leading-[1.05] tracking-[-0.03em]', sub: 'mt-1.5 text-[17px] leading-6'},
    },
    size: {S: {}, L: {}},
  },
  compoundVariants: [
    {variant: 'robot', size: 'S', class: {root: 'p-6', title: 'text-[40px]'}},
    {variant: 'robot', size: 'L', class: {root: 'p-8', title: 'text-[56px]'}},
  ],
});

export interface StatusHeroProps {
  /** A-Robot's anatomy or A-Tesla's (padding, title and sub measures). */
  variant: 'robot' | 'tesla';
  surface: HeroSurface;
  /** S 221 (one widget row) or L 458 (two rows). */
  size?: 'S' | 'L';
  /** The dot art, absolutely placed (HeroArcs, HeroCar). */
  art?: ReactNode;
  /** The quiet line over the title (»Ved basen«, »Tilsluttet«). */
  eyebrow: string;
  /** Top right: the K-Fresh chip, or the model's name. */
  corner?: ReactNode;
  title: string;
  titleTone?: HeroTitleTone;
  /** The line under the title (battery, area, time). Tesla: its status lines, one under the other (the access, the
   *  charge and the range). */
  sub?: string | readonly string[];
  /** Tesla: a key under the sub line (»Opdater« for a car that sleeps or is away). */
  action?: ReactNode;
  /** A compact K-Notice in the sub line's place (Robot) or under it (Tesla). */
  notice?: ShownNotice | null;
  /** Tesla's big number at the top right. */
  big?: ReactNode;
  /** The hero's foot: actions and progress (Robot), metrics (Tesla). */
  footer?: ReactNode;
  id?: string;
  'aria-label'?: string;
  ref?: Ref<HTMLElement>;
  [data: `data-${string}`]: string | undefined;
}

/** A domain page's hero (A-Robot, A-Tesla): tinted, its dot art at the right, the state as a big title. */
export function StatusHero({variant, surface, size = 'S', art, eyebrow, corner, title, titleTone = 'ink', sub,
  action, notice = null, big, footer, ref, ...rest}: StatusHeroProps) {
  const slots = hero({variant, size});
  // A notice over the keys needs a little more room than the sub line it replaces, or it stands against them.
  const crowded = variant === 'robot' && size === 'S' && !!notice && !!footer;
  const height = crowded ? 249 : size === 'S' ? 221 : 458;
  // One line as it always was; Tesla's lines one under the other (each a line of its own).
  const lines = typeof sub === 'string' ? [] : (sub ?? []).filter(Boolean);
  const subLine = typeof sub === 'string' ? (sub ? <p className={slots.sub()} data-hero-sub="">{sub}</p> : null)
    : lines.length ? (
      <div className="flex flex-col">
        {lines.map((line, index) => (
          <p key={index} className={slots.sub({class: index > 0 ? 'mt-0' : ''})} data-hero-sub="">{line}</p>
        ))}
      </div>
    ) : null;
  const noticeLine = notice ? (
    <div className={cx('relative h-10', variant === 'robot' ? 'mt-2.5' : 'z-1 mt-3')}>
      <NoticeSlot compact notice={notice} />
    </div>
  ) : null;
  return (
    <section {...rest} ref={ref} className={slots.root({class: SURFACE[surface]})} style={{height}}>
      {art}
      <div className={slots.head()}>
        <span className={slots.eyebrow()}>{eyebrow}</span>
        {corner}
      </div>
      {variant === 'robot' ? (
        <>
          <h2 className={slots.title({class: TITLE[titleTone]})} aria-live="polite">{title}</h2>
          {noticeLine ?? subLine}
        </>
      ) : (
        <>
          <div className="relative z-1 mt-2 flex max-w-[470px] flex-col">
            <h2 className={slots.title({class: TITLE[titleTone]})} aria-live="polite">{title}</h2>
            {subLine}
            {action ? <div className="mt-4 flex">{action}</div> : null}
          </div>
          {noticeLine}
        </>
      )}
      {big}
      {footer ? <div className={cx('relative mt-auto', variant === 'tesla' && 'z-1')}>{footer}</div> : null}
    </section>
  );
}

/** A-Tesla's big number at the hero's top right (»81 %«), in mono. `size` S (the default) sits under the tesla
 *  anatomy's corner; L is the robot L anatomy's (the kit's hero rules): on the title's line, its baseline on the
 *  title's (121), 32 from the right. `tone` danger is a battery that is nearly empty. */
export function HeroBig({value, unit = ' %', tone = 'ink', size = 'S'}: {value: string; unit?: string;
  tone?: 'ink' | 'muted' | 'teslaOn' | 'danger'; size?: 'S' | 'L'}) {
  return (
    <span className={cx('absolute font-pv-mono text-[64px] leading-[0.85] font-medium',
      size === 'L' ? 'top-[70px] right-8' : 'top-[60px] right-7',
      'tracking-[-0.07em] whitespace-nowrap', tone === 'ink' ? 'text-pv-ink' : tone === 'muted' ? 'text-pv-ink-3'
        : tone === 'danger' ? 'text-pv-danger' : 'text-pv-tesla-on')} data-hero-big={size}>
      {value}<span className="text-[32px]">{unit}</span>
    </span>
  );
}

/** One metric at the hero's foot: `rolling` rolls a changed value in (A-Tesla's access words, »Låst« → »Låser op…»);
 *  `alert` puts the amber dot before a value that asks for something (unlocked, the trunk open). */
export interface HeroMetric {
  value: string;
  label: string;
  rolling?: boolean;
  alert?: boolean;
}

/** A-Tesla's metrics at the hero's foot: the value in mono, its name quiet beside it. `stacked` puts them one under
 *  the other (two fit the 56 of the keys beside them), so the hero's keys keep their room whatever the words. */
export function HeroMetrics({items, stacked = false}: {items: readonly HeroMetric[]; stacked?: boolean}) {
  if (!items.length) return null;
  return (
    <dl className={cx('m-0 flex min-w-0', stacked ? 'flex-col gap-0.5' : 'gap-7')}>
      {items.map(item => (
        <div key={item.label} className="flex min-w-0 items-baseline gap-2" data-metric={item.label}
          data-value={item.value}>
          <dd className={cx('m-0 flex items-baseline gap-2 font-pv-mono text-[22px] font-medium',
            'tracking-[-0.04em] whitespace-nowrap', stacked && 'leading-[26px]')}>
            {item.alert ? (
              <i className="block size-2.5 flex-none self-center rounded-full bg-pv-warning" data-alert=""
                aria-hidden="true" />
            ) : null}
            {item.rolling ? <RollingText text={item.value} /> : item.value}
          </dd>
          <dt className="order-1 text-[15px] whitespace-nowrap text-pv-ink-3">{item.label}</dt>
        </div>
      ))}
    </dl>
  );
}

/** A domain hero's foot (A-Robot, A-Tesla): what it says at the left (`lead`: the progress, the metrics) and its
 *  keys at the right (`actions`, 12 apart, the primary last). One row, centred on the keys' line. */
export function HeroFooter({lead, actions}: {lead?: ReactNode; actions?: ReactNode}) {
  return (
    <div className="flex items-center gap-3" data-hero-footer="">
      <div className="flex min-w-0 flex-1 items-center">{lead}</div>
      {actions ? <div className="flex shrink-0 items-center gap-3">{actions}</div> : null}
    </div>
  );
}

/** A-Robot's progress: 25 cells over 220 px and the share in mono (only from a reported value, never a guess). */
export function ProgressCells({percent, label}: {percent: number; label: string}) {
  const filled = Math.round(Math.max(0, Math.min(100, percent)) / 4);
  return (
    <div className="flex items-center gap-3">
      <div className="grid w-[220px] grid-cols-[repeat(25,minmax(0,1fr))] gap-0.5" role="img" aria-label={label}>
        {Array.from({length: 25}, (_, index) => (
          <i key={index} className={cx('block h-2 rounded-[2px]',
            index < filled ? 'bg-pv-robot-progress' : 'bg-pv-robot-progress/16')} />
        ))}
      </div>
      <span className="font-pv-mono text-base font-medium" aria-hidden="true">{label}</span>
    </div>
  );
}

// ---- »Mere ▾« ----------------------------------------------------------------------------------------------------

export interface MoreKeyProps {
  isExpanded: boolean;
  onPress: () => void;
  /** The hero's key (56, ringed, white when open) or the sticky line's K-Btn kant 44. */
  size?: 56 | 44;
  /** The id of what it opens. */
  controls?: string;
  label?: string;
}

/** »Mere ▾«: the hero's second key; the chevron turns when what it opens is open. */
export function MoreKey({isExpanded, onPress, size = 56, controls, label = 'Mere'}: MoreKeyProps) {
  const reduced = useReducedMotion() ?? false;
  return (
    <TapButton onPress={onPress} aria-expanded={isExpanded} {...(controls ? {'aria-controls': controls} : {})}
      className={cx(pressable, 'inline-flex shrink-0 items-center gap-2 rounded-pv-pill font-pv font-semibold',
        'text-pv-ink data-[pressed]:brightness-[.92]',
        size === 56 ? 'h-14 pr-[18px] pl-[22px] text-[17px] shadow-[inset_0_0_0_1.5px_rgb(var(--pv-rgb)/.14)]'
          : 'h-11 pr-3.5 pl-[18px] text-base shadow-[inset_0_0_0_1.5px_rgb(var(--pv-rgb)/.2)]',
        isExpanded && size === 56 ? 'bg-pv-entry' : 'bg-transparent')}>
      {label}
      <motion.span className="inline-flex" initial={false} animate={{rotate: isExpanded ? 180 : 0}}
        transition={reduced ? {duration: 0} : {type: 'tween', duration: 0.24, ease: 'easeOut'}}>
        <Glyph name="chevronDown" size={18} stroke={2.2} />
      </motion.span>
    </TapButton>
  );
}

// ---- What »Mere ▾« opens -----------------------------------------------------------------------------------------

/** One action in »Mere«: plain (white, ringed), fare (Afslut) or amber (a stop that is running, »Stop moppevask«). */
export interface MenuAction {
  id: string;
  label: string;
  icon?: GlyphName;
  tone?: 'plain' | 'fare' | 'amber';
  onPress: () => void;
  isDisabled?: boolean;
  /** Sent and waiting for the device (styling only; it stays pressable). */
  busy?: boolean;
}
export interface MenuGroup {
  id: string;
  title: string;
  actions: readonly MenuAction[];
}

const drawerAction = tv({
  base: [pressable, 'inline-flex h-14 items-center gap-2.5 rounded-pv-pill font-pv text-base font-semibold',
    'data-[pressed]:brightness-[.92] data-[busy]:animate-pv-pulse motion-reduce:data-[busy]:animate-none'],
  variants: {
    tone: {
      plain: 'bg-pv-entry text-pv-ink shadow-[inset_0_0_0_1.5px_rgb(var(--pv-rgb)/.14)]',
      fare: 'bg-pv-entry text-pv-danger shadow-[inset_0_0_0_2px_var(--color-pv-danger)]',
      amber: 'bg-pv-notice-action text-pv-notice-action-ink shadow-[inset_0_0_0_2px_var(--color-pv-warning)]',
    },
    icon: {true: 'pr-[22px] pl-4', false: 'px-[22px]'},
  },
});

/** A-Robot's »Mere« fold under the hero (Robot-Mere: »fold-ud«): a group per kind (Rengøring, Basen), each a quiet
 * label over its keys. It folds open from height 0 while it fades in, and closes the same way, on the kit's one list
 * motion (MotionRow: the smooth spring, the opacity a tween), so what is under it (»Denne tur« and the rest) glides
 * down and back up with it instead of jumping. The hero's 20 px gap is taken back by the fold's own margin, so a
 * closed fold leaves the page exactly as it was. */
export function ActionDrawer({id, groups, isOpen}: {id: string; groups: readonly MenuGroup[]; isOpen: boolean}) {
  return (
    <MotionList>
      {isOpen && groups.length ? (
        <MotionRow key="drawer" className="-mt-5">
          <div id={id} role="group" aria-label="Flere handlinger"
            className="flex flex-col gap-3 rounded-[20px] bg-pv-surface p-4 font-pv shadow-pv-edge">
            {groups.map((group, index) => (
              <div key={group.id} className="flex flex-col gap-3" role="group" aria-label={group.title}>
                {index ? <i className="block h-px bg-pv-ink/8" aria-hidden="true" /> : null}
                <span className="text-[15px] font-semibold text-pv-ink-3">{group.title}</span>
                <div className="flex flex-wrap gap-2">
                  {group.actions.map(action => (
                    <TapButton key={action.id} onPress={action.onPress} data-action-id={action.id}
                      isDisabled={action.isDisabled ?? false} data-busy={action.busy ? 'true' : undefined}
                      className={drawerAction({tone: action.tone ?? 'plain', icon: !!action.icon})}>
                      {action.icon ? <Glyph name={action.icon} size={22} stroke={1.8} /> : null}
                      {action.label}
                    </TapButton>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </MotionRow>
      ) : null}
    </MotionList>
  );
}

/** Robot-Sticky-Mere: the same groups as a menu right under the sticky line (K-Btn 44, full width). */
export function ActionMenu({id, groups, isOpen, className}: {id: string; groups: readonly MenuGroup[];
  isOpen: boolean; className?: string}) {
  const reduced = useReducedMotion() ?? false;
  return (
    <AnimatePresence initial={false}>
      {isOpen && groups.length ? (
        // It grows from its key (the sticky line's »Mere ▾« above its right corner): .96 to 1 on the nav spring while
        // it fades in, and back to .98 while it fades out; nothing under it moves.
        <motion.div key="menu" id={id} role="group" aria-label="Flere handlinger"
          initial={reduced ? {opacity: 0} : {opacity: 0, scale: 0.96}} animate={{opacity: 1, scale: 1}}
          exit={reduced ? {opacity: 0} : {opacity: 0, scale: 0.98}}
          transition={reduced ? TRANSITION.reduced : {...TRANSITION.nav, opacity: TRANSITION.fade}}
          className={cx('flex w-[352px] origin-top-right flex-col gap-2 rounded-[20px] bg-pv-surface p-4 font-pv',
            'shadow-pv-float', className)}>
          {groups.map(group => (
            <div key={group.id} className="flex flex-col gap-2" role="group" aria-label={group.title}>
              <span className="px-1 pt-1.5 text-[15px] font-bold text-pv-ink-3">{group.title}</span>
              {group.actions.map(action => (
                <Button key={action.id} size={44} variant={action.tone === 'fare' ? 'fare' : 'sekundaer'}
                  className={cx('w-full', action.tone === 'amber' && 'bg-pv-notice-action text-pv-notice-action-ink')}
                  isDisabled={action.isDisabled ?? false} busy={action.busy ?? false} data-action-id={action.id}
                  onPress={action.onPress}>
                  {action.label}
                </Button>
              ))}
            </div>
          ))}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

// ---- Sticky action line ------------------------------------------------------------------------------------------

export interface StickyLineProps {
  /** The hero has scrolled out: the line is down. */
  isShown: boolean;
  /** The domain's tint. */
  surface: 'robot' | 'tesla' | 'recipe';
  /** The status dot's colour (the domain's dot, red on a fault, grey when unknown). */
  dot: 'robot' | 'danger' | 'grey' | 'ok' | 'amber' | 'recipe';
  title: string;
  sub?: string;
  /** The hero's primary action, as K-Btn 44 (Tesla: its two keys). */
  primary?: ReactNode;
  /** »Mere ▾« and what it opens (an ActionMenu, placed under the line by the caller). */
  more?: ReactNode;
  label: string;
  className?: string;
}

const DOTS = {robot: 'bg-pv-robot-dot', danger: 'bg-pv-danger', grey: 'bg-pv-grey', ok: 'bg-pv-ok',
  amber: 'bg-pv-warning', recipe: 'bg-pv-recipe-ring'} as const;
const SURFACES = {robot: 'bg-pv-robot', tesla: 'bg-pv-tesla', recipe: 'bg-pv-recipe'} as const;

/** Robot-Sticky: a 72-px line under the topbar (radius 0 above, 20 below) that slides down over 240 ms when the hero
 * scrolls out, and up again when it returns. It repeats the hero's status, its primary action and »Mere ▾«. */
export function StickyLine({isShown, surface, dot, title, sub, primary, more, label, className}: StickyLineProps) {
  const reduced = useReducedMotion() ?? false;
  return (
    <AnimatePresence initial={false}>
      {isShown ? (
        <motion.div key="sticky" role="region" aria-label={label}
          className={cx('flex h-[72px] items-center gap-4 rounded-b-pv-l pr-3 pl-5 font-pv text-pv-ink',
            'shadow-pv-float',
            SURFACES[surface], className)}
          initial={reduced ? {opacity: 0} : {y: '-100%', opacity: 0}}
          animate={{y: 0, opacity: 1}}
          exit={reduced ? {opacity: 0} : {y: '-100%', opacity: 0}}
          transition={reduced ? TRANSITION.reduced : {type: 'tween', duration: 0.24, ease: 'easeOut'}}>
          <span className={cx('size-3 flex-none rounded-full', DOTS[dot])} aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-xl leading-[26px] font-extrabold">{title}</span>
            {sub ? <span className="truncate text-[15px] leading-5 text-pv-ink-3">{sub}</span> : null}
          </span>
          {/* The hero's order (its foot: »Mere« then the primary key at the right): a key keeps its place on scroll. */}
          {more}
          {primary}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

// ---- Room chip ---------------------------------------------------------------------------------------------------

/** A-Robot's room: 64 high, a dot and the name; chosen it is black with a check mark in the dot's place (one rule for
 * a choice, owner 22 Dec: chosen is black, and has a check where several can be). Static (»Denne tur«), it is the
 * same look without a press. */
export function DotChip({label, isSelected, onPress, isDisabled = false, isStatic = false, isLocked = false,
  ...data}: {
  label: string;
  isSelected: boolean;
  onPress?: () => void;
  isDisabled?: boolean;
  isStatic?: boolean;
  /** Locked (»Rum« during a clean): not pressable; a chosen chip keeps its full look, the others are faded. */
  isLocked?: boolean;
  [data: `data-${string}`]: string | undefined;
}) {
  const look = cx('flex h-16 min-w-0 items-center gap-2.5 rounded-[20px] px-[18px] text-left font-pv',
    'text-base font-semibold transition-[scale,background-color,color] duration-300',
    isSelected ? 'bg-pv-ink text-pv-on-dark' : 'bg-pv-surface text-pv-ink');
  const content = (
    <>
      {/* The mark's box is the same for both, so the name keeps its place when the room is chosen. */}
      <span className="grid size-5 flex-none place-items-center" aria-hidden="true">
        {isSelected ? <Glyph name="check" size={20} stroke={2.4} />
          : <i className="block size-2.5 rounded-full bg-pv-ink/20" />}
      </span>
      {/* A long name (»Svend's Værelse«) wraps to two lines in the 64 chip, never cut. */}
      <span className="line-clamp-2 min-w-0 leading-5 break-words">{label}</span>
    </>
  );
  if (isStatic) return <span {...data} className={look}>{content}</span>;
  return (
    <TapButton {...data} aria-pressed={isSelected} isDisabled={isDisabled || isLocked}
      {...(onPress ? {onPress} : {})}
      className={cx(pressable, look, 'data-[pressed]:brightness-[.92]',
        isLocked && isSelected && 'data-[disabled]:opacity-100')}>
      {content}
    </TapButton>
  );
}

// ---- Options card ------------------------------------------------------------------------------------------------

/** A-Robot's »Rengøringsvalg« card: rows on hairlines, 12 above and below, 24 at the sides. */
export function OptionsCard({children, className, ...rest}: {children: ReactNode; className?: string;
  'aria-label'?: string; 'aria-labelledby'?: string; role?: string}) {
  return (
    <div {...rest} className={cx('flex flex-col rounded-pv-widget bg-pv-surface px-6 py-3 font-pv shadow-pv-edge',
      className)}>
      {children}
    </div>
  );
}

/** One choice in the options card: the main one (Type: 20/800, keys 56) or a fine-tuning (15/600 grey, keys 44). */
export function SettingRow({label, labelId, main = false, children, hidden}: {
  label: string;
  labelId: string;
  main?: boolean;
  children: ReactNode;
  hidden?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-pv-ink/7 py-3.5 last:border-b-0" hidden={hidden}>
      <span id={labelId} className={main ? 'text-xl font-extrabold text-pv-ink'
        : 'text-[15px] font-semibold text-pv-ink-3'}>{label}</span>
      {children}
    </div>
  );
}

// ---- Stepper -----------------------------------------------------------------------------------------------------

// A number that rolls: the new value comes in from below when it grows (from above when it shrinks) while the old
// one leaves the other way, on `quick` with a fade; reduced motion only fades. Never on first paint. Both stand
// absolutely in the field (no popLayout: its measuring and injected style cost a frame on the wall).
function RollingValue({value, text}: {value: number | null; text: string}) {
  const reduced = useReducedMotion() ?? false;
  const [shown, setShown] = useState({text, value, up: true});
  if (shown.text !== text) {
    setShown({text, value, up: value === null || shown.value === null || value >= shown.value});
  }
  const from = reduced ? 0 : shown.up ? 18 : -18;
  return (
    <AnimatePresence initial={false} custom={from}>
      <motion.span key={text} data-value={text} className="absolute inset-0 block before:content-[attr(data-value)]"
        custom={from}
        variants={{enter: (y: number) => ({y, opacity: 0}), shown: {y: 0, opacity: 1},
          leave: (y: number) => ({y: -y, opacity: 0})}}
        initial="enter" animate="shown" exit="leave"
        transition={reduced ? TRANSITION.reduced : {...TRANSITION.quick, opacity: TRANSITION.fade}} />
    </AnimatePresence>
  );
}

export interface StepperProps {
  /** The number; null shows »—«. */
  value: number | null;
  /** How the number reads (»21,5°«); the plain number by default. */
  format?: (value: number) => string;
  /** Not in effect now (the climate is off): the number greys. */
  muted?: boolean;
  onDecrement: () => void;
  onIncrement: () => void;
  decrementLabel: string;
  incrementLabel: string;
  /** False at the minimum (or while the control cannot act): the key dims and does not press. */
  canDecrement?: boolean;
  canIncrement?: boolean;
  /** Asked for and on its way: the value pulses until the device shows it. */
  isPending?: boolean;
  /** 48 (the default: 48 keys, the value in 28 px mono) or 44: a Segment 44's twin among a card's segments, so they
   *  line up (Tesla's Klima): its track, 44 keys, the value in the segment's 16/600 words, and two of the card's
   *  `slots` wide (segmentWidth), as wide as a Fra/Til segment in the same rule. */
  size?: 48 | 44;
  /** Size 44: the card's segment slots (segmentSlots); the stepper takes two of them. */
  slots?: number;
}

/** The kit's one −/value/+ (A-Tesla »Temperatur«, A-Opskrift's portions, Natskærm and Forstyr ikke's times), one
 *  look everywhere: round 48 keys on a quiet pill (the ink at
 *  6 %, so it reads on a white card and on the recipe tint alike) around the value in 28 px mono, which rolls up or
 *  down with each change. Every key is a 48 hit area with the kit's press look; at the min/max it dims. */
export function Stepper({value, format = String, muted = false, onDecrement, onIncrement, decrementLabel,
  incrementLabel, canDecrement = true, canIncrement = true, isPending = false, size = 48, slots = 2}: StepperProps) {
  const small = size === 44;
  const key = cx(pressable, 'rounded-full bg-pv-surface font-pv-mono font-medium text-pv-ink shadow-pv-edge',
    small ? 'size-11 text-xl' : 'size-12 text-2xl');
  const text = value === null ? '—' : format(value);
  return (
    <div className={cx('grid items-center rounded-pv-pill p-1', small
      ? 'max-w-full grid-cols-[44px_minmax(0,1fr)_44px] gap-1 bg-pv-line'
      : 'w-fit grid-cols-[48px_92px_48px] bg-pv-ink/6')}
      style={small ? {width: segmentWidth(2, slots)} : undefined} data-stepper-size={String(size)}>
      <TapButton className={key} aria-label={decrementLabel} isDisabled={!canDecrement}
        onPress={onDecrement}>−</TapButton>
      {/* The value as text, announced; the rolling numbers draw it (their own text is a pseudo-element, so while
          one leaves and the next comes the value still reads once). */}
      <span aria-live="polite" className="sr-only">{text}</span>
      <span aria-hidden="true" className={cx('relative block overflow-hidden text-center', small
        ? 'h-11 font-pv text-base leading-11 font-semibold'
        : 'h-9 font-pv-mono text-[28px] leading-9 font-medium tracking-[-0.05em]',
      muted ? 'text-pv-ink-3' : 'text-pv-ink',
      isPending && 'animate-pv-pulse motion-reduce:animate-none')}>
        <RollingValue value={value} text={text} />
      </span>
      <TapButton className={key} aria-label={incrementLabel} isDisabled={!canIncrement}
        onPress={onIncrement}>+</TapButton>
    </div>
  );
}

// ---- Maintenance task, event row --------------------------------------------------------------------------------

/** One maintenance task (A-Robot »Vedligehold«; owner, 22 Dec): what to do, and when; red when it is due, amber when it
 *  is near. */
export function CareRow({title, when, due}: {title: string; when: string; due: boolean}) {
  return (
    <div role="listitem" className="flex gap-3.5 font-pv" data-care={due ? 'due' : 'soon'}>
      <i aria-hidden="true" className={cx('mt-[7px] block size-2.5 flex-none rounded-full',
        due ? 'bg-pv-danger' : 'bg-pv-warning')} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[17px] leading-6 font-bold">{title}</span>
        <span className="text-[15px] leading-5 text-pv-ink-3">{when}</span>
      </span>
    </div>
  );
}

/** One event: when in mono (none in a list whose detail says when: the robot's trips), what in bold, the detail quiet,
 *  and an action beside. The last row of a list has no line under it. */
export function EventRow({time, title, detail, action}: {time?: string; title: string; detail?: string;
  action?: ReactNode}) {
  return (
    <div className="flex items-center gap-3 border-b border-pv-ink/7 pb-3 font-pv" data-event-row="">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {time ? <span className="font-pv-mono text-[15px] font-medium text-pv-ink-3">{time}</span> : null}
        <span className="text-[17px] font-bold">{title}</span>
        {detail ? <span className="text-[15px] text-pv-ink-3">{detail}</span> : null}
      </div>
      {action}
    </div>
  );
}

// ---- »Seneste hændelser« (the owner's 27 Nov ruling for every event log) ------------------------------------------
// At most 5 at first; the kit's »Vis flere« adds 5 at a time and hides when there is nothing more. The list lives in
// the screen's own ScrollArea (no scroller of its own) and grows in place: the new rows open from height 0 on the
// smooth spring while they fade in (the kit's MotionList; what was there stays put). Leaving the screen starts it at
// 5 again.

export const EVENT_PAGE = 5;

/** How many rows a list shows, `step` more per »Vis flere«; back to `step` once its screen is out of sight. */
export function useEventPages(step = EVENT_PAGE): [number, () => void] {
  const shown = useShown();
  const [limit, setLimit] = useState(step);
  // Out of sight it starts over (decided in render from this render's facts, not in an effect).
  if (!shown && limit !== step) setLimit(step);
  return [limit, () => {
    setLimit(count => count + step);
  }];
}

export interface EventItem {
  key: string;
  /** None when the detail says when. */
  time?: string;
  title: string;
  detail?: string;
  action?: ReactNode;
}

export function EventList({rows, more, onMore, loading = false}: {
  rows: readonly EventItem[];
  /** The source has more than these rows. */
  more: boolean;
  onMore: () => void;
  /** The next page is being read (the key shows it; the rows already shown stay). */
  loading?: boolean;
}) {
  return (
    <>
      <div className="flex flex-col gap-3.5 [&>:last-child_[data-event-row]]:border-0 [&>:last-child_[data-event-row]]:pb-0"
        data-event-list="">
        <MotionList>
          {rows.map(row => (
            <MotionRow key={row.key}>
              <EventRow {...(row.time ? {time: row.time} : {})} title={row.title} {...(row.detail ? {detail: row.detail} : {})}
                {...(row.action ? {action: row.action} : {})} />
            </MotionRow>
          ))}
        </MotionList>
      </div>
      {more ? (
        <Button variant="kant" size={44} className="self-start" busy={loading} onPress={onMore}
          data-event-more="">
          Vis flere
        </Button>
      ) : null}
    </>
  );
}

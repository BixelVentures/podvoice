// K-ActionTile: one surface that is a status and its action (Tesla's doors, the robot's base). The press runs the
// action and the feedback happens in the surface: calm (nothing to do), attention (something should be done),
// busy (sending: it fills from the left, three dots), done (confirmed: ✓) and error (outcome unknown).
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import type {ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {pressable, TapButton} from './Button';
import {Glyph} from './glyphs';
import type {GlyphName} from './glyphs';
import {cx, tv} from './tv';

export type ActionTone = 'calm' | 'attention' | 'busy' | 'done' | 'error';

const tile = tv({
  slots: {
    root: [pressable, 'relative flex h-44 w-full flex-col justify-between overflow-hidden rounded-[22px] px-[18px]',
      'pt-[18px] pb-4 text-left font-pv'],
    icon: 'flex size-11 items-center justify-center rounded-pv-s',
  },
  variants: {
    tone: {
      calm: {root: 'bg-pv-surface text-pv-ink shadow-[inset_0_0_0_1.5px_rgb(var(--pv-rgb)/.10)]',
        icon: 'bg-pv-surface-2 text-pv-ink'},
      attention: {root: 'bg-pv-warning-tint text-pv-notice-action-ink shadow-[inset_0_0_0_2px_var(--color-pv-warning)]',
        icon: 'bg-pv-notice-action text-pv-attention-icon'},
      busy: {root: 'bg-pv-ink text-pv-on-dark', icon: 'bg-white/12 text-pv-on-dark'},
      done: {root: 'bg-pv-ok text-pv-on-danger', icon: 'bg-white/18 text-pv-on-danger'},
      error: {root: 'bg-pv-danger-tint text-pv-notice-error-ink shadow-[inset_0_0_0_2px_var(--color-pv-danger)]',
        icon: 'bg-pv-entry text-pv-danger'},
    },
  },
});

export function ActionTile({label, value, hint = '', icon, tone, onPress, className, height, isDisabled, ...data}: {
  label: string;
  value: string;
  hint?: string;
  icon: GlyphName;
  tone: ActionTone;
  onPress?: () => void;
  className?: string;
  /** The surface's height when its card gives it more than 176 (A-Tesla's Adgang: 196). */
  height?: number;
  isDisabled?: boolean;
  [data: `data-${string}`]: string | undefined;
}) {
  const {root, icon: iconBox} = tile({tone});
  const reduced = useReducedMotion() ?? false;
  return (
    <TapButton {...data} className={root({className})} aria-label={`${label}: ${value}. ${hint}`}
      isDisabled={isDisabled ?? false} {...(height ? {style: {height}} : {})}
      data-busy={tone === 'busy' ? 'true' : undefined} {...(onPress ? {onPress} : {})}>
      {tone === 'busy' && !reduced ? (
        // Sending: the surface fills from the left, again and again, until the outcome is known (canvas 1.6 s).
        <i className="absolute inset-0 block origin-left scale-x-0 animate-pv-sweep bg-white/14" aria-hidden="true" />
      ) : null}
      <span className="relative flex w-full items-start justify-between">
        <span className={iconBox()}>
          {tone === 'done' ? (
            // Confirmed: the ✓ pops in on the snappy spring.
            <motion.span className="block" initial={reduced ? {opacity: 0} : {scale: 0.6, opacity: 0}}
              animate={{scale: 1, opacity: 1}} transition={reduced ? TRANSITION.reduced : TRANSITION.snappy}>
              <Glyph name="check" size={24} stroke={2.6} />
            </motion.span>
          ) : <Glyph name={icon} size={24} stroke={1.8} />}
        </span>
        {tone === 'busy' ? (
          <span className="flex gap-1 pt-[18px]" aria-hidden="true">
            {[0, 150, 300].map(delay => (
              <i key={delay}
                className="block size-1.5 animate-pv-pulse rounded-full bg-current motion-reduce:animate-none"
                style={{animationDelay: `${String(delay)}ms`}} />
            ))}
          </span>
        ) : null}
      </span>
      <span className={cx('relative flex flex-col')}>
        <span className="text-[15px] leading-5 opacity-80">{label}</span>
        <span className="truncate text-2xl leading-[30px] font-extrabold tracking-[-0.01em]">{value}</span>
        <span className="h-5 truncate text-[15px] leading-5 font-semibold opacity-85">{hint}</span>
      </span>
    </TapButton>
  );
}

// ---- Stacked (A-Tesla »Adgang«, the owner's 27 Nov ruling) --------------------------------------------------------
// The same surface laid flat at the card's full width, one above the other, so the words have room: the icon, the
// name, the observed state (rolling to a new one), a quiet line (the age, »Venter på bilen«, »Bilen låste ikke«) and
// the action at its right (a key-like pill: what a press does; a spinner while it is on its way). Nothing is cut: the
// line under the state runs under the action too.

/** Lock and trunk drawn to morph: the shackle lifts out of the lock, the trunk's hatch swings up (smooth spring). */
const MORPH = {
  lock: {
    still: 'M5 11h14v10H5z',
    closed: 'M7 11V7a5 5 0 0 1 10 0v4',
    open: 'M7 11V7a5 5 0 0 1 9.6 -2v0',
  },
  trunk: {
    still: 'M16 8H8L5 12L2 13V17H17M5 17a2 2 0 0 0 4 0M15 17a2 2 0 0 0 4 0',
    closed: 'M16 8L18 10L20 12L22 13L22 17L17 17',
    open: 'M16 8L17 9L21 4L17 9L17 17L17 17',
  },
} as const;

export function AccessGlyph({kind, open, size = 24}: {kind: keyof typeof MORPH; open: boolean; size?: number}) {
  const reduced = useReducedMotion() ?? false;
  const shape = MORPH[kind];
  return (
    <svg className="block shrink-0" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"
      data-glyph={`${kind}-${open ? 'open' : 'closed'}`}>
      <path d={shape.still} />
      <motion.path initial={false} animate={{d: open ? shape.open : shape.closed}}
        transition={reduced ? TRANSITION.reduced : TRANSITION.smooth} />
    </svg>
  );
}

/** A word that changes cross-fades and rolls a little (up), the old one leaving upwards; never on first paint. */
export function RollingText({text, className}: {text: string; className?: string}) {
  const reduced = useReducedMotion() ?? false;
  return (
    <span className={cx('grid', className)}>
      <AnimatePresence initial={false}>
        <motion.span key={text} className="col-start-1 row-start-1 whitespace-nowrap"
          initial={reduced ? {opacity: 0} : {opacity: 0, y: '40%'}} animate={{opacity: 1, y: '0%'}}
          exit={reduced ? {opacity: 0} : {opacity: 0, y: '-40%'}}
          transition={reduced ? TRANSITION.reduced : {...TRANSITION.quick, opacity: TRANSITION.fade}}>
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

const row = tv({
  slots: {
    root: [pressable, 'relative grid min-h-[104px] w-full flex-1 grid-cols-[44px_minmax(0,1fr)_auto]',
      'content-center items-center gap-x-3.5 overflow-hidden rounded-[22px] px-[18px] py-3.5 text-left font-pv'],
    icon: 'col-start-1 row-span-2 row-start-1 flex size-11 items-center justify-center self-center rounded-pv-s',
    key: ['col-start-3 row-start-1 flex h-10 min-w-10 items-center justify-center rounded-full px-4',
      'text-[15px] font-bold'],
  },
  variants: {
    tone: {
      calm: {root: 'bg-pv-surface text-pv-ink shadow-[inset_0_0_0_1.5px_rgb(var(--pv-rgb)/.10)]',
        icon: 'bg-pv-surface-2 text-pv-ink', key: 'bg-pv-ink text-pv-on-dark'},
      attention: {root: 'bg-pv-warning-tint text-pv-notice-action-ink shadow-[inset_0_0_0_2px_var(--color-pv-warning)]',
        icon: 'bg-pv-notice-action text-pv-attention-icon', key: 'bg-pv-notice-action-ink text-pv-on-danger'},
      busy: {root: 'bg-pv-ink text-pv-on-dark', icon: 'bg-white/12 text-pv-on-dark', key: 'px-2'},
      done: {root: 'bg-pv-ok text-pv-on-danger', icon: 'bg-white/18 text-pv-on-danger', key: ''},
      error: {root: 'bg-pv-danger-tint text-pv-notice-error-ink shadow-[inset_0_0_0_2px_var(--color-pv-danger)]',
        icon: 'bg-pv-entry text-pv-danger', key: 'bg-pv-danger text-pv-on-danger'},
    },
    // The action's key at rest: the dark primary (the default), or K-Btn's outline secondary (kant) for the
    // surface's lesser action beside a primary one (the Tesla hero's trunk beside its lock).
    keyVariant: {primaer: {}, kant: {}},
    // regular: the 104 surface; compact: a 72 one (a hero's foot): the name, or the quiet line when there is one,
    // over the state in 20/800, no line of its own under them.
    size: {
      regular: {},
      compact: {root: 'min-h-[72px] grid-cols-[44px_minmax(0,1fr)_auto] gap-x-3 px-3.5 py-2.5'},
    },
  },
  compoundVariants: [
    {tone: 'calm', keyVariant: 'kant',
      class: {key: 'bg-transparent text-pv-ink shadow-[inset_0_0_0_1.5px_rgb(var(--pv-rgb)/.2)]'}},
  ],
  defaultVariants: {keyVariant: 'primaer', size: 'regular'},
});

/** The spinner of a pending action: a quarter arc turning (stilled to a ring by reduced motion). */
export function Spinner({size = 22}: {size?: number}) {
  return (
    <svg className="block animate-spin motion-reduce:animate-none" width={size} height={size} viewBox="0 0 24 24"
      fill="none" aria-hidden="true" data-spinner="">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".22" strokeWidth="2.4" />
      <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export function ActionRow({label, value, detail = '', action = null, icon, glyph, tone, onPress, isDisabled,
  keyVariant = 'primaer', size = 'regular', ...data}: {
  label: string;
  /** The observed state (»Låst«), or the action on its way (»Låser…«). */
  value: string;
  /** The quiet line: the age of a value the car is not reporting now, the pending step, the outcome. */
  detail?: string;
  /** What a press does (»Lås op«); null: nothing to do now. */
  action?: string | null;
  icon?: GlyphName;
  /** A drawn icon instead of a glyph (AccessGlyph). */
  glyph?: ReactNode;
  tone: ActionTone;
  onPress?: () => void;
  isDisabled?: boolean;
  /** The action key's look at rest: primaer (dark) or kant (outline); the feedback tones are the same for both. */
  keyVariant?: 'primaer' | 'kant';
  /** regular 104, or compact 72 (a hero's foot): the quiet line takes the name's place over the state. */
  size?: 'regular' | 'compact';
  [data: `data-${string}`]: string | undefined;
}) {
  const slots = row({tone, keyVariant, size});
  const compact = size === 'compact';
  const reduced = useReducedMotion() ?? false;
  const said = [`${label}: ${value}.`, detail ? `${detail}.` : '', action && tone !== 'busy' ? `${action}.` : ''];
  return (
    <TapButton {...data} className={slots.root()} aria-label={said.filter(Boolean).join(' ')}
      isDisabled={isDisabled ?? false} data-tone={tone} data-busy={tone === 'busy' ? 'true' : undefined}
      {...(onPress ? {onPress} : {})}>
      {tone === 'busy' && !reduced ? (
        <i className="absolute inset-0 block origin-left scale-x-0 animate-pv-sweep bg-white/14" aria-hidden="true" />
      ) : null}
      <span className={slots.icon({class: 'relative'})}>
        {tone === 'done' ? (
          <motion.span className="block" initial={reduced ? {opacity: 0} : {scale: 0.6, opacity: 0}}
            animate={{scale: 1, opacity: 1}} transition={reduced ? TRANSITION.reduced : TRANSITION.snappy}>
            <Glyph name="check" size={24} stroke={2.6} />
          </motion.span>
        ) : (glyph ?? (icon ? <Glyph name={icon} size={24} stroke={1.8} /> : null))}
      </span>
      <span className="relative col-start-2 row-start-1 flex min-w-0 flex-col">
        {compact ? (
          <RollingText text={detail || label}
            className={cx('text-[15px] leading-5', detail ? 'font-semibold opacity-85' : 'opacity-80')} />
        ) : <span className="text-[15px] leading-5 opacity-80">{label}</span>}
        <RollingText text={value} className={compact ? 'text-xl leading-[26px] font-extrabold tracking-[-0.01em]'
          : 'text-2xl leading-[30px] font-extrabold tracking-[-0.01em]'} />
      </span>
      {tone === 'busy' ? (
        <span className={slots.key({class: 'relative'})} data-action-key="pending"><Spinner /></span>
      ) : action && tone !== 'done' ? (
        <span className={slots.key({class: 'relative'})} data-action-key="">{action}</span>
      ) : null}
      {compact ? null : (
        <RollingText text={detail || ' '}
          className="relative col-start-2 col-end-4 row-start-2 text-[15px] leading-5 font-semibold opacity-85" />
      )}
    </TapButton>
  );
}

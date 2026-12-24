// The Timer screen's surfaces (design canvas A-Timer, Timer-pause, Timer-faerdig; the old wall's draft card):
// `TimerFace` is the dark card of one timer (the coral ring is remaining / known total, the time in mono 88 with
// »af 10:00« under it, the kicker, the 48 px title, the line under it and its K-Btn 56 actions), `TimerDraft` is the
// dark card a new timer is chosen on (−/+ a minute around the dial, four presets, »Start timer«), and `RecentTimers`
// is the light card »Tidligere timere« (»Justér før start«: a tap fills the draft). Material: running pulses
// inwards, paused stands still and faint, done is full and the ring blinks; still with reduced motion and while the
// screen waits out of sight. Coral is the ring, the material and the alarm key's filled surface (with ink on it, the
// kit's contrast pair); words on the dark card are always on-dark, so no state puts coral text on coral cells.
// Presentational: every press is the caller's.
import {motion, useReducedMotion, useTransform} from 'motion/react';
import type {MotionValue} from 'motion/react';
import type {ReactNode, Ref} from 'react';
import {useShown} from '../lib/motion/shown';
import {TRANSITION} from '../lib/motion/tokens';
import {RollingDigits} from '../lib/motion/value';
import {ClockTime} from './ClockTime';
import {pressable, TapButton} from './Button';
import {Glyph} from './glyphs';
import {cx} from './tv';

export type TimerTone = 'koerer' | 'pause' | 'faerdig';

export interface TimerFaceProps {
  tone: TimerTone;
  /** The countdown (»8:42«, »0:00«). */
  time: string;
  /** »af 10:00« under the time (empty: none). */
  total?: string;
  /** Remaining / known total, 0–100 (a motion value follows the deadline); null: the total is not known. */
  progress: MotionValue<number> | number | null;
  kicker: string;
  title: string;
  /** The line under the title (»Færdig kl. 14.39«); hidden but kept when it repeats the title. */
  sub?: string;
  /** From an hour up: »1 t 29 min«, its numbers large (64) and its units small. */
  long?: boolean;
  /** The card's K-Btn 56 actions. */
  actions?: ReactNode;
  /** Opt-in (the owner, 6 Dec): ±1 min as two quiet round keys inside the ring, either side of »af 10:00«, so the
   *  card's actions hold only its primary key. */
  stepper?: TimerStepperProps;
  /** A line for the outcome of the last press, and the last-known mark. */
  note?: ReactNode;
  className?: string;
  ref?: Ref<HTMLElement>;
  [data: `data-${string}`]: string | undefined;
}

// The dotted material at the right: coral cells radiating from the right edge (asset drawn from the canvas's own
// loop), masked in where the title and its lines end, so the cells stand beside the words, never behind them.
function Material({tone}: {tone: TimerTone}) {
  const reduced = useReducedMotion() ?? false;
  const shown = useShown();
  const breathes = tone === 'koerer' && !reduced && shown;
  return (
    <motion.span
      key={breathes ? 'breathes' : 'still'}
      aria-hidden="true"
      className="pointer-events-none absolute top-0 right-0 h-[458px] w-[520px] bg-[url(/assets/timer/timer-material.svg)]
        bg-size-[520px_458px] bg-right bg-no-repeat 
        [mask-image:linear-gradient(90deg,transparent_400px,#0004_452px,#0009_486px,#000_518px)]"
      initial={{opacity: tone === 'pause' ? 0.3 : tone === 'faerdig' ? 0.9 : 0.55}}
      animate={breathes ? {opacity: [0.4, 0.6, 0.4]} : {opacity: tone === 'pause' ? 0.3 : tone === 'faerdig' ? 0.9
        : 0.55}}
      transition={breathes ? TRANSITION.ambient(2) : {duration: 0}}
    />
  );
}

function Ring({progress, done}: {progress: TimerFaceProps['progress']; done: boolean}) {
  const reduced = useReducedMotion() ?? false;
  const shown = useShown();
  const pulses = done && !reduced && shown;
  const value = typeof progress === 'number' || progress === null ? null : progress;
  const offset = useTransform(() => 100 - (value ? value.get() : typeof progress === 'number' ? progress : 0));
  return (
    <svg viewBox="0 0 340 340" className="absolute inset-0 size-[340px] -rotate-90" aria-hidden="true">
      <circle className="fill-none stroke-pv-dark-2" strokeWidth={22} cx="170" cy="170" r="150" />
      <motion.circle
        key={pulses ? 'pulses' : 'still'}
        className={cx('fill-none stroke-pv-timer-accent [stroke-dasharray:100_100]', progress === null && 'invisible')}
        strokeWidth={22} strokeLinecap="round" cx="170" cy="170" r="150" pathLength={100}
        style={{strokeDashoffset: done ? 0 : offset}}
        {...(pulses ? {animate: {opacity: [1, 0.45, 1]}, transition: {duration: 1.6, ease: 'easeInOut',
          repeat: Infinity}} : {})}
      />
    </svg>
  );
}

// »1 t 29 min« inside the ring: the numbers in the clock's own figures, the units quiet beside them.
function LongTime({time}: {time: string}) {
  return (
    <span className="flex h-[88px] items-center">
      <span className="flex items-baseline gap-1.5">
        {time.split(' ').map((part, index) => /\d/.test(part)
          ? <span key={index} className={cx('text-[64px]', index > 0 && 'ml-1.5')}>{part}</span>
          : <span key={index} className="text-[24px] font-semibold tracking-normal">{part}</span>)}
      </span>
    </span>
  );
}

export function TimerFace({tone, time, total = '', progress, kicker, title, sub = '', long = false, actions, note,
  stepper, className, ref, ...data}: TimerFaceProps) {
  const done = tone === 'faerdig';
  return (
    <motion.article
      {...data}
      ref={ref}
      data-darkest=""
      className={cx('relative grid h-[458px] shrink-0 grid-cols-[340px_minmax(0,1fr)] items-center gap-10',
        'overflow-hidden rounded-[24px] bg-pv-dark p-8 font-pv text-pv-on-dark',
        'shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)] group-data-[link=offline]/host:opacity-55', className)}
      data-tone={tone}
    >
      <Material tone={tone} />
      <div className="relative z-[1] size-[340px]">
        <Ring progress={progress} done={done} />
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5" aria-hidden="true">
          <span className="text-[88px] leading-none font-semibold tracking-[-0.05em] whitespace-nowrap
            tabular-nums">
            {long ? <LongTime time={time} /> : <RollingDigits text={time} still={2} />}
          </span>
          {total && !stepper ? <span className="text-[17px] text-pv-on-dark-3">{total}</span> : null}
          {/* With the stepper the total stands between its keys (below), at the same place. */}
          {stepper ? <span className="h-11" /> : null}
        </div>
        {stepper ? <TimerStepper {...stepper} total={total} /> : null}
      </div>
      <div className="relative z-[1] flex min-w-0 flex-col gap-3">
        <span className="text-[17px] font-semibold wrap-anywhere text-pv-on-dark-3">{kicker}</span>
        {/* »Tiden er gået« is the widest title: a hair smaller, it ends inside the card's padding. The card's own
            colour lies behind the title, so no cell stands behind its words however far it reaches. */}
        <span className={cx(done ? 'text-[46px]' : 'text-[48px]', 'relative self-start leading-[48.96px] font-extrabold',
          'tracking-[-0.03em] whitespace-nowrap text-pv-on-dark [word-spacing:.1em]',
          'before:absolute before:inset-0 before:-z-1 before:bg-pv-dark',
          'before:shadow-[0_0_10px_10px_var(--color-pv-dark)]')} data-timer-title="">{title}</span>
        {sub ? <span className={cx('text-[18px] text-pv-on-dark-2', sub === title && 'invisible')}>{sub}</span>
          : null}
        {actions ? <div className="mt-5 flex flex-wrap gap-2.5" role="group" aria-label="Betjen timer">{actions}</div>
          : null}
        {note}
      </div>
    </motion.article>
  );
}

const ROUND = cx(pressable, 'flex size-16 items-center justify-center rounded-full bg-pv-ink-2 text-pv-on-dark',
  'data-[pressed]:brightness-[.92]');
const PRESET = cx(pressable, 'flex h-16 flex-1 items-center justify-center rounded-pv-pill bg-pv-ink-2 text-[17px]',
  'font-semibold text-pv-on-dark data-[pressed]:brightness-[.92] aria-pressed:bg-pv-on-dark aria-pressed:text-pv-ink');

const STEP = cx(pressable, 'flex size-11 items-center justify-center rounded-full bg-pv-on-dark/10 text-pv-on-dark',
  'data-[pressed]:bg-pv-on-dark/20 data-[pressed]:brightness-100 data-[busy]:animate-pv-pulse',
  'motion-reduce:data-[busy]:animate-none');

export interface TimerStepperProps {
  onMinus: () => void;
  onPlus: () => void;
  minusDisabled?: boolean;
  plusDisabled?: boolean;
  minusBusy?: boolean;
  plusBusy?: boolean;
}

/** A running timer's ±1 min inside its ring (TimerFace `stepper`): − · »af 10:00« · +, quiet beside the primary key. */
function TimerStepper({onMinus, onPlus, minusDisabled = false, plusDisabled = false, minusBusy = false,
  plusBusy = false, total}: TimerStepperProps & {total: string}) {
  return (
    // A long total (»af 12 t 39 min«) stands closer to its keys, so they stay inside the ring.
    <div className={cx('absolute inset-x-0 top-[232px] flex items-center justify-center',
      total.length > 12 ? 'gap-1' : 'gap-3')} role="group" aria-label="Justér tid">
      <TapButton className={STEP} aria-label="1 minut mindre" isDisabled={minusDisabled}
        data-busy={minusBusy ? 'true' : undefined} onPress={onMinus}>
        <Glyph name="minus" size={20} stroke={1.9} />
      </TapButton>
      <span className="min-w-[72px] text-center text-[17px] text-pv-on-dark-3" aria-hidden="true">{total}</span>
      <TapButton className={STEP} aria-label="1 minut mere" isDisabled={plusDisabled}
        data-busy={plusBusy ? 'true' : undefined} onPress={onPlus}>
        <Glyph name="plus" size={20} stroke={1.9} />
      </TapButton>
    </div>
  );
}

export interface TimerDraftProps {
  /** The chosen time (»5:00«) and its unit line (»min : sek«). */
  time: string;
  unit: string;
  long?: boolean;
  presets: {minutes: number; chosen: boolean; onPress: () => void}[];
  onMinus: () => void;
  onPlus: () => void;
  onStart: () => void;
  minusDisabled?: boolean;
  plusDisabled?: boolean;
  draftDisabled?: boolean;
  startDisabled?: boolean;
  busy?: boolean;
  note?: ReactNode;
  className?: string;
  ref?: Ref<HTMLFormElement>;
}

/** The new timer's card (the old wall's »Ny timer«, the dark draft card), as tall as the running face (L 458). */
export function TimerDraft({time, unit, long = false, presets, onMinus, onPlus, onStart, minusDisabled = false,
  plusDisabled = false, draftDisabled = false, startDisabled = false, busy = false, note, className,
  ref}: TimerDraftProps) {
  return (
    <form
      ref={ref}
      data-darkest=""
      className={cx('relative flex h-[458px] shrink-0 flex-col gap-6 rounded-[24px] bg-pv-dark p-8 font-pv',
        'text-pv-on-dark',
        'shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)] group-data-[link=offline]/host:opacity-55', className)}
      aria-label="Ny timer"
      aria-busy={busy}
      onSubmit={event => {
        event.preventDefault();
        if (!startDisabled) onStart();
      }}
    >
      <div className="flex h-[200px] items-center justify-center gap-6">
        <TapButton className={ROUND} aria-label="1 minut mindre" isDisabled={minusDisabled} onPress={onMinus}>
          <Glyph name="minus" size={30} stroke={1.6} />
        </TapButton>
        <div className="flex size-[200px] flex-col items-center justify-center rounded-full
          shadow-[inset_0_0_0_3px_var(--color-pv-ink-2)]">
          <output className={cx('leading-none font-semibold tracking-[-0.04em]',
            long ? 'text-[44px]' : 'text-[64px]')} aria-live="polite" aria-label="Valgt tid">
            <ClockTime time={time} /></output>
          <span className="mt-2 text-[15px]">{unit}</span>
        </div>
        <TapButton className={ROUND} aria-label="1 minut mere" isDisabled={plusDisabled} onPress={onPlus}>
          <Glyph name="plus" size={30} stroke={1.6} />
        </TapButton>
      </div>
      <div className="flex gap-4" role="group" aria-label="Faste tider">
        {presets.map(preset => (
          <TapButton key={preset.minutes} className={PRESET} aria-pressed={preset.chosen}
            data-minutes={String(preset.minutes)} isDisabled={draftDisabled} onPress={preset.onPress}>
            {`${String(preset.minutes)} min`}
          </TapButton>
        ))}
      </div>
      <TapButton type="submit" className={cx(pressable, 'flex h-16 items-center justify-center gap-3 rounded-pv-pill',
        'bg-pv-surface text-[20px] font-semibold text-pv-ink data-[pressed]:brightness-[.92]')}
        isDisabled={startDisabled} data-busy={busy ? 'true' : undefined}>
        <Glyph name="play" size={22} />
        Start timer
      </TapButton>
      {/* The outcome line sits in the card's foot, so the card keeps its L height. */}
      {note ? <div className="absolute inset-x-8 bottom-1">{note}</div> : null}
    </form>
  );
}

export interface RecentTimersProps {
  choices: {seconds: number; time: string; label: string}[];
  isDisabled?: boolean;
  onChoose: (seconds: number) => void;
  className?: string;
}

/** »Tidligere timere«: the product's own history, newest first (»Seneste«, »Tidligere«); a tap fills the draft.
 *  The card follows its content (never an empty lower half), and its chips keep full contrast while a timer runs:
 *  they wait (no press), they are not greyed out. */
export function RecentTimers({choices, isDisabled = false, onChoose, className}: RecentTimersProps) {
  return (
    <section className={cx('flex shrink-0 flex-col gap-3.5 rounded-[24px] bg-pv-surface p-6 font-pv',
      'text-pv-ink shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)]', className)} aria-labelledby="timer-recent-title">
      <h2 id="timer-recent-title" className="text-2xl font-extrabold">Tidligere timere</h2>
      <div className="flex flex-wrap gap-2.5" role="group" aria-label="Tidligere timere">
        {choices.map(choice => (
          <TapButton key={choice.seconds}
            className={cx(pressable, 'flex h-14 flex-col items-start justify-center rounded-pv-pill bg-pv-surface-2',
              'px-[22px] data-[pressed]:brightness-[.92] data-[disabled]:opacity-100')}
            data-recent-seconds={String(choice.seconds)}
            aria-label={`${choice.time}, ${choice.label}. Justér før start`}
            isDisabled={isDisabled}
            onPress={() => {
              onChoose(choice.seconds);
            }}>
            <ClockTime time={choice.time} className="text-[18px] leading-tight font-semibold" />
            <span className="text-[15px] leading-tight font-medium text-pv-ink-2">{choice.label}</span>
          </TapButton>
        ))}
      </div>
    </section>
  );
}

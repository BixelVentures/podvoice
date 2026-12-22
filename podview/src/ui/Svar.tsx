// A-SvarKort and SvarK-Spec (design canvas): the answer card, its media and the »Tidligere svar« list beside it. One
// card per answer (as tall as its content; padding 32, radius 24, the domain's tone and its
// corner dots): a header (type glyph 20 · label
// 15/600 · time 15 mono), follow-ups in the same card with the newest on top, the title 44/48, the question 17/24, a
// media surface (white, radius 20, padding 32) and the actions (K-Btn 56, 16 apart). Spacing only 8 · 16 · 24 · 32.
// »Svarkort · bygges« is the same card with quietly pulsing blocks in the title's and the media's places, so
// nothing jumps when the content arrives. The answer forms (A-Svar's) are media bodies of their own. Presentational:
// every press is the caller's; texts are the answer's own.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import type {ReactNode} from 'react';
import {useCallback, useId, useLayoutEffect, useRef} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {ClockTime} from './ClockTime';
import {Button, pressable, TapButton} from './Button';
import {Glyph} from './glyphs';
import {MotionList, MotionRow} from './MotionList';
import {PendingDots} from './SheetRows';
import type {FilledName, GlyphName} from './glyphs';
import {assignRef, ScrollArea} from './ScrollArea';
import {cx} from './tv';

// The answer's tone: the domain's surface (as the widgets) and its material's dots; answers without a domain are ink,
// fainter.
export type SvarTone = 'svar' | 'vejr' | 'musik' | 'lys' | 'robot';
export const SVAR_TONE: Record<SvarTone, {bg: string; dot: string; dots: number}> = {
  svar: {bg: 'bg-pv-answer', dot: 'var(--color-pv-ink)', dots: 0.22},
  vejr: {bg: 'bg-pv-weather', dot: 'var(--color-pv-weather-dot)', dots: 0.5},
  musik: {bg: 'bg-pv-music', dot: '#B4532A', dots: 0.5},
  lys: {bg: 'bg-pv-light', dot: 'var(--color-pv-light-dot)', dots: 0.5},
  robot: {bg: 'bg-pv-robot', dot: 'var(--color-pv-robot-dot)', dots: 0.5},
};

// The corner dots: square cells on a 9 px grid that grow towards the top right corner (up to 6 px), as the widget
// material, under a soft radial mask.
const CORNER = (() => {
  const dots: {x: number; y: number; w: number}[] = [];
  for (let y = 4.5; y < 120; y += 9) {
    for (let x = 4.5; x < 280; x += 9) {
      const w = Math.max(0, 6 - Math.hypot(280 - x, y) * 0.02);
      if (w > 0.8) dots.push({x: +(x - w / 2).toFixed(1), y: +(y - w / 2).toFixed(1), w: +w.toFixed(1)});
    }
  }
  return dots;
})();

const MASK = 'radial-gradient(120% 100% at 100% 0, #000 35%, transparent 80%)';

function CornerDots({tone}: {tone: SvarTone}) {
  const {dot, dots} = SVAR_TONE[tone];
  return (
    <svg className="pointer-events-none absolute top-0 right-0" width={280} height={120} viewBox="0 0 280 120"
      aria-hidden="true" style={{opacity: dots, maskImage: MASK, WebkitMaskImage: MASK}}>
      {CORNER.map(d => <rect key={`${String(d.x)}-${String(d.y)}`} x={d.x} y={d.y} width={d.w} height={d.w} rx={1}
        fill={dot} />)}
    </svg>
  );
}

// A block that breathes quietly while the answer is built (opacity .5 ↔ 1 over 1.4 s; still under reduced motion).
function Skeleton({className, label}: {className: string; label?: string}) {
  const reduced = useReducedMotion() ?? false;
  return (
    <motion.i className={cx('block bg-[rgb(var(--pv-rgb)/.07)]', className)}
      {...(label ? {role: 'status', 'aria-label': label} : {'aria-hidden': true})}
      initial={false} animate={reduced ? {opacity: 0.75} : {opacity: [0.5, 1, 0.5]}}
      transition={reduced ? TRANSITION.reduced : {duration: 1.4, ease: 'easeInOut', repeat: Infinity}} />
  );
}

export interface SvarFollowUp {
  id: string;
  question: string;
  answer: string;
  time: string;
}

export interface SvarCardProps {
  illustrated?: boolean;
  tone?: SvarTone;
  icon: GlyphName;
  /** »Resultat · 8. nov.«, »Fakta«, »Vejr · i morgen«: the answer's type in its own words. */
  kind: string;
  time: string;
  title: string;
  /** What was asked, shown as »…«. */
  question?: string;
  /** A text answer: the title is the answer itself (32/40 · 700) and there is no media. */
  long?: boolean;
  /** Follow-ups in the same card, newest first: each a short question and its answer. */
  followUps?: readonly SvarFollowUp[];
  /** »Svarkort · bygges«: the title and the media wait in their own places. */
  building?: boolean;
  /** A full-width reading view of this card. The caller owns the choice and the adjacent column. */
  reading?: {id: string; current: boolean; expanded: boolean; hidden: boolean;
    collapseLabel: string; toggle: () => void};
  /** A K-Notice above the title (afbrudt, offline, fejl). */
  notice?: ReactNode;
  /** The media surface (SvarMedia or a form); none for a text answer. */
  children?: ReactNode;
  /** K-Btn 56s. */
  actions?: ReactNode;
  /** A card that replaces another on a shown screen enters (Svar-Ny): it rises 18 px over 420 ms, the title and
   *  the media follow 80 and 160 ms later. Never on a screen's first paint (the caller's choice). */
  enter?: boolean;
  className?: string;
  'data-answer-id'?: string;
  'data-answer-family'?: string;
  'data-answer-state'?: string;
}

export function SvarCard({tone = 'svar', icon, kind, time, title, question, long = false, followUps = [],
  illustrated = false, building = false, reading, notice, children, actions, enter = false, className, ...data
}: SvarCardProps) {
  const reduced = useReducedMotion() ?? false;
  // Svar-Ny's `in`, `in2` and `in3` on the kit's motion tokens: 18 px up on the smooth spring with the short fade, the
  // title and the media 80 and 160 ms after the card. Reduced motion: the opacity only, short.
  const rise = (delay: number) => (enter ? {
    initial: reduced ? {opacity: 0} : {opacity: 0, y: 18},
    animate: {opacity: 1, y: 0},
    transition: reduced ? TRANSITION.reduced : {...TRANSITION.smooth, opacity: {...TRANSITION.fade, delay}, delay},
  } : {});
  const follow = followUps.length > 0;
  const titleSize = illustrated ? 'text-[38px] leading-[42px] font-extrabold tracking-[-0.03em]'
    : follow ? 'text-[32px] leading-9 font-extrabold tracking-[-0.03em]'
    : long ? 'text-[32px] leading-10 font-bold tracking-[-0.02em]'
      : 'text-[44px] leading-[48px] font-extrabold tracking-[-0.03em]';
  return (
    <motion.article aria-label={building ? 'Svarer…' : kind} data-answer-card="" hidden={reading?.hidden}
      data-answer-key={reading?.id} data-answer-current={reading?.current}
      {...data} {...rise(0)}
      className={cx('relative flex-none flex-col overflow-hidden rounded-[24px]', reading?.hidden ? 'hidden' : 'flex',
        reading ? 'w-full' : 'w-[736px]',
        '@max-[540px]/session:w-full @max-[540px]/session:p-6',
        'p-8 font-pv text-pv-ink shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)]',
        SVAR_TONE[building ? 'svar' : tone].bg,
        className)}>
      <CornerDots tone={building ? 'svar' : tone} />
      <header className="relative flex h-8 flex-none items-center gap-2">
        <Glyph name={building ? 'answer' : icon} size={20} />
        <span className="truncate text-[15px] font-semibold text-pv-ink-2">{building ? 'Svarer…' : kind}</span>
        <time className="flex-none text-[15px] font-medium text-pv-ink-3">{time}</time>
        {reading ? (
          <Button size="round" variant="lys" className="ml-auto" icon={reading.expanded ? 'collapse' : 'expand'}
            aria-label={reading.expanded ? reading.collapseLabel : 'Fuld skærm'}
            aria-expanded={reading.expanded} onPress={reading.toggle} />
        ) : null}
      </header>
      {/* A follow-up and a notice open in the card (A-SvarKort: »opfølgning … i SAMME kort«) on the kit's one list
          motion: the card grows with them on the smooth spring, so the answer under them glides down. */}
      <MotionList>
        {followUps.map(item => (
          <MotionRow key={item.id} className="relative flex-none">
            <div data-follow-up=""
              className="flex flex-col gap-2 border-b border-[rgb(var(--pv-rgb)/.12)] pt-6 pb-6">
              <span className="text-[15px] font-semibold text-pv-ink-2">
                {`»${item.question}« `}
                <time className="font-medium text-pv-ink-3">{item.time}</time>
              </span>
              <span className="text-[32px] leading-9 font-extrabold tracking-[-0.025em] wrap-break-word">
                {item.answer}
              </span>
            </div>
          </MotionRow>
        ))}
        {notice ? (
          <MotionRow key="notice" className="relative flex-none"><div className="pt-6">{notice}</div></MotionRow>
        ) : null}
      </MotionList>
      {building ? <Skeleton className="mt-6 h-12 w-[56%] flex-none rounded-xl" />
        : <motion.h2 className={cx('relative mt-6 flex-none wrap-break-word',
          !illustrated && !reading?.expanded && 'max-w-[640px]', titleSize,
          '@max-[540px]/session:text-[30px] @max-[540px]/session:leading-9')} {...rise(0.08)}>
          {title}</motion.h2>}
      {question ? (
        <p className="relative mt-2 flex-none truncate text-[17px] leading-6 text-pv-ink-2">{`»${question}«`}</p>
      ) : null}
      <motion.div className={cx('relative flex flex-col',
        long && !building ? 'mt-0' : illustrated ? 'mt-3' : 'mt-6')} {...rise(0.16)}>
        {building ? <Skeleton className="h-[280px] rounded-[20px]" label="Svaret bygges" /> : children}
      </motion.div>
      {actions && !building ? <div className="relative mt-6 flex flex-none flex-wrap gap-4">{actions}</div> : null}
    </motion.article>
  );
}

/** The media surface: white, radius 20, padding 32, as tall as what it holds (the card grows with it). */
export function SvarMedia({children, className, dark = false}: {children: ReactNode; className?: string;
  dark?: boolean}) {
  return (
    <ScrollArea gutter={false} {...(dark ? {'data-daylight': ''} : {})}
      className={cx('min-h-0 flex-1 rounded-[20px] p-8', dark ? 'bg-pv-dark text-pv-on-dark'
      : 'bg-pv-entry shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)]', className)}>
      {children}
    </ScrollArea>
  );
}

const MD = 'rounded-[20px] bg-pv-entry shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)]';

export interface SvarFact {
  id: string;
  label: string;
  value: string;
  detail?: string;
}

/** Fakta: tiles side by side (16 apart, padding 24), the value in 56. */
export function SvarFacts({facts}: {facts: readonly SvarFact[]}) {
  const cols = Math.min(3, Math.max(1, facts.length));
  return (
    <ScrollArea as="dl" className="grid min-h-0 flex-1 gap-4 @max-[540px]/session:grid-cols-1!"
      style={{gridTemplateColumns: `repeat(${String(cols)}, minmax(0,1fr))`}}>
      {facts.map(fact => (
        <div key={fact.id} className={cx(MD, 'flex min-h-[200px] flex-col justify-between gap-4 p-6',
          '@max-[540px]/session:min-h-0 @max-[540px]/session:gap-2 @max-[540px]/session:p-4')}>
          <dt className="text-[15px] font-semibold text-pv-ink-3">{fact.label}</dt>
          <dd className={cx('font-semibold wrap-anywhere', fact.value.length > 9
            ? 'text-[36px] leading-[1.05] tracking-[-0.03em]' : 'text-[56px] leading-[.95] tracking-[-0.045em]')}>
            {fact.value}
          </dd>
          {fact.detail ? <dd className="text-[15px] leading-5 text-pv-ink-2">{fact.detail}</dd> : <dd />}
        </div>
      ))}
    </ScrollArea>
  );
}

/** Resultat: the dark score surface (at least 320 tall, so a card's scoreboard keeps its size); each team a disc
 *  with its tag, its name and its scorers. */
export function SvarScore({home, away, compact = false}: {
  home: {name: string; tag: string; score: number | null; scorers?: string};
  away: {name: string; tag: string; score: number | null; scorers?: string};
  compact?: boolean;
}) {
  const known = home.score !== null && away.score !== null;
  const team = (side: typeof home) => (
    <div className="flex min-w-0 flex-col items-center gap-2">
      <span className="flex size-24 items-center justify-center rounded-full bg-pv-on-dark text-[22px] font-extrabold
        text-pv-ink" aria-hidden="true">{side.tag}</span>
      <span className="text-center text-[22px] font-bold wrap-break-word">{side.name}</span>
      {side.scorers ? <span className="text-center text-[15px] text-[rgba(247,246,243,.7)]">{side.scorers}</span>
        : null}
    </div>
  );
  return (
    <div data-daylight=""
      className="grid min-h-[320px] grid-cols-[1fr_auto_1fr] items-center rounded-[20px] bg-pv-dark px-8 py-8
      text-pv-on-dark" role="group" aria-label={known ? `${home.name} ${String(home.score)}, ${away.name} `
        + String(away.score) : `${home.name} mod ${away.name}`}>
      {team(home)}
      <span className={cx('leading-[.85] font-semibold tracking-[-0.05em] whitespace-nowrap',
        compact ? 'text-[120px]' : 'text-[144px]', '@max-[540px]/session:text-[72px]')} aria-hidden="true">
        {known ? <>{String(home.score)}<span
          className="mx-[.08em] tracking-normal text-[rgba(247,246,243,.35)]">–</span>{String(away.score)}</>
          : <span className="text-[64px] tracking-[-0.04em]">mod</span>}
      </span>
      {team(away)}
    </div>
  );
}

/** Billede med kilde: the picture square (332), its caption and its credit beside it. */
export function SvarImage({image, caption, credit}: {image: ReactNode; caption: string; credit: string}) {
  return (
    <figure className="flex h-[332px] gap-6 @max-[540px]/session:h-[264px]">
      <div className="aspect-square h-full max-w-[60%] flex-none overflow-hidden rounded-[20px] bg-pv-placeholder
        [&>img]:size-full [&>img]:object-cover">{image}</div>
      <figcaption className="flex min-w-0 flex-col justify-end gap-2">
        <span className="text-[17px] leading-[1.4]">{caption}</span>
        <span className="text-[15px] font-semibold text-pv-ink-3">{credit}</span>
      </figcaption>
    </figure>
  );
}

export interface SvarEvent {
  id: string;
  time: ReactNode;
  label: string;
  detail?: string;
}

/** Tidslinje: the time, a ring on a line, the event and its detail. */
export function SvarTimeline({events}: {events: readonly SvarEvent[]}) {
  return (
    <ScrollArea as="ol" className="flex min-h-0 flex-col">
      {events.map((event, index) => (
        <li key={event.id} className="grid min-h-[84px] grid-cols-[96px_24px_1fr] gap-4">
          <span className="pt-0.5 text-[22px] font-semibold">
            {typeof event.time === 'string' ? <ClockTime time={event.time} /> : event.time}</span>
          <span className="relative block" aria-hidden="true">
            <i className="absolute top-2 left-[7px] block size-2.5 rounded-full
              shadow-[inset_0_0_0_2px_var(--color-pv-ink)]" />
            {index < events.length - 1 ? <i className="absolute top-6 bottom-0 left-[11px] block w-0.5
              bg-[rgb(var(--pv-rgb)/.2)]" /> : null}
          </span>
          <span className="flex flex-col gap-0.5 pb-4">
            <span className="text-[20px] font-extrabold">{event.label}</span>
            {event.detail ? <span className="text-base text-pv-ink-3">{event.detail}</span> : null}
          </span>
        </li>
      ))}
    </ScrollArea>
  );
}

export interface SvarNode {
  id: string;
  label: string;
  detail?: string;
}

/** Enkelt diagram and numbered points: black numbered discs with a part and its explanation (with a picture). */
export function SvarNodes({nodes, image}: {nodes: readonly SvarNode[]; image?: ReactNode}) {
  return (
    <div className="flex gap-6">
      {image ? <div className="min-h-[280px] w-[360px] flex-none overflow-hidden rounded-[20px]
        bg-pv-placeholder @max-[540px]/session:w-[40%]
        [&>img]:size-full [&>img]:object-cover">{image}</div> : null}
      <ScrollArea as="ol" className="flex min-w-0 flex-1 flex-col gap-3">
        {nodes.map((node, index) => (
          <li key={node.id} className="flex items-start gap-3.5">
            <span className="flex size-8 flex-none items-center justify-center rounded-full bg-pv-dark
              text-[15px] font-semibold text-pv-on-dark">{String(index + 1)}</span>
            <span className="flex min-w-0 flex-col">
              <span className="text-[19px] font-extrabold wrap-break-word">{node.label}</span>
              {node.detail ? <span className="text-[15px] leading-[1.35] text-pv-ink-3">{node.detail}</span> : null}
            </span>
          </li>
        ))}
      </ScrollArea>
    </div>
  );
}

export interface SvarChoice {
  id: string;
  title: string;
  detail?: string;
  meta?: string;
}

/** Valgmuligheder: tiles of 168 (three across); the chosen one white with a 3 px ink ring. */
export function SvarChoices({items, selected}: {items: readonly SvarChoice[]; selected?: string}) {
  return (
    <ScrollArea as="ul" className="grid min-h-0 grid-cols-3 gap-4 @max-[540px]/session:grid-cols-1">
      {items.map(item => (
        <li key={item.id} aria-current={item.id === selected ? 'true' : undefined}
          className={cx('flex min-h-[168px] flex-col gap-1.5 rounded-[20px] p-5', item.id === selected
            ? 'bg-pv-entry shadow-[inset_0_0_0_3px_var(--color-pv-ink)]'
            : 'bg-[rgba(255,255,255,.55)] shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)]')}>
          <span className="text-[22px] font-extrabold wrap-break-word">{item.title}</span>
          {item.detail ? <span className="text-[15px] leading-[1.35] text-pv-ink-2">{item.detail}</span> : null}
          {item.meta ? <span className="mt-auto text-base font-medium">{item.meta}</span> : null}
        </li>
      ))}
    </ScrollArea>
  );
}

/** Sammenligning: a table; each row the thing compared, its values in fixed-width figures under the columns. */
export function SvarComparison({columns, rows}: {columns: readonly {id: string; label: string}[];
  rows: readonly {id: string; label: string; values: readonly string[]}[]}) {
  const template = {gridTemplateColumns: `1.6fr repeat(${String(Math.max(1, columns.length))}, 1fr)`};
  return (
    <ScrollArea className="flex min-h-0 flex-col" role="table">
      <div role="row" className="grid border-b-2 border-pv-ink pb-3" style={template}>
        <span role="columnheader" />
        {columns.map(column => <span key={column.id} role="columnheader"
          className="text-[15px] font-semibold text-pv-ink-3">{column.label}</span>)}
      </div>
      {rows.map(row => (
        <div key={row.id} role="row" className="grid min-h-[72px] items-center border-b border-[rgb(var(--pv-rgb)/.08)]"
          style={template}>
          <span role="rowheader" className="text-[20px] font-extrabold wrap-break-word">{row.label}</span>
          {row.values.map((value, index) => (
            <span key={columns[index]?.id ?? index} role="cell" className="text-[20px] font-medium tabular-nums">
              {value}
            </span>
          ))}
        </div>
      ))}
    </ScrollArea>
  );
}

/** Datagraf: a bar per item (40 high, radius 12) to the largest value, the value at the right, the unit below. */
export function SvarChart({items, unit}: {items: readonly {id: string; label: string; value: number;
  text: string}[]; unit?: string}) {
  const max = Math.max(1, ...items.map(item => Math.abs(item.value)));
  return (
    <ScrollArea className="flex min-h-0 flex-col gap-5">
      <ul className="flex flex-col gap-5">
        {items.map(item => (
          <li key={item.id} className="grid grid-cols-[160px_1fr_auto] items-center gap-4">
            <span className="text-lg font-bold wrap-break-word">{item.label}</span>
            <span className="relative block h-10 rounded-xl bg-[rgb(var(--pv-rgb)/.07)]" role="meter"
              aria-valuemin={0} aria-valuemax={max} aria-valuenow={item.value}
              aria-label={`${item.label}: ${item.text}`}>
              <i className="absolute inset-y-0 left-0 block rounded-xl bg-pv-dark"
                style={{width: `${String(Math.round((Math.abs(item.value) / max) * 100))}%`}} />
            </span>
            <span className="text-right text-[20px] font-medium tabular-nums whitespace-nowrap">{item.text}</span>
          </li>
        ))}
      </ul>
      {unit ? <span className="text-[15px] font-semibold text-pv-ink-3">{`Enhed: ${unit}`}</span> : null}
    </ScrollArea>
  );
}

/** Trin for trin: the progress bar, »Trin N af M« and the step in 34/1.2. */
export function SvarSteps({steps, index}: {steps: readonly string[]; index: number}) {
  const at = Math.min(Math.max(index, 0), Math.max(steps.length - 1, 0));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <div className="grid gap-1.5" aria-hidden="true"
        style={{gridTemplateColumns: `repeat(${String(Math.max(steps.length, 1))}, minmax(0,1fr))`}}>
        {steps.map((step, i) => <i key={`${String(i)}-${step}`} className={cx('block h-1.5 rounded-[3px]',
          i <= at ? 'bg-pv-dark' : 'bg-[rgb(var(--pv-rgb)/.14)]')} />)}
      </div>
      <span className="text-[15px] font-semibold text-pv-ink-3">
        {`Trin ${String(at + 1)} af ${String(steps.length)}`}
      </span>
      <p className="max-w-[680px] text-[34px] leading-[1.2] font-bold tracking-[-0.015em] wrap-break-word"
        aria-live="polite">{steps[at] ?? ''}</p>
    </div>
  );
}

/** Tjekliste: rows of 72 that toggle (a 32 box with a ✓; done is struck through). */
export function SvarChecklist({items, onToggle}: {items: readonly {id: string; label: string; checked: boolean}[];
  onToggle: (id: string) => void}) {
  return (
    <ScrollArea as="ul" className="flex min-h-0 flex-col">
      {items.map(item => (
        <li key={item.id}>
          <TapButton className={cx(pressable, 'flex h-[72px] w-full items-center gap-4 border-b',
            'border-[rgb(var(--pv-rgb)/.08)] text-left text-[22px] font-bold')} aria-pressed={item.checked}
            data-checked={String(item.checked)} onPress={() => {
              onToggle(item.id);
            }}>
            <span className={cx('flex size-8 flex-none items-center justify-center rounded-[10px]',
              'shadow-[inset_0_0_0_2px_var(--color-pv-ink)]',
              item.checked ? 'bg-pv-dark text-pv-on-dark' : 'text-transparent')}>
              <Glyph name="check" size={18} stroke={3} />
            </span>
            <span className={item.checked ? 'text-pv-ink-3 line-through' : ''}>{item.label}</span>
          </TapButton>
        </li>
      ))}
    </ScrollArea>
  );
}

/** Hjem: the device, its state in 72 and a detail beside a disc in the domain's colour (grey when undone). */
export function SvarHome({glyph, device, state, detail, disc, quiet = false}: {glyph: GlyphName; device: string;
  state: string; detail?: string; disc: string; quiet?: boolean}) {
  return (
    <SvarMedia className="grid grid-cols-[160px_1fr] items-center gap-8
      @max-[540px]/session:grid-cols-1 @max-[540px]/session:gap-4">
      <span className={cx('flex size-40 items-center justify-center rounded-full', quiet ? 'bg-pv-line' : disc)}
        aria-hidden="true"><Glyph name={glyph} size={80} stroke={1.4} /></span>
      <span role="status" className="flex min-w-0 flex-col gap-2">
        <span className="text-[17px] leading-6 font-semibold text-pv-ink-2">{device}</span>
        <span className={cx('text-[72px] leading-[72px] font-extrabold tracking-[-0.04em]',
          '@max-[540px]/session:text-[44px] @max-[540px]/session:leading-none wrap-anywhere',
          quiet && 'text-pv-ink-3')}>
          {state}
        </span>
        {detail ? <span className="text-[17px] leading-6 text-pv-ink-3">{detail}</span> : null}
      </span>
    </SvarMedia>
  );
}

/** The card's K-Btn 56 (Kilder, Se vejret, Åbn afspiller, Forrige/Næste trin). */
export function SvarAction({label, variant = 'sekundaer', icon, expanded, onPress}: {label: string;
  variant?: 'primaer' | 'sekundaer'; icon?: GlyphName | FilledName; expanded?: boolean; onPress: () => void}) {
  return (
    <Button variant={variant} size={56} {...(icon ? {icon} : {})}
      {...(expanded === undefined ? {} : {'aria-expanded': expanded})} onPress={onPress}>{label}</Button>
  );
}

export interface SvarMiniProps {
  id: string;
  /** The conversation's title: what was asked first (its first card's own title). */
  title: string;
  /** »I dag 14.05«, »I går«, »12. nov.« (svarRowTime). */
  time: string;
  current: boolean;
  live?: boolean;
  /** How many answers the conversation holds; shown as »· 3« only when more than one. */
  count?: number;
  /** In the narrow session list, show the first question, answer count and latest time. */
  turn?: number;
  onPress: () => void;
}

/**
 * One conversation in »Tidligere svar« (owner, 30 Nov: the list was bloated with text): a 56 row on one line, the
 * title 17/600 ellipsized, »· 3« when the conversation holds more than one answer, the time right-aligned in the
 * kit's meta style (15/500 grey, tabular figures). Hairlines between rows; the row being read has the kit's 3 px
 * ink ring. A row that arrives opens in the list's MotionRow (the kit's one list motion).
 */
export function SvarMini({id, title, time, current, live, count = 1, turn, onPress}: SvarMiniProps) {
  if (turn) return (
    <TapButton data-answer-turn={turn} onPress={onPress} {...(current ? {'aria-current': 'true' as const} : {})}
      className={cx(pressable, 'flex min-h-[84px] w-full shrink-0 flex-col items-start justify-center gap-1',
        'rounded-[16px] px-4 py-3 text-left font-pv text-pv-ink',
        current && 'bg-pv-dark text-pv-on-dark')}>
      <span className={cx('flex w-full justify-between text-[15px] leading-5 font-medium',
        current ? 'text-pv-on-dark-2' : 'text-pv-ink-3')}>
        <span>{count === 1 ? '1 svar' : `${String(count)} svar`}</span>
        {time ? <time>{time}</time> : null}
      </span>
      <span className="line-clamp-4 w-full text-[17px] leading-[22px] font-semibold wrap-anywhere">{title}</span>
    </TapButton>
  );
  const more = count > 1 ? String(count) : null;
  return (
    <TapButton
      className={cx(pressable, 'relative flex h-14 w-full shrink-0 items-center gap-3 rounded-[14px] bg-pv-entry px-4',
        'text-left font-pv text-pv-ink',
        // A hairline between rows, none at the ring.
        'after:absolute after:inset-x-4 after:-bottom-px after:h-px after:bg-[rgb(var(--pv-rgb)/.08)]',
        '[:last-child>&]:after:hidden',
        current && 'z-1 shadow-[inset_0_0_0_3px_var(--color-pv-ink)] after:hidden')}
      data-answer-id={id} data-live={live ? 'true' : undefined} data-answer-row=""
      {...(current ? {'aria-current': 'true' as const} : {})}
      aria-label={`${title}${more ? ` · ${more} svar` : ''} · ${live ? 'Nu' : time}`} onPress={onPress}>
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="min-w-0 truncate text-[17px] leading-[22px] font-semibold">{title}</span>
        {more ? <span className="flex-none text-[15px] font-medium text-pv-ink-3 tabular-nums"
          aria-hidden="true">{`· ${more}`}</span> : null}
      </span>
      {live ? (
        // The live conversation: »Nu ···« at the time's place, the kit's own pending dots (PendingDots).
        <span className="flex flex-none items-center gap-1.5 text-[15px] font-medium text-pv-ink-3"
          data-answer-live="">
          Nu<PendingDots className="text-pv-ink-3" />
        </span>
      ) : <time className="flex-none text-[15px] font-medium text-pv-ink-3">{time}</time>}
    </TapButton>
  );
}

/**
 * »Tidligere svar«: the list column (372 wide, header 32, newest on top) on one white card that is as tall as its
 * rows and scrolls inside itself (the kit ScrollArea: momentum, edge fades, the indicator at its own edge) once they
 * outgrow the column. »↑ N nye svar« floats 8 under the card's top, centred; it never pushes the list and enters on
 * the snappy spring.
 */
export function SvarToday({title, children, newer, onNewer, listRef, hidden, questions}: {
  questions?: boolean;
  hidden?: boolean;
  title: string;
  children: ReactNode;
  /** »1 nyt svar« / »2 nye svar«, or nothing. */
  newer?: string | null;
  onNewer?: () => void;
  listRef?: React.Ref<HTMLDivElement>;
}) {
  const id = useId();
  const list = useCallback((element: HTMLElement | null) => {
    assignRef(listRef, element as HTMLDivElement | null);
  }, [listRef]);
  return (
    <aside hidden={hidden} className={cx('h-full max-h-[696px] min-w-0 flex-none flex-col gap-4',
      questions ? 'w-[276px]' : 'w-[372px]',
      'font-pv text-pv-ink', hidden ? 'hidden' : 'flex')} aria-labelledby={id}>
      <header className="flex h-8 flex-none items-center">
        <h2 id={id} className="text-[22px] font-extrabold">{title}</h2>
      </header>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <SvarNewer newer={newer ?? null} onNewer={() => onNewer?.()} />
        <div className="flex max-h-full min-h-0 flex-col overflow-hidden rounded-[24px] bg-pv-entry
          shadow-[inset_0_0_0_1px_rgb(var(--pv-rgb)/.06)]" data-answer-list="">
          <ScrollArea ref={list} role="group" aria-labelledby={id} layoutScroll gutter={false}
            className={cx('flex min-h-0 flex-col p-2', questions && 'gap-2')}>
            {children}
          </ScrollArea>
        </div>
      </div>
    </aside>
  );
}

interface SessionRow {id: string; title: string; time: string; count: number}
type Reading = NonNullable<SvarCardProps['reading']>;

/**
 * One track moves the sessions and the continuous answer column together as Chad enters.
 * The 276 px list and its 24 px gap slide left without losing either scroll position.
 * The answer itself is 832, 736 beside Chad or 1132 expanded, plus a 12 px indicator lane.
 */
export function SvarStack({children, label, session, sessions, current, onSession, onTurn, onExpand,
  expanded, companion, collapseLabel}: {
  session: string; sessions: readonly SessionRow[]; current: string; label: string;
  onSession: (id: string) => void; onTurn: (id: string) => void; onExpand: (id: string | null) => void;
  expanded: boolean; companion?: boolean; collapseLabel: string;
  children: (reading: (id: string) => Reading) => ReactNode;
}) {
  const reduced = useReducedMotion();
  const parked = expanded || companion === true;
  const stack = useRef<HTMLElement>(null);
  const position = useRef<{id: string; top: number} | null>(null);
  const scrolled = useRef<string | null>(null);
  const placed = useRef<number | null>(null);
  const offset = useRef(0);

  // The list alone owns the scroll. A new answer lands at its start, a scroll-driven route
  // change never snaps back, and leaving full screen restores the exact earlier position.
  useLayoutEffect(() => {
    const node = stack.current;
    const card = node?.querySelector<HTMLElement>('[data-answer-current="true"]');
    if (!node || !card) return;
    if (expanded) node.scrollTop = 0;
    else if (position.current?.id === current) {
      node.scrollTop = position.current.top;
    } else if (scrolled.current !== current) {
      node.scrollTop = card.offsetTop;
    }
    if (!expanded) position.current = null;
    scrolled.current = null;
    offset.current = card.offsetTop;
    placed.current = node.scrollTop;
  }, [current, expanded, session]);

  useLayoutEffect(() => {
    const node = stack.current;
    const card = node?.querySelector<HTMLElement>('[data-answer-current="true"]');
    if (!node || !card || expanded) return;
    node.scrollTop += card.offsetTop - offset.current;
    offset.current = card.offsetTop;
    placed.current = node.scrollTop;
  }, [companion, expanded]);

  const reading = (id: string): Reading => ({
    id, current: id === current, expanded: expanded && id === current, hidden: expanded && id !== current,
    collapseLabel, toggle: () => {
      if (!expanded) {
        position.current = {id, top: stack.current?.scrollTop ?? 0};
        if (id !== current) onTurn(id);
      }
      onExpand(expanded ? null : id);
    },
  });
  return (
    <motion.div initial={false} animate={{x: parked ? 0 : 300}} transition={reduced ? {duration: 0} : TRANSITION.nav}
      className="relative flex h-full flex-none">
      <motion.div initial={false} animate={{opacity: parked ? 0 : 1}}
        transition={reduced ? TRANSITION.reduced : TRANSITION.fade}
        aria-hidden={parked} inert={parked} className="absolute top-0 right-full mr-6 h-full">
        <SvarSessions rows={sessions} current={session} onChoose={onSession} />
      </motion.div>
      <ScrollArea ref={stack} aria-label={label}
        data-answer-session={String(sessions.find(s => s.id === session)?.count)}
        className={cx('@container/session relative flex h-full max-h-[696px] flex-none flex-col gap-4',
          expanded ? 'w-[1144px]' : companion ? 'w-[748px]' : 'w-[844px]')}
        onScroll={event => {
          const node = event.currentTarget;
          if (expanded || placed.current === node.scrollTop || !node.clientHeight) return;
          placed.current = null;
          const cards = node.querySelectorAll<HTMLElement>('[data-answer-card]');
          const bottom = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
          const line = node.scrollTop + node.clientHeight / 3;
          let card = cards[0];
          for (const next of cards) {
            if (node.scrollTop <= 0 || (!bottom && next.offsetTop > line)) break;
            card = next;
          }
          if (card?.dataset.answerKey && card.dataset.answerKey !== current) {
            scrolled.current = card.dataset.answerKey;
            onTurn(card.dataset.answerKey);
          }
        }}>
        {children(reading)}
      </ScrollArea>
    </motion.div>
  );
}

/** History at 736 px. One touch target per conversation, with its illustration or family glyph. */
export function SvarHistoryDay({day, children}: {day: string; children: ReactNode}) {
  const title = useId();
  return (
    <section aria-labelledby={title} className="pt-6 first:pt-0">
      <h2 id={title} className="m-0 mb-3 text-[23px] leading-8 font-[720] tracking-[-.03em]">{day}</h2>
      <div className="overflow-hidden rounded-pv-widget bg-pv-surface">{children}</div>
    </section>
  );
}

export function SvarHistoryRow({id, title, time, topic, count, icon, tone, illustration, onPress}: {
  id: string; title: string; time: string; topic: string; count: number; icon: GlyphName; tone: SvarTone;
  illustration?: ReactNode; onPress: () => void;
}) {
  const topicText = topic === 'Svar' ? '' : ' · ' + topic;
  const meta = count > 1 ? `${String(count)} svar${topicText}` : topic;
  return (
    <TapButton data-answer-id={id} data-answer-row="" data-thread={id} onPress={onPress}
      className={cx(pressable, 'relative flex h-28 w-full items-center gap-[18px] py-4 pr-[22px] pl-[18px] text-left',
        'before:absolute before:left-28 before:right-[22px] before:top-0 before:h-px',
        'before:bg-pv-line first:before:hidden',
        'data-[focus-visible]:-outline-offset-4')}>
      <span aria-hidden="true" className={cx('grid size-[76px] shrink-0 place-items-center overflow-hidden rounded-2xl',
        SVAR_TONE[tone].bg)}>{illustration ?? <Glyph name={icon} size={34} />}</span>
      <span className="grid min-w-0 flex-1 gap-1.5">
        <strong className="line-clamp-2 text-[21px] leading-[1.2] font-bold tracking-[-.025em] wrap-anywhere">
          {title}
        </strong>
        <span className="truncate text-base leading-5 font-medium text-pv-ink-3">{meta}</span>
      </span>
      {time ? (
        <time className="shrink-0 text-base leading-5 font-medium text-pv-ink-3">{time}</time>
      ) : null}
      <Glyph name="chevron" size={20} className="shrink-0 text-pv-ink-3" />
    </TapButton>
  );
}

function SvarSessions({rows, current, onChoose}: {
  rows: readonly SessionRow[];
  current: string;
  onChoose: (id: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = list.current;
    const selected = node?.querySelector('[aria-current="true"]');
    if (!node || !selected) return;
    const bounds = node.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.top < bounds.top) node.scrollTop -= bounds.top - item.top + 8;
    else if (item.bottom > bounds.bottom) node.scrollTop += item.bottom - bounds.bottom + 8;
  }, [current, rows.length]);
  return (
    <SvarToday questions title="Samtaler" listRef={list}>
      {rows.map(({id, title, time, count}, index) => (
        <SvarMini key={id} id={id} turn={index + 1} count={count} title={title} time={time}
          current={id === current} onPress={() => { if (id !== current) onChoose(id); }} />
      ))}
    </SvarToday>
  );
}

export function SvarNewer({newer, onNewer}: {newer: string | null; onNewer: () => void}) {
  const reduced = useReducedMotion() ?? false;
  return (
        <AnimatePresence initial={false}>
          {newer ? (
            // Flat (the dark key reads on the list by itself): no shadow ever lies over the rows' words.
            <motion.div key="newer" className="absolute top-2 left-1/2 z-3 -translate-x-1/2 rounded-pv-pill"
              initial={reduced ? {opacity: 0} : {opacity: 0, y: -8}} animate={{opacity: 1, y: 0}}
              exit={{opacity: 0}}
              transition={reduced ? TRANSITION.reduced : {...TRANSITION.snappy, opacity: TRANSITION.fade}}>
              <Button variant="primaer" size={44} icon="up" aria-label={`Vis nyeste svar · ${newer}`}
                onPress={onNewer}>{newer}</Button>
            </motion.div>
          ) : null}
        </AnimatePresence>
  );
}

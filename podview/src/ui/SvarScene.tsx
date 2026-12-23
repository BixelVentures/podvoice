// The Svar screen's picture: one answer as one scene on a tinted table. The words stand to the left at a size that is
// read from the stove, Chad stands bottom right in the same place on every answer, and what can be done lies along the
// bottom to his left. Everything here only draws and reports taps: what an answer means and what a press does is the
// panel's (panel/screens/SvarDetail.tsx).
import {motion, useReducedMotion} from 'motion/react';
import type {ReactNode} from 'react';
import type {BoardHero, Labelled, PictureHero, Topic} from '../lib/answers/board';
import type {Picture} from '../lib/answers/content';
import {useEveningLook} from '../lib/hooks/evening';
import {TRANSITION} from '../lib/motion/tokens';
import {RollingDigits} from '../lib/motion/value';
import {pressable, TapButton, TapToggle} from './Button';
import {Dots} from './dots';
import type {Paint} from './dots';
import {Glyph} from './glyphs';
import type {FilledName, GlyphName} from './glyphs';
import {ScrollArea} from './ScrollArea';
import {bar, clock, earth, pitch, pot, PROP_DOTS, PROPS, share, stars, sun} from './svar-props';
import {cx} from './tv';

/** The scene in stage px. Every hero is laid out inside these. */
export const SCENE = {w: 1132, h: 692, edge: 40, floor: 116} as const;
const DOT = 8;
const PROP = {w: PROP_DOTS.w * DOT, h: PROP_DOTS.h * DOT} as const;
// The right third belongs to the topic's own thing, level with the main words, and to Chad under it.
const RIGHT = {left: SCENE.w - SCENE.edge - PROP.w, top: 168} as const;

interface Tone {
  table: string;
  ink: string;
  soft: string;
  accent: string;
  /** The dots of a filled share or bar, and of what is left of it. */
  dots: string;
  rest: string;
  /** The same two in the evening look: what is filled is still the brighter one. */
  evening?: readonly [string, string];
  dark?: true;
}
const light = {ink: 'text-pv-ink', soft: 'text-pv-ink-2'} as const;
export const TOPIC_TONE: Record<Topic, Tone> = {
  mad: {...light, table: 'bg-pv-recipe', accent: 'text-pv-recipe-scaled', dots: '#a8622c', rest: '#e0c8a8',
    evening: ['#e8a05c', '#5e4a38']},
  rum: {table: 'bg-pv-dark', ink: 'text-pv-on-dark', soft: 'text-pv-on-dark-2', accent: 'text-pv-on-dark',
    dots: '#fa8751', rest: '#3f3e3b', dark: true},
  vejr: {...light, table: 'bg-pv-weather', accent: 'text-pv-weather-ink', dots: '#1f55f0', rest: '#b9c9ee',
    evening: ['#8fa8f5', '#414b66']},
  natur: {...light, table: 'bg-pv-tesla', accent: 'text-pv-tesla-ink', dots: '#2f7a55', rest: '#aacdb8',
    evening: ['#78c29e', '#3c5548']},
  krop: {...light, table: 'bg-pv-robot', accent: 'text-pv-robot-ink', dots: '#b23a62', rest: '#e6b9c6',
    evening: ['#e89ab0', '#604249']},
  hjem: {...light, table: 'bg-pv-light', accent: 'text-pv-light-ink', dots: '#c08410', rest: '#e8d29a',
    evening: ['#edbe5a', '#62542f']},
  musik: {...light, table: 'bg-pv-music', accent: 'text-pv-music-meta', dots: '#a8622c', rest: '#e3bfa6',
    evening: ['#e8a05c', '#5e4736']},
  sport: {...light, table: 'bg-pv-tesla-live', accent: 'text-pv-tesla-on', dots: '#17442f', rest: '#a3cbb4',
    evening: ['#b4e4ca', '#3c5c4b']},
  tid: {...light, table: 'bg-pv-answer', accent: 'text-pv-ai-ink', dots: '#5b4b9a', rest: '#cbc4e4',
    evening: ['#b3a6ea', '#4f4968']},
  viden: {...light, table: 'bg-pv-ai-tint', accent: 'text-pv-ai-ink', dots: '#26364a', rest: '#c2cad8',
    evening: ['#adc2e2', '#495366']},
};

function useToneDots({dots, rest, evening}: Tone): readonly [dots: string, rest: string] {
  return useEveningLook() && evening ? evening : [dots, rest];
}

// ---- Where Chad is ---------------------------------------------------------------------------------------------------

/** Chad's own body on the table, from its top left: the same on every answer (owner, 23 Dec). */
export const CHAD = {left: 912, top: 510, width: 180, height: 160} as const;
const FLOOR = SCENE.h - SCENE.floor;
/** What crosses the whole table ends here, over his head. */
const OVER_CHAD = 'bottom-[192px]';

export function TopicProp({topic, time = null, dot = DOT, className}: {topic: Topic;
  time?: {hour: number; minute: number} | null; dot?: number; className?: string}) {
  const paint = topic === 'tid' && time ? clock(time) : PROPS[topic];
  return <Dots width={PROP_DOTS.w * dot} height={PROP_DOTS.h * dot} paint={paint} value={.62} dot={dot}
    {...(className ? {className} : {})} />;
}
const RightProp = ({topic, time = null}: {topic: Topic; time?: {hour: number; minute: number} | null}) => (
  <div className="absolute" style={RIGHT}><TopicProp topic={topic} time={time} /></div>
);

// ---- Words -----------------------------------------------------------------------------------------------------------

type Sizes = readonly (readonly [number, string])[];
/** The size a text gets in its place: as large as it can be read whole. */
const step = (length: number, sizes: Sizes) => sizes.find(([most]) => length <= most)?.[1] ?? sizes.at(-1)?.[1] ?? '';
/** A word is never broken in the middle: a long one makes the text smaller. The bold letters are about .54 em wide. */
export const fit = (text: string, sizes: Sizes, width: number) => {
  const word = Math.max(...text.split(/[\s-]+/).map(part => part.length));
  return step(text.length, sizes.filter(([, size]) => word * .54 * Number(/\[(\d+)px/.exec(size)?.[1]) <= width)
    .concat(sizes.slice(-1)));
};

/** Whether a text stands whole in so many lines of its column, every word on one line. */
const stands = (text: string, px: number, width: number, lines: number) =>
  text.split(/[\s-]+/).every(word => word.length * .54 * px <= width) && text.length * .5 * px <= width * lines * .9;

const HEADLINE: Sizes = [[34, 'text-[52px] leading-[56px]'], [64, 'text-[44px] leading-[48px]'],
  [110, 'text-[34px] leading-[40px]'], [600, 'text-[26px] leading-[34px]']];
// Beside a long list the headline has two lines at most, or three small ones.
const BESIDE: Sizes = [[34, 'text-[44px] leading-[48px]'], [64, 'text-[34px] leading-[40px]'],
  [600, 'text-[26px] leading-[34px]']];

export function Headline({children, className, width = 640, sizes = HEADLINE}: {children: string; className?: string;
  width?: number; sizes?: Sizes}) {
  return <h2 className={cx('font-bold tracking-[-.028em] text-balance wrap-break-word',
    fit(children, sizes, width), className)}>{children}</h2>;
}

export interface SceneFact {
  label: string;
  value: string;
  detail?: string;
}

function Facts({facts, tone, className}: {facts: readonly SceneFact[]; tone: Tone; className?: string}) {
  if (!facts.length) return null;
  return (
    <dl className={cx('flex flex-wrap gap-x-12 gap-y-4', className)}>
      {facts.map(fact => (
        <div key={`${fact.label}:${fact.value}`} className="flex max-w-[320px] flex-col-reverse justify-end">
          <dt className={cx('text-[19px] leading-6 font-medium', tone.soft)}>{fact.label}
            {fact.detail ? <span className="block text-[16px] leading-5 font-normal">{fact.detail}</span> : null}</dt>
          <dd className="text-[34px] leading-10 font-bold tracking-[-.02em]">{fact.value.replace(' °', '°')}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---- Heroes ----------------------------------------------------------------------------------------------------------

interface HeroProps<T> {
  hero: T;
  topic: Topic;
  headline: string;
  facts: readonly SceneFact[];
}
const LEFT = 'absolute left-10 flex w-[660px] flex-col';
const FIGURE = [[2, 'text-[264px] leading-[212px]'], [4, 'text-[216px] leading-[176px]'],
  [5, 'text-[184px] leading-[152px]'], [7, 'text-[140px] leading-[118px]'], [9, 'text-[112px] leading-[98px]'],
  [14, 'text-[88px] leading-[84px]'], [80, 'text-[56px] leading-[60px]']] as const;

export function Figure({value, unit, label, note, part, topic, headline, facts, time}: {value: string;
  unit: string | null; label: string | null; note?: string | null; part: number | null; topic: Topic; headline: string;
  facts: readonly SceneFact[]; time?: {hour: number; minute: number} | null}) {
  const tone = TOPIC_TONE[topic];
  const dots = useToneDots(tone);
  // A degree is a part of its number.
  const [shown, after] = unit?.startsWith('°') ? [value + unit, null] : [value, unit];
  return (
    <>
      <div className={cx(LEFT, 'top-[92px] bottom-[116px] w-[712px]! justify-center gap-6')}>
        <p className="flex flex-wrap items-baseline gap-x-4 font-extrabold tracking-[-.05em]">
          <span className={cx('max-w-full wrap-break-word', step(shown.length + (after && after.length > 2 ? 1 : 0), FIGURE))}>
            {shown}</span>
          {after ? <span className="text-[64px] leading-[64px] font-bold tracking-[-.03em]">{after}</span> : null}
        </p>
        {label ? <p className="text-[32px] leading-9 font-semibold tracking-[-.015em]">{label}</p> : null}
        {part === null ? null : <Dots width={624} height={48} value={part} paint={share(...dots)} />}
        {headline ? <p className={cx('max-w-[620px] text-balance', headline.length > 110
          ? 'text-[20px] leading-7' : 'text-[26px] leading-[34px]', tone.soft)}>{headline}</p> : null}
        {note ? <p className={cx('max-w-[600px] text-[19px] leading-7', tone.soft)}>{note}</p> : null}
        <Facts facts={facts} tone={tone} />
      </div>
      <RightProp topic={topic} time={time ?? null} />
    </>
  );
}

const SPEECH = [[24, 'text-[92px] leading-[92px]'], [48, 'text-[72px] leading-[76px]'], [90, 'text-[52px] leading-[58px]'],
  [180, 'text-[38px] leading-[46px]'], [320, 'text-[28px] leading-[38px]'], [600, 'text-[23px] leading-8']] as const;

/** An answer that is only words: they are the main thing. */
export function Words({topic, headline, facts}: Omit<HeroProps<null>, 'hero'>) {
  return (
    <>
      <ScrollArea className={cx(LEFT, 'top-[84px] bottom-[116px]')}>
        <div className="my-auto flex flex-col gap-9 py-2">
          <h2 className={cx('font-bold tracking-[-.03em] text-balance wrap-break-word',
            fit(headline, SPEECH, 660))}>{headline}</h2>
          <Facts facts={facts} tone={TOPIC_TONE[topic]} />
        </div>
      </ScrollArea>
      <RightProp topic={topic} />
    </>
  );
}

const roundKey = 'grid size-16 place-items-center rounded-full';
function RoundKey({glyph, label, tone, disabled = false, onPress}: {glyph: GlyphName; label: string; tone: Tone;
  disabled?: boolean; onPress: () => void}) {
  return (
    <TapButton aria-label={label} isDisabled={disabled} onPress={onPress}
      className={cx(pressable, roundKey, tone.dark ? 'bg-pv-dark-2' : 'bg-pv-surface')}>
      <Glyph name={glyph} size={28} stroke={2} />
    </TapButton>
  );
}

export interface AmountRow {
  label: string;
  amount: string;
  unit: string | null;
}

export function Quantity({topic, headline, portions, of, rows, facts, changed, level, onPortions}: {topic: Topic;
  headline: string; portions: number; of: string; rows: readonly AmountRow[]; facts: readonly SceneFact[];
  changed: boolean; level: number; onPortions: (next: number) => void}) {
  const tone = TOPIC_TONE[topic];
  const tight = rows.length + facts.length > 3;
  // Over Chad there is room for five amounts; a longer list begins beside the headline. Facts stand under a short list,
  // else under the headline.
  const long = rows.length > 5;
  const below = rows.length < 4 && facts.length < 3;
  const small = long || (!below && facts.length > 0);
  return (
    <>
      <div className={cx('absolute top-[84px] left-10', long ? 'w-[600px]' : 'right-10')}>
        <Headline {...(small ? {sizes: BESIDE, width: 600} : {})}>{headline}</Headline>
        {below ? null : <Facts facts={facts} tone={tone} className="mt-4 max-w-[360px]" />}</div>
      <div className="absolute" style={{left: 20, top: FLOOR - PROP.h - 8}}>
        <Dots width={PROP.w} height={PROP.h} paint={topic === 'mad' ? pot : PROPS[topic]} value={level} />
      </div>
      <div role="group" aria-label="Mængde" className="absolute top-[212px] bottom-[116px] left-[412px] flex w-[196px]
        flex-col items-center justify-between">
        <RoundKey glyph="plus" label={`Flere ${of}`} tone={tone} disabled={portions >= 24}
          onPress={() => { onPortions(portions + 1); }} />
        <p className="flex flex-col items-center" aria-live="polite">
          <span className="text-[148px] leading-[124px] font-extrabold tracking-[-.05em] tabular-nums">
            <RollingDigits text={String(portions)} /></span>
          <span className={cx('mt-2 text-[22px] leading-7 font-semibold', tone.accent)}>{of}</span>
        </p>
        <RoundKey glyph="minus" label={`Færre ${of}`} tone={tone} disabled={portions <= 1}
          onPress={() => { onPortions(portions - 1); }} />
      </div>
      <ScrollArea as="ul" aria-label="Mængder" className={cx('absolute right-10 w-[424px]', OVER_CHAD,
        long ? 'top-[84px]' : 'top-[196px]')}>
        {rows.map(row => (
          <li key={row.label} className={cx('flex items-baseline gap-4 border-b border-pv-ink/10 last:border-0',
            rows.length > 7 ? 'py-[5px]' : tight ? 'py-[7px]' : 'py-3.5')}>
            <span className={cx('flex w-[186px] flex-none items-baseline gap-2 font-bold tracking-[-.025em]',
              rows.length > 7 ? 'text-[30px] leading-9'
                : tight ? 'text-[34px] leading-10' : 'text-[46px] leading-[50px]', changed && tone.accent)}>
              <span>{row.amount}</span>
              {row.unit ? <span className="text-[24px] font-semibold">{row.unit}</span> : null}
            </span>
            <span className={cx('min-w-0 font-medium wrap-break-word',
              tight ? 'text-[22px] leading-7' : 'text-[26px] leading-8')}>{row.label}</span>
          </li>
        ))}
        {below && facts.length ? <li className="pt-5"><Facts facts={facts} tone={tone} /></li> : null}
      </ScrollArea>
    </>
  );
}

// A path of stones: the steps of a guide or the hours of a plan. Beside Chad it ends before him.
const PATH = {left: 72, right: 72, chad: 244} as const;
/** The width each of so many places on the path has, and the middle of one of them. */
const columnOf = (count: number, right: number) => (SCENE.w - PATH.left - right) / count;
const placeOf = (index: number, count: number, right: number) => PATH.left + columnOf(count, right) * (index + .5);
const stone = (color: string): Paint => (pen, w, h) => {
  pen.fillStyle = color;
  pen.beginPath();
  pen.ellipse(w / 2, h / 2, w / 2 - .3, h / 2 - .2, 0, 0, 2 * Math.PI);
  pen.fill();
};

function Stones({count, y, right, numbered = false, current, done, tone, label, onPick}: {count: number; y: number;
  right: number; numbered?: boolean; current: number | null; done: (index: number) => boolean; tone: Tone;
  label: (index: number) => string; onPick: (index: number) => void}) {
  const [dots, rest] = useToneDots(tone);
  const gap = columnOf(count, right);
  return (
    <>
      {Array.from({length: count}, (_, index) => {
        const lit = index === current || done(index);
        return (
          <TapButton key={index} aria-label={label(index)} {...(index === current ? {'aria-current': 'step'} : {})}
            onPress={() => { onPick(index); }}
            className={cx(pressable, 'absolute grid h-16 place-items-center')}
            style={{left: placeOf(index, count, right) - gap / 2, top: y - 32, width: gap}}>
            {numbered ? <span aria-hidden="true" className={cx('absolute bottom-14 font-extrabold tracking-[-.04em]',
              index === current ? 'text-[64px] leading-[56px]' : cx('text-[34px] leading-10', tone.soft))}>
              {index + 1}</span> : null}
            <Dots width={Math.min(136, Math.floor((gap - 16) / DOT) * DOT)} height={32}
              paint={stone(lit ? dots : rest)} />
          </TapButton>
        );
      })}
    </>
  );
}

const STEP_Y = FLOOR - 40;
const STEP_TEXT = [[44, 'text-[84px] leading-[84px]'], [80, 'text-[62px] leading-[66px]'],
  [140, 'text-[46px] leading-[52px]'], [300, 'text-[30px] leading-[40px]']] as const;

export function Steps({steps, at, topic, headline, facts, enter, onStep, timer}: {steps: readonly {text: string}[];
  at: number; topic: Topic; headline: string; facts: readonly SceneFact[]; enter: boolean;
  onStep: (index: number) => void; timer: ReactNode}) {
  const tone = TOPIC_TONE[topic];
  const reduced = useReducedMotion() ?? false;
  const text = steps[at]?.text ?? '';
  return (
    <>
      <div className="absolute top-[84px] right-10 left-10 flex flex-col gap-3">
        <p className={cx('flex flex-wrap items-baseline gap-x-6 gap-y-1 text-[24px] leading-8 font-semibold', tone.accent)}>
          <span>{`Trin ${String(at + 1)} af ${String(steps.length)}`}</span>
          <span className={cx('text-[22px] font-medium', tone.soft)}>{headline}</span>
          {facts.map(fact => <span key={fact.label} className={cx('text-[22px] font-medium', tone.soft)}>
            {`${fact.label}: ${fact.value}`}</span>)}
        </p>
        <motion.p key={`text-${String(at)}`} initial={enter ? {opacity: 0, x: reduced ? 0 : 24} : false} animate={{opacity: 1, x: 0}}
          transition={reduced ? TRANSITION.reduced : {...TRANSITION.smooth, opacity: TRANSITION.fade}}
          aria-live="polite" className={cx('max-w-[1000px] font-bold tracking-[-.03em] text-balance wrap-break-word',
            fit(text, STEP_TEXT, 1000))}>{text}</motion.p>
        {timer}
      </div>
      <Stones numbered right={PATH.chad} count={steps.length} y={STEP_Y} current={at} tone={tone}
        done={index => index < at}
        label={index => `Trin ${String(index + 1)}: ${steps[index]?.text ?? ''}`} onPick={onStep} />
    </>
  );
}

type TimelineEvent = Extract<BoardHero, {kind: 'timeline'}>['events'][number];
const PLAN_Y = 288;
/** A plan with room for its hours and words on one path; a longer one is a list. */
export const onPath = (events: readonly TimelineEvent[]) => {
  const width = columnOf(events.length, PATH.right) - 24;
  return events.length <= 5 && events.every(({label, detail}) =>
    stands(label, 24, width, 2) && stands(detail ?? '', 19, width, 2));
};

export function Timeline({events, at, time, topic, headline, facts, onPick}: {events: readonly TimelineEvent[];
  /** What the clock beside a long plan shows: when it begins. */
  time: {hour: number; minute: number} | null;
  at: number | null; topic: Topic; headline: string; facts: readonly SceneFact[]; onPick: (index: number) => void}) {
  const tone = TOPIC_TONE[topic];
  if (!onPath(events)) {
    return (
      <>
        <div className={cx(LEFT, 'top-[84px] bottom-[108px] gap-4')}>
          <Headline>{headline}</Headline>
          <ScrollArea as="ol" aria-label="Forløb" className="min-h-0 flex-1">
            {events.map((event, index) => (
              <li key={`${String(index)}:${event.label}`} className="flex items-baseline gap-5 border-b border-pv-ink/10
                py-2.5 last:border-0">
                <span className="w-[132px] flex-none text-[30px] leading-9 font-bold tracking-[-.02em]">
                  {event.time ?? ''}</span>
                <span className="text-[24px] leading-8 font-medium">{event.label}
                  {event.detail ? <span className={cx('block text-[18px] leading-6 font-normal', tone.soft)}>
                    {event.detail}</span> : null}</span>
              </li>
            ))}
          </ScrollArea>
          <Facts facts={facts} tone={tone} />
        </div>
        <RightProp topic={topic} time={time} />
      </>
    );
  }
  const gap = columnOf(events.length, PATH.right);
  return (
    <>
      <div className="absolute top-[84px] right-10 left-10 flex items-start justify-between gap-8">
        <Headline className="max-w-[760px]">{headline}</Headline>
        <Facts facts={facts} tone={tone} className="flex-none" />
      </div>
      <Stones right={PATH.right} count={events.length} y={PLAN_Y} current={at} tone={tone} done={() => false}
        label={index => [events[index]?.time, events[index]?.label].filter(Boolean).join(' ')} onPick={onPick} />
      <ol aria-label="Forløb">
        {events.map((event, index) => (
          <li key={`${String(index)}:${event.label}`} className="absolute flex flex-col items-center gap-1 px-3 text-center"
            style={{left: placeOf(index, events.length, PATH.right) - gap / 2, top: PLAN_Y + 34, width: gap}}>
            {event.time ? <span className={cx('font-extrabold tracking-[-.035em]',
              event.time.length <= 5 ? 'text-[54px] leading-[58px]' : 'text-[30px] leading-[58px]')}>
              {event.time}</span> : events.some(item => item.time) ? <span aria-hidden="true" className="h-[58px]" /> : null}
            <span className="text-[24px] leading-[30px] font-semibold text-balance wrap-anywhere">{event.label}</span>
            {event.detail ? <span className={cx('text-[19px] leading-[25px] text-balance', tone.soft)}>{event.detail}</span>
              : null}
          </li>
        ))}
      </ol>
    </>
  );
}

const PICK_SIZE = [[20, 'text-[60px] leading-[64px]'], [26, 'text-[46px] leading-[52px]'],
  [44, 'text-[34px] leading-[40px]'], [90, 'text-[26px] leading-[33px]'], [600, 'text-[21px] leading-[29px]']] as const;

/** Things to choose between: a tap is a choice Chad can hear about (»den«). */
export function Picks({items, picked, large, tone, onPick}: {items: readonly Labelled[]; picked: number | null;
  large: boolean; tone: Tone; onPick: (index: number | null) => void}) {
  // One size for them all: that of the longest one, and never larger than 34 px beside a picture.
  const longest = items.reduce((most, item) => (item.label.length > most.length ? item.label : most), '');
  const size = fit(longest, large ? PICK_SIZE : PICK_SIZE.slice(2), large ? 660 : 430);
  return (
    <div role="group" aria-label="Valgmuligheder" className="flex flex-col items-start gap-1">
      {items.map((item, index) => (
        <TapToggle key={item.label} isSelected={index === picked} aria-label={item.label}
          onChange={on => { onPick(on ? index : null); }}
          className={cx(pressable, 'flex min-h-14 max-w-full flex-col items-start justify-center rounded-pv-s py-1.5 pr-3',
            'text-left transition-[opacity,scale] duration-(--duration-pv-tap)',
            picked !== null && picked !== index && 'opacity-60')}>
          <span className={cx('font-bold tracking-[-.028em] wrap-break-word', size,
            index === picked && tone.accent)}>{item.label}</span>
          {item.detail ? <span className={cx('max-w-full text-[23px] leading-[30px] wrap-anywhere', tone.soft)}>{item.detail}</span> : null}
        </TapToggle>
      ))}
    </div>
  );
}

export function ChoiceList({items, picked, topic, headline, facts, onPick}: {items: readonly Labelled[];
  picked: number | null; topic: Topic; headline: string; facts: readonly SceneFact[];
  onPick: (index: number | null) => void}) {
  const tone = TOPIC_TONE[topic];
  return (
    <>
      <ScrollArea className={cx(LEFT, 'top-[84px] bottom-[108px]')}>
        <div className="my-auto flex flex-col gap-5">
          <p className={cx('text-balance', headline.length > 90 ? 'text-[20px] leading-7' : 'text-[28px] leading-9',
            'font-medium', tone.soft)}>{headline}</p>
          <Picks items={items} picked={picked} large={items.length <= 4} tone={tone} onPick={onPick} />
          <Facts facts={facts} tone={tone} />
        </div>
      </ScrollArea>
      <RightProp topic={topic} />
    </>
  );
}

export function CheckBoard({items, ticks, topic, headline, facts, onTick}: {items: readonly Labelled[];
  ticks: ReadonlySet<number>; topic: Topic; headline: string; facts: readonly SceneFact[];
  onTick: (index: number) => void}) {
  const tone = TOPIC_TONE[topic];
  const wide = items.length > 5;
  return (
    <>
      <div className={cx(LEFT, 'top-[84px] bottom-[108px] gap-4')}>
        <div className="flex items-end justify-between gap-6">
          <h2 className="max-w-[500px] text-[34px] leading-10 font-bold tracking-[-.025em] text-balance">{headline}</h2>
          <p className="flex-none text-[28px] leading-10 font-bold tabular-nums" aria-live="polite">
            <RollingDigits text={String(ticks.size)} /><span className={tone.soft}>{` af ${String(items.length)}`}</span></p>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div role="group" aria-label="Tjekliste" className={cx('grid gap-3', wide && 'grid-cols-2')}>
            {items.map((item, index) => {
              const on = ticks.has(index);
              return (
                <TapToggle key={item.label} isSelected={on} onChange={() => { onTick(index); }}
                  className={cx(pressable, 'flex min-h-[72px] items-center gap-4 rounded-pv-l px-4 py-3 text-left',
                    tone.dark ? 'bg-pv-dark-2' : on ? 'bg-pv-surface/45' : 'bg-pv-surface')}>
                  <span aria-hidden="true" className={cx('grid size-9 flex-none place-items-center rounded-[11px]',
                    on ? 'bg-pv-ink text-pv-on-dark' : 'shadow-[inset_0_0_0_2.5px_rgb(var(--pv-rgb)/.34)]')}>
                    <motion.span initial={false} animate={{opacity: on ? 1 : 0, scale: on ? 1 : .6}}
                      transition={{...TRANSITION.quick, opacity: TRANSITION.fade}}>
                      <Glyph name="check" size={24} stroke={2.6} /></motion.span>
                  </span>
                  <span className={cx('min-w-0 font-semibold wrap-break-word', item.label.length > 40
                    ? 'text-[19px] leading-6' : 'text-[24px] leading-[30px]', on && tone.soft)}>{item.label}
                    {item.detail ? <span className={cx('block text-[18px] leading-6 font-normal', tone.soft)}>
                      {item.detail}</span> : null}</span>
                </TapToggle>
              );
            })}
          </div>
        </ScrollArea>
        <Facts facts={facts} tone={tone} />
      </div>
      <RightProp topic={topic} />
    </>
  );
}

const BARS = {foot: FLOOR - 100, height: 216} as const;
/** Whether every bar's name has room under it; else the comparison is a table. */
export const underBars = (labels: readonly string[]) =>
  labels.every(label => stands(label, 21, columnOf(labels.length, PATH.chad) - 16, 2));

export function Bars({rows, topic, headline, facts, picked, onPick}: {
  rows: readonly {label: string; text: string; share: number}[]; topic: Topic; headline: string;
  facts: readonly SceneFact[]; picked: number | null; onPick: (index: number | null) => void}) {
  const tone = TOPIC_TONE[topic];
  const [dots] = useToneDots(tone);
  const gap = columnOf(rows.length, PATH.chad);
  const width = Math.floor(Math.min(208, gap - 24) / DOT) * DOT;
  return (
    <>
      <div className="absolute top-[84px] right-10 left-10 flex items-start justify-between gap-8">
        <Headline className="max-w-[860px]">{headline}</Headline>
        <Facts facts={facts} tone={tone} className="flex-none" />
      </div>
      <div role="group" aria-label="Sammenligning">
        {rows.map((row, index) => (
          <TapToggle key={row.label} isSelected={index === picked} aria-label={`${row.label}: ${row.text}`}
            onChange={on => { onPick(on ? index : null); }}
            className={cx(pressable, 'absolute flex flex-col items-center justify-end text-center',
              picked !== null && picked !== index && 'opacity-60')}
            style={{left: placeOf(index, rows.length, PATH.chad) - gap / 2, width: gap, top: BARS.foot - BARS.height,
              height: BARS.height + 100}}>
            <Dots width={width} height={BARS.height} value={row.share} paint={bar(dots, topic === 'natur')} />
            <span className={cx('mt-2 font-extrabold tracking-[-.03em]',
              row.text.length > 9 || rows.length > 4 ? 'text-[30px] leading-[50px]' : 'text-[42px] leading-[50px]')}>
              {row.text}</span>
            <span className={cx('h-[42px] px-2 text-[21px] leading-[27px] font-medium', tone.soft)}>{row.label}</span>
          </TapToggle>
        ))}
      </div>
    </>
  );
}

export function Table({columns, rows, topic, headline, facts}: {columns: readonly string[];
  rows: readonly {label: string; values: readonly (string | null)[]}[]; topic: Topic; headline: string;
  facts: readonly SceneFact[]}) {
  const tone = TOPIC_TONE[topic];
  const wide = columns.length > 2;
  const room = wide && rows.length > 3 ? 'py-3' : 'py-5';
  const longest = Math.max(...rows.flatMap(row => row.values.map(value => value?.length ?? 0)));
  return (
    <>
      <div className={cx('absolute top-[84px] left-10 flex flex-col gap-6',
        wide ? cx('right-10', OVER_CHAD) : 'bottom-[108px] w-[664px]')}>
        <Headline>{headline}</Headline>
        <ScrollArea className="flex min-h-0 flex-1 flex-col">
          <table className="my-auto w-full table-fixed border-collapse text-left">
            <thead><tr className={cx('text-[21px] leading-7 font-semibold', tone.accent)}>
              <td className={columns.length > 1 ? 'w-[28%]' : 'w-[56%]'} />
              {columns.map(column => <th key={column} scope="col" className="pb-2 pl-4 font-semibold">{column}</th>)}
            </tr></thead>
            <tbody>{rows.map(row => (
              <tr key={row.label} className="border-t border-pv-ink/10 align-baseline">
                <th scope="row" className={cx(room, 'pr-2 text-[26px] leading-8 font-bold tracking-[-.015em]',
                  'wrap-break-word')}>{row.label}</th>
                {row.values.map((value, index) => (
                  <td key={columns[index]} className={cx(room, 'pl-4 font-bold tracking-[-.025em] wrap-break-word',
                    longest <= (columns.length > 1 ? 8 : 12) && !wide ? 'text-[46px] leading-[50px]' : longest <= 14 ? 'text-[34px] leading-10'
                      : 'text-[22px] leading-7 font-semibold', !value && tone.soft)}>
                    {value ?? <span aria-label="Ikke oplyst">–</span>}</td>
                ))}
              </tr>
            ))}</tbody>
          </table>
        </ScrollArea>
        <Facts facts={facts} tone={tone} />
      </div>
      {wide ? null : <RightProp topic={topic} />}
    </>
  );
}

const tally = (team: 'home' | 'away', scorers: Extract<BoardHero, {kind: 'match'}>['scorers']) => {
  const names = new Map<string, string[]>();
  for (const row of scorers.filter(item => item.team === team))
    names.set(row.name, [...(names.get(row.name) ?? []), ...(row.minute ? [row.minute] : [])]);
  return [...names].map(([name, minutes]) => [name, minutes.map(minute => (/^\d+$/.test(minute) ? `${minute}.` : minute))
    .join(' ')].filter(Boolean).join(' '));
};
/** The pitch lies over Chad's head, the ball on its spot. */
const PITCH = {top: 372, height: 128, ball: {width: 184, height: 120, dot: 4}} as const;

export function Match({hero, headline, facts}: HeroProps<Extract<BoardHero, {kind: 'match'}>>) {
  const tone = TOPIC_TONE.sport;
  const goals = {home: tally('home', hero.scorers), away: tally('away', hero.scorers)};
  // The names of many scorers need the pitch's place.
  const tall = (['home', 'away'] as const).some(team =>
    (hero[team].length <= 12 ? 54 : 40 * Math.ceil(hero[team].length / 14)) + goals[team].length * 36 > 172);
  const side = (team: 'home' | 'away') => {
    const name = hero[team];
    const many = goals[team].length > 5;
    return (
      <div className={cx('flex w-[320px] flex-col gap-2 pt-9', team === 'home' ? 'items-end text-right' : '')}>
        <p className={cx('font-bold tracking-[-.03em] text-balance wrap-break-word', name.length <= 12
          ? 'text-[50px] leading-[54px]' : 'text-[36px] leading-[40px]')}>{name}</p>
        {goals[team].map(row => <p key={row} className={cx('font-medium', tone.soft,
          many ? '-mt-2 text-[17px] leading-[21px]' : 'text-[22px] leading-7')}>{row}</p>)}
      </div>
    );
  };
  return (
    <>
      <div className="absolute top-[84px] right-10 left-10 text-center">
        <p className={cx('text-[26px] leading-[34px] font-medium', tone.soft)}>
          {[headline, ...facts.map(fact => fact.value)].join(' · ')}</p>
      </div>
      <div className="absolute top-[156px] right-10 left-10 flex justify-center gap-10">
        {side('home')}
        {hero.homeScore === null || hero.awayScore === null
          ? <p className="flex-none pt-9 text-[60px] leading-[60px] font-bold tracking-[-.03em]">mod</p>
          : <p className="flex-none text-[208px] leading-[184px] font-extrabold tracking-[-.05em]">
            {hero.homeScore}<span className="mx-4 font-bold">–</span>{hero.awayScore}</p>}
        {side('away')}
      </div>
      {tall ? null : (
        <div className="absolute left-10" style={{top: PITCH.top}}>
          <Dots width={SCENE.w - 80 - 4} height={PITCH.height} paint={pitch} />
          <div className="absolute -top-[30px] left-1/2 -translate-x-1/2">
            <Dots {...PITCH.ball} paint={PROPS.sport} /></div>
        </div>
      )}
    </>
  );
}

// The Earth hangs in the Sun's light, over Chad's head. The year is the picked part.
const SUN = {x: 676, y: 316} as const;
const SUMMER = /sommer|juni|juli|august/i;

export function Orbit({hero, topic, headline, facts, picked, onPick}: HeroProps<PictureHero> & {picked: number | null;
  onPick: (index: number | null) => void}) {
  const tone = TOPIC_TONE[topic];
  const part = picked === null ? null : hero.parts[picked];
  return (
    <>
      <div className="absolute" style={{left: SUN.x - 260, top: SUN.y - 184}}>
        <Dots width={728} height={368} paint={sun} /></div>
      <div className="absolute" style={{left: 884, top: SUN.y - 108}}>
        <Dots width={216} height={216} paint={earth} value={part && SUMMER.test(part.label) ? 1 : 0} /></div>
      <div className="absolute top-[84px] bottom-[116px] left-10 flex w-[430px] flex-col gap-6">
        <Headline width={430}>{headline}</Headline>
        <ScrollArea className="min-h-0 flex-1">
          <Picks items={hero.parts} picked={picked} large={false} tone={tone} onPick={onPick} /></ScrollArea>
        <Facts facts={facts} tone={tone} />
      </div>
    </>
  );
}

export function PictureBoard({image, parts, picked, topic, headline, facts, onPick, caption}: {image: ReactNode;
  parts: readonly Labelled[]; picked: number | null; topic: Topic; headline: string; facts: readonly SceneFact[];
  onPick: (index: number | null) => void; caption?: string}) {
  const tone = TOPIC_TONE[topic];
  return (
    <>
      <div className="absolute top-[84px] bottom-[124px] left-10 flex w-[452px] flex-col gap-6">
        <Headline width={430}>{headline}</Headline>
        <ScrollArea className="min-h-0 flex-1">
          {parts.length ? <Picks items={parts} picked={picked} large={false} tone={tone} onPick={onPick} /> : null}
          {caption ? <p className={cx('text-[21px] leading-[30px]', tone.soft)}>{caption}</p> : null}
        </ScrollArea>
        <Facts facts={facts} tone={tone} />
      </div>
      {image}
    </>
  );
}

/** The picture itself, on the table's right. */
export function ScenePicture({picture, loads, failed, onFail}: {picture: Pick<Picture, 'url' | 'alt' | 'kind'>;
  loads: boolean; failed: boolean; onFail: () => void}) {
  const cover = picture.kind === 'album_cover';
  return (
    <div className={cx('absolute top-[92px] overflow-hidden rounded-pv-widget bg-pv-surface/50',
      cover ? 'right-10 size-[400px]' : 'right-10 h-[400px] w-[560px]')}>
      {loads && !failed ? <img src={picture.url} alt={picture.alt} decoding="async" referrerPolicy="no-referrer"
        width={cover ? 400 : 560} height={400} onError={onFail} className="size-full object-cover" />
        : <p className="grid size-full place-items-center p-8 text-center text-[20px] leading-7 text-pv-ink-2">
          {loads ? 'Billedet kunne ikke indlæses.' : 'Billedet hentes ikke igen i historikken.'}</p>}
    </div>
  );
}

export const SKY = () => (
  <div className="absolute inset-0 opacity-70"><Dots width={SCENE.w - 4} height={SCENE.h - 4} paint={stars} /></div>
);

// ---- The bottom edge -------------------------------------------------------------------------------------------------

export type PillState = 'ready' | 'busy' | 'done' | 'running' | 'failed';
export interface ScenePillProps {
  glyph: GlyphName | FilledName;
  label: string;
  state?: PillState;
  /** The first thing to do is the dark one. */
  strong?: boolean;
  dark?: boolean;
  opens?: string;
  onPress: () => void;
}

/** One thing to do. It answers the finger at once and then says how it went; it never locks. */
/** In a wrapper `group/key` with data-brief it is only its icon; its words are still its name. */
export function ScenePill({glyph, label, state = 'ready', strong = false, dark = false, opens, onPress}: ScenePillProps) {
  const icon = state === 'done' ? 'check' : glyph;
  return (
    <TapButton onPress={onPress} data-action-state={state} {...(opens ? {'data-opens': opens} : {})}
      {...(state === 'busy' ? {'data-busy': 'true'} : {})}
      className={cx(pressable, 'flex h-16 max-w-full min-w-0 items-center gap-3 rounded-pv-pill pr-7 pl-5',
        'text-[21px] leading-7 font-semibold whitespace-nowrap data-[busy]:animate-pv-pulse',
        'motion-reduce:data-[busy]:animate-none group-data-brief/key:px-[19px]',
        strong ? (dark ? 'bg-pv-surface text-pv-ink' : 'bg-pv-ink text-pv-on-dark')
          : dark ? 'bg-pv-dark-2 text-pv-on-dark' : 'bg-pv-surface text-pv-ink')}>
      {state === 'running' ? <span aria-hidden="true" className="grid size-7 flex-none place-items-center">
        <span className="size-4 rounded-full bg-pv-timer-accent" /></span>
        : <Glyph name={icon} size={26} stroke={2} />}
      <span className="truncate tabular-nums group-data-brief/key:sr-only">
        <RollingDigits text={label} still={1} /></span>
    </TapButton>
  );
}

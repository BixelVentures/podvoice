// One open answer: the picture (ui/SvarScene.tsx), Chad in it, and what can be done with it. The table's colour is the
// topic's, the largest thing on it is the answer, and Chad is the way to go on: he is pressed to talk, and he moves to
// what is pointed at. Everything the family does here is kept on the answer (svar-use.ts).
import {AnimatePresence, motion, useIsPresent, useReducedMotion} from 'motion/react';
import {useState} from 'react';
import type {ReactNode} from 'react';
import type {Source} from '../../lib/answers/content';
import {TRANSITION} from '../../lib/motion/tokens';
import type {Answer} from '../../screens/answers/types';
import {cx, Glyph, Notice, pressable, ScrollArea, TapButton, TapToggle} from '../../ui';
import {Chad} from '../../ui/Chad';
import {VOICE_CAPTION} from '../../ui/VoicePanel';
import {Bars, barSpot, CHAD_SIZE, CheckBoard, ChoiceList, CORNER, Figure, Match, MATCH_SPOT, onPath, Orbit, PictureBoard,
  PLAN_Y, POT_SPOT, propSpot, Quantity, SCENE, ScenePicture, SKY, STEP_Y, Steps, stoneX, SUN_SPOT, Table, Timeline,
  TOPIC_TONE, wideTable, Words} from '../../ui/SvarScene';
import type {Spot} from '../../ui/SvarScene';
import {useAnswerVoice} from '../answer-voice';
import type {AnswerVoiceControl} from '../answer-voice';
import {useWallMicLevel, useWallOutputLevel} from '../wall-talk';
import {svarClock, svarKind} from './svar-model';
import {amountText, barsOf, clockOf, sceneOf, shareOf, ticksOf} from './svar-scene';
import type {Scene} from './svar-scene';
import {SvarAction, TimerPill} from './SvarActions';
import {touchAnswer, useSvarUse} from './svar-use';
import type {Use} from './svar-use';

const BICYCLE = {url: 'assets/bicycle-drivetrain-illustration.webp', kind: 'illustration' as const,
  alt: 'Cyklens baghjul, kæde og pedaler, set fra siden.'};

/** Where Chad sits in this answer, as it stands now. */
export function spotOf(scene: Scene | null, use: Use | undefined): Spot {
  if (!scene) return propSpot('viden');
  const {hero, topic} = scene;
  switch (hero?.kind) {
    case 'quantity':
      return topic === 'mad' ? POT_SPOT : {...propSpot(topic), x: propSpot(topic).x - 704, foot: propSpot(topic).foot - 8};
    case 'steps': {
      const at = Math.min(use?.step ?? 0, hero.steps.length - 1);
      return {x: stoneX(at, hero.steps.length), foot: STEP_Y + 2, size: 168};
    }
    case 'timeline':
      return onPath(hero.events) ? {x: stoneX(Math.min(use?.picked ?? 0, hero.events.length - 1), hero.events.length),
        foot: PLAN_Y + 2, size: 156} : propSpot(topic);
    case 'comparison': {
      const bars = barsOf(hero);
      return bars ? barSpot(bars.map(item => item.share)) : wideTable(hero.columns.length) ? CORNER : propSpot(topic);
    }
    case 'match':
      return MATCH_SPOT;
    case 'picture':
      return hero.picture === 'orbit' ? SUN_SPOT : CORNER;
    case 'cover':
      return CORNER;
    default:
      return propSpot(topic);
  }
}

// ---- Chad ------------------------------------------------------------------------------------------------------------

// Where his body ends inside his own square picture.
const FOOT = .86;

function voiceStatus({phase, microphone, error}: AnswerVoiceControl) {
  const listening = phase === 'listening' || phase === 'interrupted' || phase === 'followup';
  if (listening && microphone.muted) return 'Mikrofon slukket';
  if (phase === 'error') return error?.trim() || VOICE_CAPTION.error;
  return phase === 'ready' ? 'Tryk på Chad, og spørg videre' : VOICE_CAPTION[phase];
}

function ChadHere({voice, spot}: {voice: AnswerVoiceControl; spot: Spot}) {
  const reduced = useReducedMotion() ?? false;
  const mic = useWallMicLevel();
  const output = useWallOutputLevel();
  const {phase, microphone} = voice;
  const listening = phase === 'listening' || phase === 'interrupted' || phase === 'followup';
  const muted = listening && microphone.muted;
  const level = phase === 'speaking' ? output : listening && !muted ? mic : null;
  const status = voiceStatus(voice);
  const dismiss = phase === 'error' ? voice.onDismiss : undefined;
  const scale = spot.size / CHAD_SIZE;
  const place = {x: spot.x - CHAD_SIZE / 2, y: spot.foot - CHAD_SIZE * FOOT, scale};
  return (
    <motion.div className="absolute top-0 left-0" initial={false} animate={place}
      transition={reduced ? {duration: 0} : TRANSITION.snappy}
      style={{width: CHAD_SIZE, height: CHAD_SIZE, zIndex: spot.behind ? 0 : 2,
        transformOrigin: `50% ${String(FOOT * 100)}%`}}>
      <TapButton id="chad-panel-action" data-chad-phase={phase} onPress={dismiss ?? voice.onPress}
        aria-label={dismiss ? 'Luk beskeden' : phase === 'ready' ? 'Tryk for at tale med Chad'
          : phase === 'error' ? 'Prøv igen' : 'Stop samtalen med Chad'}
        {...(phase === 'ready' ? {} : {'aria-description': voice.hint ? `${status}. ${voice.hint}` : status})}
        className={cx(pressable, 'relative block rounded-full')}>
        {spot.filled ? <span aria-hidden="true" className="absolute top-[21%] left-[13%] h-[61%] w-[75%]
          bg-[radial-gradient(closest-side,#ffb583_76%,transparent_99%)]" /> : null}
        <span className="relative block"><Chad phase={muted ? 'ready' : phase} size={CHAD_SIZE} level={level ?? 0} />
        </span>
      </TapButton>
    </motion.div>
  );
}

function VoiceLine({voice, dark, corner}: {voice: AnswerVoiceControl; dark: boolean; corner: boolean}) {
  const {phase, microphone} = voice;
  const live = phase !== 'ready' && phase !== 'error';
  const open = !microphone.muted && (phase === 'listening' || phase === 'interrupted' || phase === 'followup');
  const status = voiceStatus(voice);
  const hint = phase === 'error' ? voice.hint ?? (voice.onDismiss ? null : 'Tryk på Chad for at prøve igen') : null;
  return (
    <div className={cx('flex min-w-0 flex-1 items-center gap-4', corner && 'pl-[132px]')}>
      {live ? (
        <TapToggle aria-label={microphone.muted ? 'Slå mikrofon til' : 'Slå mikrofon fra'} isSelected={microphone.muted}
          onChange={microphone.toggle} className={cx(pressable, 'grid size-14 flex-none place-items-center rounded-full',
            microphone.muted ? 'bg-pv-ink text-pv-on-dark' : dark ? 'bg-pv-dark-2' : 'bg-pv-surface',
            dark && microphone.muted && 'bg-pv-surface text-pv-ink')}>
          <Glyph name={microphone.muted ? 'microphoneOff' : 'microphone'} size={26} stroke={2} />
        </TapToggle>
      ) : null}
      <div role="status" aria-atomic="true" className="grid min-w-0 flex-1">
        <AnimatePresence initial={false}>
          <motion.p key={status} initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
            transition={TRANSITION.fade} className={cx('min-w-0 self-center [grid-area:1/1]',
              live || phase === 'error' ? 'text-[24px] leading-[30px] font-semibold' : 'text-[20px] leading-7 font-medium',
              open && !dark && 'text-pv-voice-ink', open && dark && 'text-pv-voice-open',
              phase === 'error' && (dark ? 'text-pv-danger-tint' : 'text-pv-danger'),
              phase === 'ready' && (dark ? 'text-pv-on-dark-2' : 'text-pv-ink-2'))}>
            {status}
            {hint ? <span className={cx('block text-[18px] leading-6 font-medium', dark ? 'text-pv-on-dark-2'
              : 'text-pv-ink-2')}>{hint}</span> : null}
          </motion.p>
        </AnimatePresence>
      </div>
    </div>
  );
}

// ---- The answer ------------------------------------------------------------------------------------------------------

function StepTimer({id, name, seconds, dark}: {id: string; name: string; seconds: number; dark: boolean}) {
  return <div className="mt-3 flex"><TimerPill id={id} title={name} label={null} seconds={seconds} strong dark={dark} /></div>;
}

function Hero({scene, answer, use, id, enter}: {scene: Scene; answer: Answer; use: Use | undefined; id: string;
  enter: boolean}) {
  const [broken, setBroken] = useState(false);
  const {hero, topic, headline, facts} = scene;
  const shared = {topic, headline, facts};
  const picked = use?.picked ?? null;
  const pick = (index: number | null) => { touchAnswer(id, {picked: index ?? undefined}); };
  switch (hero?.kind) {
    case 'number': {
      const unit = hero.total && hero.unit !== '%' ? [hero.unit, 'af', hero.total].filter(Boolean).join(' ') : hero.unit;
      return <Figure {...shared} value={hero.value} unit={unit} label={hero.label} part={shareOf(hero)}
        time={clockOf(hero.value)} />;
    }
    case 'word':
      return <Figure {...shared} headline={headline === hero.value ? '' : headline} value={hero.value} unit={hero.unit}
        label={hero.label} note={hero.note} part={null} />;
    case 'quantity': {
      const portions = use?.portions ?? hero.portions;
      const factor = portions / hero.portions;
      return <Quantity {...shared} portions={portions} of={hero.of} changed={portions !== hero.portions}
        level={.3 + .6 * Math.min(1, (portions - 1) / 11)}
        rows={hero.items.map(item => ({label: item.label, unit: item.unit,
          amount: amountText(item.amount * factor, item.unit, factor !== 1)}))}
        onPortions={next => {
          touchAnswer(id, {portions: next === hero.portions ? undefined : Math.min(24, Math.max(1, next))});
        }} />;
    }
    case 'steps': {
      const at = Math.min(use?.step ?? 0, hero.steps.length - 1);
      const now = hero.steps[at];
      return <Steps {...shared} steps={hero.steps} at={at} enter={enter || use?.step !== undefined}
        onStep={next => { touchAnswer(id, {step: next}); }}
        timer={now?.seconds ? <StepTimer key={`timer-${String(at)}`} id={id} seconds={now.seconds} dark={!!TOPIC_TONE[topic].dark}
          name={`${scene.title || svarKind(answer)}, trin ${String(at + 1)}`} /> : null} />;
    }
    case 'timeline':
      return <Timeline {...shared} events={hero.events} at={picked ?? 0}
        time={clockOf(hero.events[0]?.time ?? '')} onPick={pick} />;
    case 'list': {
      if (!hero.check) return <ChoiceList {...shared} items={hero.items} picked={picked} onPick={pick} />;
      const ticks = new Set(use?.ticks ?? ticksOf(answer));
      return <CheckBoard {...shared} items={hero.items} ticks={ticks} onTick={index => {
        const next = new Set(ticks);
        if (!next.delete(index)) next.add(index);
        touchAnswer(id, {ticks: [...next].sort((a, b) => a - b)});
      }} />;
    }
    case 'comparison': {
      const bars = barsOf(hero);
      return bars ? <Bars {...shared} rows={bars} picked={picked} onPick={pick} />
        : <Table {...shared} columns={hero.columns} rows={hero.rows} />;
    }
    case 'match':
      return <Match {...shared} hero={hero} />;
    case 'picture':
      return hero.picture === 'orbit' ? <Orbit {...shared} hero={hero} picked={picked} onPick={pick} />
        : <PictureBoard {...shared} parts={hero.parts} picked={picked} onPick={pick}
          image={<ScenePicture picture={BICYCLE} loads failed={broken} onFail={() => { setBroken(true); }} />} />;
    case 'cover':
      return <PictureBoard {...shared} parts={[]} picked={null} onPick={pick}
        caption={`${hero.image.caption} · ${hero.image.credit}`}
        image={<ScenePicture picture={hero.image} loads={hero.loads} failed={broken}
          onFail={() => { setBroken(true); }} />} />;
    default:
      return <Words {...shared} />;
  }
}

/** The sky is dark all day: it has the same colours in the evening look (styles/evening.css). */
const ownNight = (dark: boolean) => dark ? {'data-daylight': ''} : {};

function SourceSheet({sources, dark}: {sources: readonly Source[]; dark: boolean}) {
  return (
    <motion.div {...ownNight(dark)} initial={{opacity: 0, y: -8}} animate={{opacity: 1, y: 0}} exit={{opacity: 0}}
      transition={{...TRANSITION.quick, opacity: TRANSITION.fade}}
      className={cx('absolute top-[76px] right-8 z-[4] w-[420px] rounded-pv-l p-5 shadow-pv-float',
        dark ? 'bg-pv-dark-2 text-pv-on-dark' : 'bg-pv-surface text-pv-ink')}>
      <ScrollArea as="ul" className="grid max-h-[320px] gap-3" aria-label="Kilder og grundlag">
        {sources.map(source => (
          <li key={source.id} className="text-[18px] leading-6">
            {'url' in source ? <a className="font-semibold underline underline-offset-4" href={source.url}
              target="_blank" rel="noopener noreferrer">{source.label}</a>
              : <span className="font-semibold">{source.label}</span>}
            <span className="block text-[17px] leading-6 opacity-80">{'url' in source ? source.scope
              : source.scope === 'conversation_answer' ? 'Chads egen forklaring' : 'Modtaget værktøjsresultat'}</span>
          </li>
        ))}
      </ScrollArea>
    </motion.div>
  );
}

const rise = (delay: number, reduced: boolean) => ({
  hidden: {opacity: 0, y: reduced ? 0 : 18},
  shown: {opacity: 1, y: 0, transition: reduced ? TRANSITION.reduced
    : {...TRANSITION.smooth, delay, opacity: {...TRANSITION.fade, delay}}},
});

interface AnswerProps {
  answer: Answer;
  scene: Scene | null;
  enter: boolean;
  children: ReactNode;
}

function OneAnswer({answer, scene, enter, children}: AnswerProps) {
  const present = useIsPresent();
  const reduced = useReducedMotion() ?? false;
  const use = useSvarUse(state => state.uses[answer.receiptId ?? answer.id]);
  const id = answer.receiptId ?? answer.id;
  const dark = scene ? TOPIC_TONE[scene.topic].dark ?? false : false;
  const steps = scene?.hero?.kind === 'steps' ? scene.hero.steps : [];
  // A wait that stands on its own step is not offered twice.
  const actions = (scene?.actions ?? []).filter(action =>
    !(action.kind === 'timer' && steps.some(step => step.seconds === action.seconds)));
  const at = Math.min(use?.step ?? 0, steps.length - 1);
  return (
    <motion.div {...ownNight(dark)} className={cx('pointer-events-none absolute inset-0 z-[1]',
      '[&_[data-pv-scroll]]:pointer-events-auto [&_a]:pointer-events-auto [&_button]:pointer-events-auto',
      scene ? TOPIC_TONE[scene.topic].ink : 'text-pv-ink')} inert={!present}
      initial={enter ? 'hidden' : false} animate="shown" exit={{opacity: 0, transition: TRANSITION.fade}}>
      <motion.div className="absolute inset-0" variants={rise(0, reduced)}>
        {scene ? <Hero scene={scene} answer={answer} use={use} id={id} enter={enter} /> : (
          <p role="status" className="absolute top-[240px] left-10 w-[620px] text-[44px] leading-[50px] font-bold
            tracking-[-.025em]">Visningen kunne ikke læses.</p>
        )}
      </motion.div>
      <motion.div variants={rise(.16, reduced)}
        className="absolute right-8 bottom-6 left-10 flex h-16 items-center justify-between gap-6">
        {children}
        <div role="group" aria-label="Det kan du gøre" className="flex flex-none items-center gap-3">
          {steps.length > 1 ? (
            <>
              {at > 0 ? <StepKey label="Forrige trin" glyph="back" dark={dark} onPress={() => {
                touchAnswer(id, {step: at - 1});
              }} /> : null}
              {at < steps.length - 1 ? <StepKey label="Næste trin" strong dark={dark} onPress={() => {
                touchAnswer(id, {step: at + 1});
              }} /> : null}
            </>
          ) : null}
          {scene ? actions.map((action, index) => <SvarAction key={JSON.stringify(action)} action={action} id={id}
            title={scene.title || svarKind(answer)} strong={index === 0 && steps.length < 2} dark={dark} />) : null}
        </div>
      </motion.div>
    </motion.div>
  );
}

function StepKey({label, glyph, strong = false, dark, onPress}: {label: string; glyph?: 'back'; strong?: boolean;
  dark: boolean; onPress: () => void}) {
  return (
    <TapButton aria-label={label} onPress={onPress} className={cx(pressable, 'flex h-16 flex-none items-center rounded-pv-pill',
      'text-[21px] font-semibold', glyph ? 'w-16 justify-center' : 'px-8',
      strong !== dark ? 'bg-pv-ink text-pv-on-dark' : 'bg-pv-surface text-pv-ink', !strong && dark && 'bg-pv-dark-2 text-pv-on-dark')}>
      {glyph ? <Glyph name={glyph} size={28} stroke={2} /> : label}
    </TapButton>
  );
}

export interface SvarDetailProps {
  answer: Answer;
  /** Every answer of the conversation, oldest first; the open one among them. */
  thread: readonly Answer[];
  connected: boolean;
  failed: boolean;
  /** It takes another answer's place while someone looks: it arrives. */
  enter: boolean;
  /** What the screen says about the add-on (stopped, no link). */
  note: ReactNode;
  onTurn: (answer: Answer) => void;
}

function stateNote(state: string, failed: boolean): ReactNode {
  if (failed) return <Notice compact level="fejl" title="Svaret kom ikke frem" text="Prøv igen." />;
  if (state === 'offline') return <Notice compact level="info" title="Offline" />;
  if (state === 'interrupted') return <Notice compact level="handling" title="Svaret blev afbrudt" />;
  if (state === 'error') return <Notice compact level="fejl" title="Grundlaget kunne ikke opdateres" />;
  return null;
}

const turnName = (answer: Answer) => (answer.title ?? '').trim() || svarKind(answer);

export function SvarDetail({answer, thread, connected, failed, enter, note, onTurn}: SvarDetailProps) {
  const reduced = useReducedMotion() ?? false;
  const voice = useAnswerVoice();
  const [sourcesOf, setSourcesOf] = useState<string | null>(null);
  const id = answer.receiptId ?? answer.id;
  const use = useSvarUse(state => state.uses[id]);
  const scene = sceneOf(answer);
  const spot = spotOf(scene, use);
  const tone = scene ? TOPIC_TONE[scene.topic] : {table: 'bg-pv-surface', ink: 'text-pv-ink', soft: 'text-pv-ink-2',
    dark: false};
  const dark = tone.dark ?? false;
  const daylight = ownNight(dark);
  const state = answer.historical ? 'ready' : connected ? answer.readStatus ?? answer.status ?? 'ready' : 'offline';
  const sources = !answer.historical && scene?.sources.length ? scene.sources : null;
  const open = sourcesOf === id && sources;
  const told = note ?? stateNote(state, failed);
  return (
    <article data-answer-card="" data-answer-current="true" data-answer-id={answer.id} data-answer-family={answer.kind}
      data-answer-state={scene ? state : 'unreadable'} data-answer-topic={scene?.topic}
      aria-label={scene?.title || scene?.headline || svarKind(answer)}
      className={cx('relative isolate flex-none overflow-hidden rounded-pv-widget font-pv')}
      style={{width: SCENE.w, height: SCENE.h}}>
      <AnimatePresence initial={false}>
        <motion.div key={tone.table} {...daylight} aria-hidden="true" className={cx('absolute inset-0 -z-[1]', tone.table)}
          initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.dissolve}>
          {dark ? <SKY /> : null}
        </motion.div>
      </AnimatePresence>
      {voice ? <ChadHere voice={voice} spot={spot} /> : null}
      <header {...daylight} className={cx('pointer-events-none absolute top-6 right-8 left-10 z-[3] flex h-11 items-center gap-4',
        tone.ink)}>
        <p className={cx('min-w-0 flex-1 truncate text-[21px] leading-7 font-semibold', tone.soft)}>
          {scene?.title || svarKind(answer)}
          {answer.observedAt ? <span className="font-medium opacity-80">{` · ${svarClock(answer.observedAt)}`}</span> : null}
        </p>
        {thread.length > 1 ? (
          <div role="group" aria-label="Svar i samtalen" className="pointer-events-auto flex max-w-[640px] gap-2
            overflow-x-auto [scrollbar-width:none]">
            {thread.map(item => (
              <TapButton key={item.receiptId ?? item.id} data-answer-turn="" onPress={() => { onTurn(item); }}
                {...(item === answer ? {'aria-current': 'true'} : {})}
                className={cx(pressable, 'h-11 max-w-[200px] flex-none truncate rounded-pv-pill px-5 text-[17px]',
                  'font-semibold', item === answer ? (dark ? 'bg-pv-surface text-pv-ink' : 'bg-pv-ink text-pv-on-dark')
                    : dark ? 'bg-pv-dark-2 text-pv-on-dark' : 'bg-pv-surface/70 text-pv-ink')}>
                {turnName(item)}
              </TapButton>
            ))}
          </div>
        ) : null}
        {sources ? (
          <TapButton aria-expanded={!!open} onPress={() => { setSourcesOf(open ? null : id); }}
            className={cx(pressable, 'pointer-events-auto h-11 flex-none rounded-pv-pill px-5 text-[17px] font-semibold',
              dark ? 'bg-pv-dark-2 text-pv-on-dark' : 'bg-pv-surface/70 text-pv-ink')}>
            {open ? 'Skjul kilder' : 'Kilder'}
          </TapButton>
        ) : null}
      </header>
      <AnimatePresence initial={false}>
        {open ? <SourceSheet key="sources" sources={open} dark={dark} /> : null}
      </AnimatePresence>
      {told ? <div className="absolute top-[22px] left-1/2 z-[3] w-max max-w-[520px] -translate-x-1/2">{told}</div> : null}
      <AnimatePresence initial={false}>
        <OneAnswer key={id} answer={answer} scene={scene} enter={enter}>
          {voice ? <VoiceLine voice={voice} dark={dark} corner={spot === CORNER} /> : <span />}
        </OneAnswer>
      </AnimatePresence>
    </article>
  );
}

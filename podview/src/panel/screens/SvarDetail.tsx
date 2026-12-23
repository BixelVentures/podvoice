// One open answer: the picture (ui/SvarScene.tsx), what can be done with it, and Chad. The table's colour is the
// topic's, and the largest thing on it is the answer. Chad is the way to go on: he is pressed to talk, and he stands
// bottom right on every answer, whatever it holds, with what he says beside him and the keys to the left (owner,
// 23 Dec). Everything the family does here is kept on the answer (svar-use.ts).
import {AnimatePresence, motion, useIsPresent, useReducedMotion} from 'motion/react';
import {useLayoutEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import type {Source} from '../../lib/answers/content';
import {useGlide} from '../../lib/motion/glide';
import {TRANSITION} from '../../lib/motion/tokens';
import type {Answer} from '../../screens/answers/types';
import {cx, Glyph, Notice, pressable, ScrollArea, TapButton, TapToggle} from '../../ui';
import {Chad} from '../../ui/Chad';
import {VOICE_CAPTION} from '../../ui/VoicePanel';
import {Bars, CHAD, CheckBoard, ChoiceList, Figure, Match, Orbit, PictureBoard, Quantity, SCENE, ScenePicture, SKY,
  Steps, Table, Timeline, TOPIC_TONE, Words} from '../../ui/SvarScene';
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

// ---- Chad ------------------------------------------------------------------------------------------------------------

// His own square picture is larger than his body: he leans, and his thoughts rise from him.
const PORTRAIT = {size: 228, left: -24, top: -42} as const;

function voiceStatus({phase, microphone, error}: AnswerVoiceControl) {
  const listening = phase === 'listening' || phase === 'interrupted' || phase === 'followup';
  if (listening && microphone.muted) return 'Mikrofon slukket';
  if (phase === 'error') return error?.trim() || VOICE_CAPTION.error;
  return phase === 'ready' ? 'Spørg videre' : VOICE_CAPTION[phase];
}

function ChadHere({voice}: {voice: AnswerVoiceControl}) {
  const mic = useWallMicLevel();
  const output = useWallOutputLevel();
  const {phase, microphone} = voice;
  const listening = phase === 'listening' || phase === 'interrupted' || phase === 'followup';
  const muted = listening && microphone.muted;
  const level = phase === 'speaking' ? output : listening && !muted ? mic : null;
  const status = voiceStatus(voice);
  const dismiss = phase === 'error' ? voice.onDismiss : undefined;
  return (
    <TapButton id="chad-panel-action" data-chad-phase={phase} onPress={dismiss ?? voice.onPress}
      aria-label={dismiss ? 'Luk beskeden' : phase === 'ready' ? 'Tryk for at tale med Chad'
        : phase === 'error' ? 'Prøv igen' : 'Stop samtalen med Chad'}
      {...(phase === 'ready' ? {} : {'aria-description': voice.hint ? `${status}. ${voice.hint}` : status})}
      className={cx(pressable, 'absolute z-[2] block rounded-[64px]')} style={CHAD}>
      <span className="pointer-events-none absolute" style={{left: PORTRAIT.left, top: PORTRAIT.top}}>
        <Chad phase={muted ? 'ready' : phase} size={PORTRAIT.size} level={level ?? 0} /></span>
    </TapButton>
  );
}

/** The microphone's key, left of his words: it glides when they get longer or shorter, and fades where it stood. */
function LineMic({microphone, dark}: {microphone: AnswerVoiceControl['microphone']; dark: boolean}) {
  const present = useIsPresent();
  const reduced = useReducedMotion() ?? false;
  const key = useRef<HTMLDivElement>(null);
  const stood = useRef({left: 0, top: 0});
  useGlide(key);
  useLayoutEffect(() => {
    const node = key.current;
    if (!node) return;
    if (present) {
      Object.assign(node.style, {position: '', left: '', top: ''});
      stood.current = {left: node.offsetLeft, top: node.offsetTop};
    } else {
      Object.assign(node.style, {position: 'absolute', left: `${String(stood.current.left)}px`,
        top: `${String(stood.current.top)}px`});
    }
  });
  return (
    <motion.div ref={key} inert={!present} aria-hidden={present ? undefined : true} className="flex-none"
      initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
      transition={reduced ? TRANSITION.reduced : TRANSITION.fade}>
      <TapToggle aria-label={microphone.muted ? 'Slå mikrofon til' : 'Slå mikrofon fra'} isSelected={microphone.muted}
        onChange={microphone.toggle} className={cx(pressable, 'grid size-14 place-items-center rounded-full',
          microphone.muted ? 'bg-pv-ink text-pv-on-dark' : dark ? 'bg-pv-dark-2' : 'bg-pv-surface',
          dark && microphone.muted && 'bg-pv-surface text-pv-ink')}>
        <Glyph name={microphone.muted ? 'microphoneOff' : 'microphone'} size={26} stroke={2} />
      </TapToggle>
    </motion.div>
  );
}

/** His words. The next ones take the place in the line; these fade exactly where they were read. */
function LineWords({children, className, foot, over}: {children: ReactNode; className: string; foot: string;
  over: boolean}) {
  const present = useIsPresent();
  return <motion.p aria-hidden={present ? undefined : true} initial={{opacity: 0}} animate={{opacity: 1}}
    exit={{opacity: 0}} transition={TRANSITION.fade}
    className={cx('text-right', className, (over || !present) && cx('absolute right-0', foot))}>{children}</motion.p>;
}

/** What he says, right beside him, with the microphone's key while they talk. `crowded`: three keys want the room, so
 *  the words stand over the microphone instead of beside it. Everything here is placed in the answer's strip, whose
 *  foot never moves. */
function VoiceLine({voice, dark, crowded}: {voice: AnswerVoiceControl; dark: boolean; crowded: boolean}) {
  const {phase, microphone} = voice;
  const failed = phase === 'error';
  const live = phase !== 'ready' && !failed;
  const open = !microphone.muted && (phase === 'listening' || phase === 'interrupted' || phase === 'followup');
  const status = voiceStatus(voice);
  const hint = failed ? voice.hint ?? (voice.onDismiss ? null : 'Tryk på Chad for at prøve igen') : null;
  // Beside the 56 px key his 30 px line stands in the middle of it.
  const over = live && crowded;
  const foot = !live ? 'bottom-0' : crowded ? 'bottom-[62px]' : 'bottom-[13px]';
  return (
    <div className={cx('ml-auto flex flex-none items-center', !over && 'gap-4')}>
      <AnimatePresence initial={false}>
        {live ? <LineMic key="mic" microphone={microphone} dark={dark} /> : null}
      </AnimatePresence>
      <div role="status" aria-atomic="true" className="grid justify-items-end">
        <AnimatePresence initial={false}>
          <LineWords key={status} foot={foot} over={over} className={cx('text-balance',
            failed ? 'max-w-[320px] text-[20px] leading-[25px] font-semibold' : 'whitespace-nowrap',
            live ? 'text-[24px] leading-[30px] font-semibold' : !failed && 'text-[20px] leading-7 font-medium',
            open && !dark && 'text-pv-voice-ink', open && dark && 'text-pv-voice-open',
            failed && (dark ? 'text-pv-danger-tint' : 'text-pv-danger'),
            phase === 'ready' && (dark ? 'text-pv-on-dark-2' : 'text-pv-ink-2'))}>
            {status}
            {hint ? <span className={cx('block text-[17px] leading-[22px] font-medium', dark ? 'text-pv-on-dark-2'
              : 'text-pv-ink-2')}>{hint}</span> : null}
          </LineWords>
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
  voice: AnswerVoiceControl | null;
}

function OneAnswer({answer, scene, enter, voice}: AnswerProps) {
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
  const guide = steps.length > 1;
  // Three keys and a long word from Chad do not fit in one line: the last keys are their icons, never half a word.
  const crowded = actions.length + (guide ? 1 : 0) > 2;
  const failed = voice?.phase === 'error';
  const words = !crowded || (!failed && !guide) ? actions.length : failed && guide ? 0 : 1;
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
      <motion.div variants={rise(.16, reduced)} data-answer-strip=""
        className="absolute bottom-6 left-10 flex h-16 items-end gap-6" style={{width: CHAD.left - 12 - 40}}>
        <div role="group" aria-label="Det kan du gøre" className="flex min-w-0 items-center gap-3">
          {guide ? (
            <>
              <StepKey label="Forrige trin" glyph="back" dark={dark} disabled={at === 0} onPress={() => {
                touchAnswer(id, {step: at - 1});
              }} />
              <StepKey label="Næste trin" strong dark={dark} disabled={at === steps.length - 1} onPress={() => {
                touchAnswer(id, {step: at + 1});
              }} />
            </>
          ) : null}
          {scene ? actions.map((action, index) => (
            <div key={JSON.stringify(action)} className="group/key min-w-0 empty:hidden"
              {...(index < words ? {} : {'data-brief': ''})}>
              <SvarAction action={action} id={id} title={scene.title || svarKind(answer)}
                strong={index === 0 && !guide} dark={dark} />
            </div>)) : null}
        </div>
        {voice ? <VoiceLine voice={voice} dark={dark} crowded={crowded} /> : null}
      </motion.div>
    </motion.div>
  );
}

/** Both keys always stand in their places: a quick finger on »Næste trin« never meets the other one. */
function StepKey({label, glyph, strong = false, dark, disabled, onPress}: {label: string; glyph?: 'back';
  strong?: boolean; dark: boolean; disabled: boolean; onPress: () => void}) {
  return (
    <TapButton aria-label={label} isDisabled={disabled} onPress={onPress} className={cx(pressable,
      'flex h-16 flex-none items-center rounded-pv-pill text-[21px] font-semibold',
      glyph ? 'w-16 justify-center' : 'px-8',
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
  const scene = sceneOf(answer);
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
        <motion.div key={tone.table} {...daylight} data-answer-table="" aria-hidden="true"
          className={cx('absolute inset-0 -z-[1]', tone.table)} initial={{opacity: 0}} animate={{opacity: 1}}
          exit={{opacity: 0}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.dissolve}>
          {dark ? <SKY /> : null}
        </motion.div>
      </AnimatePresence>
      {voice ? <ChadHere voice={voice} /> : null}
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
        <OneAnswer key={id} answer={answer} scene={scene} enter={enter} voice={voice} />
      </AnimatePresence>
    </article>
  );
}

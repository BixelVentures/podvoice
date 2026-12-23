// Håndstyring, the hidden try-out page (reached by holding the version line in Skærm og enhed, panel/hand-trial.tsx):
// Øv dig, with the user's own hand in dots, waking the screen and six gestures to learn; Prøv på Hjem, on a made-up
// Hjem with the hand as a small pointer; and the five-minute test. The camera is on only after »Tænd kamera« and goes
// off by itself when the page closes, PodView is left, Ro begins, Chad talks, or nobody showed a hand for three
// minutes. Results stay in memory until PodView is loaded again; no picture is kept or sent.
// Seeing and understanding a hand (model.ts, camera.ts, engine.ts) knows nothing of how it looks (feel.ts,
// hand-dots.ts, Boards.tsx): a new look replaces only the latter.
import {AnimatePresence, motion} from 'motion/react';
import {useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {useStore} from 'zustand';
import {TRANSITION} from '../../lib/motion/tokens';
import {Button, cx, Glyph, Segment, Spinner, SwitchKey} from '../../ui';
import {closeHandTrial, useHandTrial} from '../hand-trial';
import {useRest} from '../Rest';
import {talking, useWallTalk} from '../wall-talk';
import {Board, TEST_TILES} from './Boards';
import {cameraParts, HandCamera, onPanelAway} from './camera';
import type {Off} from './camera';
import type {Line, Say} from './camera-measure';
import {LOOK} from './feel';
import {GestureDrawing} from './GestureDrawing';
import type {Rgb} from './hand-dots';
import {MeasureResult, Measuring} from './Measure';
import {forgetModelFiles} from './model';
import {ResultView} from './Result';
import {GOAL, Session, useLastResult} from './session';
import type {Mode} from './session';
import {Trial, WAKES} from './trial';
import {ANSWER, ASK, coach, DONE, GESTURES, MEASURE, metres, nameOf, OFF, PAUSED, PRIVACY} from './words';

const ON_DARK: Rgb = [247, 246, 243];
/** While a hand is in the picture Ro waits (its three quiet minutes start again). */
const STIR_MS = 10_000;

const MODES = [{id: 'practice', label: 'Øv dig'}, {id: 'home', label: 'Prøv på Hjem'}, {id: 'test', label: 'Testen'}] as
  const satisfies readonly {id: Mode; label: string}[];

function build() {
  let camera: HandCamera | null = null;
  const session = new Session(() => camera?.pace() ?? {perSecond: null, ms: 0, engine: 'GPU'});
  camera = new HandCamera(frame => {
    session.frame(frame);
    if (session.resting(frame.now)) camera?.pass(frame.now);
  }, cameraParts(() => talking(useWallTalk.getState())));
  return {camera, session};
}

function useCameraRules({camera, session}: ReturnType<typeof build>) {
  useEffect(() => {
    const off = [
      onPanelAway(() => { if (camera.state.getState().is !== 'off') camera.stop('away'); }),
      useWallTalk.subscribe(state => {
        if (talking(state) && camera.state.getState().is !== 'off') camera.stop('chad');
      }),
      useRest.subscribe(state => { if (state.active) closeHandTrial(); }),
      // At once, not when the page has faded.
      useHandTrial.subscribe(state => { if (!state.open) camera.close(); }),
      camera.state.subscribe(state => {
        if (state.is === 'off' || state.is === 'on' && state.paused) session.dark();
      }),
    ];
    const stir = setInterval(() => { if (session.live.view?.points) useRest.getState().stir(); }, STIR_MS);
    const tick = setInterval(() => { if (session.store.getState().test) session.tick(); }, 100);
    return () => {
      for (const stop of off) stop();
      clearInterval(stir);
      clearInterval(tick);
      camera.close();
      forgetModelFiles();
    };
  }, [camera, session]);
}

export function HandTrial() {
  const [parts] = useState(build);
  const {camera, session} = parts;
  useCameraRules(parts);
  const state = useStore(camera.state);
  const testing = useStore(session.store, ({test}) => test !== null);
  const result = useLastResult(({result: last}) => last);
  const [mode, setMode] = useState<Mode>('practice');
  const [hand, setHand] = useState(true);
  const [reading, setReading] = useState(false);
  const [say, setSay] = useState<Say | null>(null);
  const [tone, setTone] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const on = state.is === 'on';
  // A test that ended opens its result.
  const [seen, setSeen] = useState(result);
  if (seen !== result) {
    setSeen(result);
    if (result) setReading(true);
  }
  const view = state.is === 'measuring' ? 'measuring' : lines ? 'measured' : reading && result ? 'result'
    : on ? mode : 'off';
  const measure = () => {
    setLines(null);
    setSay(null);
    void camera.measure(setSay, setTone).then(setLines);
  };
  const go = (next: Mode) => {
    session.stopTest();
    setReading(false);
    setMode(next);
  };
  return (
    <>
      <header className="relative flex h-24 shrink-0 items-center justify-end">
        {on && !testing ? (
          <div className="absolute left-1/2 w-[420px] -translate-x-1/2">
            <Segment aria-label="Håndstyring" options={MODES} value={view === 'result' ? 'test' : mode} onChange={go} />
          </div>
        ) : null}
        <div className="flex items-center gap-5">
          {on && mode !== 'practice' && !testing && view !== 'result' ? (
            <span className="flex items-center gap-2 text-[15px] font-semibold text-pv-ink-2">Hånd på skærmen
              <SwitchKey aria-label="Hånd på skærmen" isSelected={hand} onChange={setHand} /></span>
          ) : null}
          {on ? (
            <span className="flex items-center gap-2 text-[15px] font-semibold text-pv-ink-2" role="status">
              <i className={cx('block size-2.5 rounded-full bg-pv-live', state.paused && 'opacity-30')} />
              {state.paused ? 'Kamera på pause' : 'Kamera'}
            </span>
          ) : null}
        </div>
      </header>
      <AnimatePresence initial={false}>
        <motion.div key={view} className="absolute inset-x-6 top-24 bottom-6 flex" initial={{opacity: 0}}
          animate={{opacity: 1}} exit={{opacity: 0}} transition={TRANSITION.fade}>
          {view === 'measuring' ? <Measuring say={say} />
            : view === 'measured' && lines ? (
            <MeasureResult lines={lines} onAgain={measure} onDone={() => { setLines(null); }} />
          ) : view === 'result' && result ? (
            <ResultView result={result} onDone={() => { go('practice'); }} onAgain={() => { go('test'); }} />
          ) : view === 'practice' ? (
            <Practice session={session} paused={on && state.paused} />
          ) : view === 'home' ? (
            <Board kind="home" session={session} hand={hand} className="flex-1" />
          ) : view === 'test' ? (
            <Testing session={session} hand={hand} hasResult={!!result} onResult={() => { setReading(true); }} />
          ) : (
            <Start why={state.is === 'off' ? state.why : null} hasResult={!!result}
              onStart={() => { void camera.start(); }} onMeasure={measure} onResult={() => { setReading(true); }} />
          )}
        </motion.div>
      </AnimatePresence>
      {tone ? <div aria-hidden className="fixed inset-0 z-50" style={{background: tone}} /> : null}
    </>
  );
}

// Before the camera, and whenever it is off again: what happened, and the one key that goes on.
function Start({why, hasResult, onStart, onMeasure, onResult}: {why: Off | null; hasResult: boolean;
  onStart: () => void; onMeasure: () => void; onResult: () => void}) {
  const words = OFF[why ?? 'new'];
  return (
    <section className="flex flex-1 items-center justify-center gap-20 pb-16" aria-label={words.title}>
      <div className="flex w-[300px] shrink-0 justify-center">
        <GestureDrawing gesture="wake" playing tone={LOOK.awake} scale={3} /></div>
      <div className="w-[520px]">
        <h1 className="m-0 text-[52px] leading-[1.05] font-extrabold tracking-[-0.03em] text-balance">{words.title}</h1>
        <p className="m-0 mt-5 text-[22px] leading-8 text-pv-ink-2" role={why && why !== 'new' ? 'alert' : undefined}>
          {words.line}</p>
        <p className="m-0 mt-3 text-[22px] leading-8 text-pv-ink-2">{PRIVACY}</p>
        <div className="mt-9 flex items-center gap-3">
          <Button variant="primaer" onPress={onStart} isDisabled={why === null}>
            {why === null ? <><Spinner /> Starter kameraet</> : words.key}</Button>
          <Button variant="lys" onPress={onMeasure} isDisabled={why === null}>{MEASURE.key}</Button>
          {hasResult ? <Button variant="lys" onPress={onResult}>Se resultatet</Button> : null}
        </div>
      </div>
    </section>
  );
}

function Practice({session, paused}: {session: Session; paused: boolean}) {
  return (
    <div className="flex size-full gap-6">
      <div className="relative w-[736px] shrink-0 overflow-hidden rounded-pv-hero bg-pv-surface shadow-pv-edge">
        <Board kind="practice" session={session} hand className="size-full" />
        <Coach session={session} paused={paused} />
      </div>
      <Gestures session={session} />
    </div>
  );
}

function Coach({session, paused}: {session: Session; paused: boolean}) {
  const {phase, hint, open, focus, pull, did} = useStore(session.store);
  // A done gesture is said for a moment, then what comes next.
  const [told, setTold] = useState(did?.id ?? 0);
  const fresh = !!did && did.id !== told;
  useEffect(() => {
    if (!did) return;
    const timer = setTimeout(() => { setTold(did.id); }, 900);
    return () => { clearTimeout(timer); };
  }, [did]);
  const text = paused ? PAUSED : fresh ? DONE[did.what] : coach({phase, hint, open, focus, pull});
  return (
    <div className="pointer-events-none absolute inset-x-8 bottom-8 flex h-[72px] items-center justify-center
      text-center" role="status">
      <AnimatePresence initial={false}>
        <motion.p key={text} className={cx('absolute m-0 text-[30px] leading-9 font-extrabold tracking-[-0.02em]',
          fresh && 'text-pv-ok')} initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
          transition={TRANSITION.fade}>{text}</motion.p>
      </AnimatePresence>
    </div>
  );
}

function Gestures({session}: {session: Session}) {
  const {counts, making} = useStore(session.store);
  const next = GESTURES.find(({id}) => counts[id] < GOAL)?.id ?? null;
  return (
    <ul className="m-0 grid w-[372px] shrink-0 list-none grid-rows-7 gap-1.5 p-0" aria-label="Bevægelser">
      {GESTURES.map(({id, name, how}) => {
        const count = Math.min(GOAL, counts[id]);
        const now = making === id;
        const done = count === GOAL;
        return (
          <li key={id} data-gesture={id} data-now={now ? '' : undefined} aria-current={now || undefined}
            className={cx('flex items-center gap-3 rounded-pv-l pr-5 pl-2 transition-colors',
              'duration-(--duration-pv-quick)',
              now ? 'bg-pv-dark text-pv-on-dark' : id === next ? 'bg-pv-surface shadow-pv-edge' : '')}>
            <GestureDrawing gesture={id} playing={now || (!making && id === next)} tone={now ? ON_DARK : LOOK.awake} />
            <span className="min-w-0 flex-1">
              <b className="block truncate text-xl leading-6 font-bold tracking-[-0.01em]">{name}</b>
              <span className={cx('block text-[15px] leading-5', now ? 'text-pv-on-dark-2' : 'text-pv-ink-3')}>
                {how}</span>
              <span className="mt-1.5 flex h-4 items-center gap-1.5" role="img"
                aria-label={`${String(count)} af ${String(GOAL)}`}>
                {Array.from({length: GOAL}, (_, dot) => (
                  <i key={dot} className={cx('block size-2.5 rounded-[2.5px] transition-colors',
                    'duration-(--duration-pv-quick)',
                    dot < count ? done ? 'bg-pv-ok' : now ? 'bg-pv-timer-accent' : 'bg-pv-ink'
                      : now ? 'bg-pv-on-dark/25' : 'bg-pv-ink/14')} />
                ))}
                {done ? <Glyph name="check" size={18} stroke={2.4} className="ml-1 text-pv-ok" /> : null}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Testing({session, hand, hasResult, onResult}: {session: Session; hand: boolean; hasResult: boolean;
  onResult: () => void}) {
  const test = useStore(session.store, ({test: now}) => now);
  const step = test?.step;
  let words: ReactNode;
  if (!step || step.kind === 'done') words = (
    <>
      <Big>Fem minutter</Big>
      <Small>Først vækker du skærmen fem gange. Så kommer {Trial.count} korte forsøg fra fire afstande, og til sidst et
        minut, hvor du bare laver noget andet. Siden tæller selv.</Small>
      <div className="mt-auto flex flex-col items-start gap-3">
        <Button variant="primaer" onPress={() => { session.startTest(TEST_TILES); }}>Start testen</Button>
        {hasResult ? <Button variant="lys" onPress={onResult}>Se resultatet</Button> : null}
      </div>
    </>
  );
  else if (step.kind === 'mark') words = (
    <><Small>Stil dig</Small><Big>{metres(step.metres)}</Big><Small>fra skærmen</Small></>);
  else if (step.kind === 'busy') words = (
    <><Big>Lav noget andet</Big><Small>Rør i en gryde, tør bordet af, tal med hænderne. Prøv ikke at styre
      noget.</Small></>);
  else if (step.kind === 'down') words = (
    <><Small>{`${String(step.number)} af ${String(WAKES)}`}</Small><Big>Tag hånden ned</Big></>);
  else if (step.kind === 'wake') words = (
    <>
      <Small>{`${String(step.number)} af ${String(WAKES)}`}</Small>
      {test.answer ? <Answer how={test.answer} /> : <><Big>Væk skærmen</Big>
        <Small>Hold en åben hånd op, helt stille</Small></>}
    </>);
  else words = (
    <>
      <Small>{`${String(step.number)} af ${String(Trial.count)}`}</Small>
      {test.answer ? <Answer how={test.answer} />
        : <Big>{step.tile === null ? ASK[step.ask] : `${ASK.aim} ${nameOf(step.tile)}`}</Big>}
    </>
  );
  return (
    <div className="flex size-full gap-6">
      <Board kind="test" session={session} hand={hand} className="w-[736px] shrink-0" />
      <section className="flex w-[372px] flex-col gap-3 rounded-pv-hero bg-pv-surface p-8 shadow-pv-edge" role="status">
        {words}
        {step && step.kind !== 'done' ? (
          <div className="mt-auto flex items-end justify-between">
            <span className="text-[88px] leading-none font-medium tracking-[-0.05em] tabular-nums">
              {test.answer ? '' : test.seconds}</span>
            <Button variant="sekundaer" size={44} onPress={() => { session.stopTest(); }}>Stop</Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

const Answer = ({how}: {how: keyof typeof ANSWER}) =>
  <Big className={how === 'hit' ? 'text-pv-ok' : 'text-pv-danger'}>{ANSWER[how]}</Big>;
const Big = ({children, className}: {children: ReactNode; className?: string}) => (
  <h1 className={cx('m-0 text-[56px] leading-[1.02] font-extrabold tracking-[-0.03em] text-balance', className)}>
    {children}</h1>
);
const Small = ({children}: {children: ReactNode}) => (
  <p className="m-0 text-[22px] leading-8 text-pv-ink-2">{children}</p>
);

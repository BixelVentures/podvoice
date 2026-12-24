// Håndstyring, the hidden try-out page (reached by holding the version line in Skærm og enhed, panel/hand-trial.tsx):
// a made-up Hjem to walk about with one's own hand. The camera is on only after »Tænd kamera« and goes off by itself
// when the page closes, PodView is left, Ro begins, Chad talks, or nobody showed a hand for three minutes. No picture
// is kept or sent, and nothing in the house is switched.
// Seeing and understanding a hand (model.ts, camera.ts, engine.ts, wall.ts) knows nothing of how it looks (feel.ts,
// squares.ts, hand-live.ts, hand-drawing.ts, PracticeWall.tsx): a new look replaces only the latter.
import {AnimatePresence, motion} from 'motion/react';
import {useEffect, useState} from 'react';
import {useStore} from 'zustand';
import {TRANSITION} from '../../lib/motion/tokens';
import {Button, cx, Segment, Spinner} from '../../ui';
import {closeHandTrial, useHandTrial} from '../hand-trial';
import {useRest} from '../Rest';
import {talking, useWallTalk} from '../wall-talk';
import {cameraParts, HandCamera, onPanelAway} from './camera';
import type {Off, Starting} from './camera';
import type {Line, Say} from './camera-measure';
import {MeasureResult, Measuring} from './Measure';
import {forgetModelFiles} from './model';
import {Practice} from './practice';
import {PracticeWall} from './PracticeWall';
import {coach, LEARN, MEASURE, OFF, PAUSED, PRIVACY, STARTING, STEPS, UNSEEN} from './words';
import type {StepId} from './words';

/** While a hand is in the picture Ro waits (its three quiet minutes start again). */
const STIR_MS = 10_000;

function build() {
  const practice = new Practice();
  const camera: HandCamera = new HandCamera(frame => {
    practice.frame(frame);
    if (practice.resting(frame.now)) camera.pass(frame.now);
  }, cameraParts(() => talking(useWallTalk.getState())));
  return {camera, practice};
}

function useCameraRules({camera, practice}: ReturnType<typeof build>) {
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
        if (state.is === 'off' || state.is === 'on' && state.paused) practice.dark();
      }),
    ];
    const stir = setInterval(() => { if (practice.view?.points) useRest.getState().stir(); }, STIR_MS);
    const tick = setInterval(() => { practice.tick(performance.now()); }, 200);
    return () => {
      for (const stop of off) stop();
      clearInterval(stir);
      clearInterval(tick);
      camera.close();
      forgetModelFiles();
    };
  }, [camera, practice]);
}

export function HandTrial() {
  const [parts] = useState(build);
  const {camera, practice} = parts;
  useCameraRules(parts);
  const state = useStore(camera.state);
  const [step, setStep] = useState<StepId>('normal');
  const [say, setSay] = useState<Say | null>(null);
  const [tone, setTone] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const on = state.is === 'on';
  const view = state.is === 'measuring' ? 'measuring' : lines ? 'measured' : on ? 'wall' : 'off';
  const measure = () => {
    setLines(null);
    setSay(null);
    void camera.measure(setSay, setTone).then(setLines);
  };
  const choose = (next: StepId) => {
    setStep(next);
    practice.pace(STEPS.find(({id}) => id === next)?.stride ?? 1);
  };
  return (
    <>
      <AnimatePresence initial={false}>
        <motion.div key={view}
          className={cx('absolute flex', view === 'wall' ? 'inset-0' : 'inset-x-6 top-24 bottom-6')}
          initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}} transition={TRANSITION.fade}>
          {view === 'measuring' ? <Measuring say={say} />
            : view === 'measured' && lines ? (
              <MeasureResult lines={lines} onAgain={measure} onDone={() => { setLines(null); }} />
            ) : view === 'wall' ? (
              <>
                <PracticeWall practice={practice} />
                <Bar practice={practice} paused={on && state.paused} unseen={on && state.unseen === true}
                  step={step} onStep={choose} />
              </>
            ) : (
              <Start why={state.is === 'off' ? state.why : null}
                step={state.is === 'starting' ? state.step : 'camera'} onStart={() => { void camera.start(); }}
                onMeasure={measure} />
            )}
        </motion.div>
      </AnimatePresence>
      {tone ? <div aria-hidden className="fixed inset-0 z-50" style={{background: tone}} /> : null}
    </>
  );
}

// The top line at the right, for the eyes and a finger: what to do now, how far a step is, and that the camera is on.
function Bar({practice, paused, unseen, step, onStep}: {practice: Practice; paused: boolean; unseen: boolean;
  step: StepId; onStep: (step: StepId) => void}) {
  const state = useStore(practice.store);
  const text = paused ? PAUSED : unseen ? UNSEEN
    : coach(state, practice.wall.thing(state.focus)?.kind ?? 'plain');
  return (
    <div className={cx('absolute top-0 right-6 flex h-24 items-center gap-6', state.ringing && 'text-pv-on-dark')}>
      <p role="status" className="relative m-0 h-6 w-[300px] text-right text-[17px] leading-6 font-semibold">
        <AnimatePresence initial={false}>
          <motion.span key={text} className="absolute right-0 whitespace-nowrap" initial={{opacity: 0}}
            animate={{opacity: 1}} exit={{opacity: 0}} transition={TRANSITION.fade}>{text}</motion.span>
        </AnimatePresence>
      </p>
      <div className="flex items-center gap-3">
        <span className="text-[15px] font-semibold">Skridt</span>
        <div className="w-[290px] text-pv-ink">
          <Segment aria-label="Skridt" options={STEPS} value={step} onChange={onStep} /></div>
      </div>
      <span className="flex items-center gap-2 text-[15px] font-semibold" role="img"
        aria-label={paused ? 'Kamera på pause' : 'Kamera til'}>
        <i className={cx('block size-2.5 rounded-full bg-pv-live', paused && 'opacity-30')} />
        <span>{paused ? 'Kamera på pause' : 'Kamera'}</span>
      </span>
    </div>
  );
}

// Before the camera, and whenever it is off again: what happened, the one key that goes on, and the whole language.
function Start({why, step, onStart, onMeasure}: {why: Off | null; step: Starting; onStart: () => void;
  onMeasure: () => void}) {
  const words = OFF[why ?? 'new'];
  return (
    <section className="flex flex-1 items-center justify-center gap-20 pb-16" aria-label={words.title}>
      <div className="w-[520px]">
        <h1 className="m-0 text-[52px] leading-[1.05] font-extrabold tracking-[-0.03em] text-balance">{words.title}</h1>
        <p className="m-0 mt-5 text-[22px] leading-8 text-pv-ink-2" role={why === null ? 'status' : why !== 'new' ? 'alert' : undefined}>
          {why === null ? STARTING[step] : words.line}</p>
        <p className="m-0 mt-3 text-[22px] leading-8 text-pv-ink-2">{PRIVACY}</p>
        <div className="mt-9 flex items-center gap-3">
          <Button variant="primaer" onPress={onStart} isDisabled={why === null}>
            {why === null ? <><Spinner /> Starter kameraet</> : words.key}</Button>
          <Button variant="lys" onPress={onMeasure} isDisabled={why === null}>{MEASURE.key}</Button>
        </div>
      </div>
      <dl className="m-0 w-[400px] divide-y divide-pv-ink/8">
        {LEARN.map(([does, gives]) => (
          <div key={does} className="py-4">
            <dt className="text-[22px] leading-7 font-bold tracking-[-0.01em]">{does}</dt>
            <dd className="m-0 text-[17px] leading-6 text-pv-ink-3">{gives}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

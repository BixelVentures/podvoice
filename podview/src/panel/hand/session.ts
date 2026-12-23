// One visit to the try-out page: the hand's logic, the practice music and tiles, the counting and the test, joined.
// Every picture from the camera comes in through `frame`; `live` holds what is drawn every frame (feel.ts), and the
// store what React shows (changed only when it differs).
import {create} from 'zustand';
import type {Frame, HandCamera} from './camera';
import {HandEngine} from './engine';
import type {HandView, Hint, Phase} from './engine';
import {MUSIC, PULL_AT, pushed, Stage} from './stage';
import type {Did} from './stage';
import {resultOf, Trial} from './trial';
import type {Result, TrialStep} from './trial';
import {gestureOf} from './words';
import type {GestureId} from './words';

export type Mode = 'practice' | 'home' | 'test';
/** How often each is made before it counts as learned. */
export const GOAL = 5;
/** A hand that never opens for this long hangs down or holds something: the camera looks for another one. */
const REST_MS = 2000;

export interface Finished extends Result {
  perSecond: number | null;
  engine: string;
}

export interface Snapshot {
  phase: Phase;
  hint: Hint;
  focus: string;
  track: number;
  playing: boolean;
  open: string | null;
  /** What is held, as far as the words need it. */
  pull: {axis: 'x' | 'y' | null; left: boolean; far: boolean};
  /** The gesture being made right now, and how often each was made here. */
  making: GestureId | null;
  counts: Record<GestureId, number>;
  /** The last thing done (`id` tells two alike apart). */
  did: {what: Did | 'wake'; id: number} | null;
  test: {step: TrialStep; answer: 'hit' | 'wrong' | 'missed' | null; seconds: number} | null;
}

const COUNTS: Record<GestureId, number> = {wake: 0, next: 0, previous: 0, pause: 0, volume: 0, open: 0, back: 0};
const STILL = {axis: null, left: false, far: false} as const;

// The last test's result stays until PodView is loaded again, never on disk.
export const useLastResult = create<{result: Finished | null}>(() => ({result: null}));

export class Session {
  readonly engine = new HandEngine();
  readonly stage = new Stage();
  readonly store = create<Snapshot>(() => ({
    phase: 'away', hint: null, focus: MUSIC, track: 0, playing: true, open: null, pull: STILL, making: null,
    counts: COUNTS, did: null, test: null,
  }));
  /** For the drawing only. */
  live: {view: HandView | null; aspect: number; didAt: number; wokeAt: number} =
    {view: null, aspect: 4 / 3, didAt: -Infinity, wokeAt: -Infinity};
  private readonly pace: () => ReturnType<HandCamera['pace']>;
  private readonly now: () => number;
  private trial: Trial | null = null;
  private restFrom: number | null = null;
  private counts = COUNTS;
  private did: Snapshot['did'] = null;
  private tiles: readonly string[] = [];

  /** `pace` is what the camera measured, for the result. */
  constructor(pace: () => ReturnType<HandCamera['pace']>, now: () => number = () => performance.now()) {
    this.pace = pace;
    this.now = now;
  }

  frame({now, hands, aspect}: Frame) {
    const {view, events} = this.engine.update(now, hands);
    const did = this.stage.update(view, events);
    this.live.view = view;
    this.live.aspect = aspect;
    if (events.some(event => event.type === 'wake')) {
      this.live.wokeAt = now;
      this.trial?.woke(now);
      this.count('wake', 'wake');
    }
    if (did) {
      this.live.didAt = now;
      this.trial?.did(did, now);
      this.count(did, gestureOf(did));
    }
    this.tick(now);
  }

  /** True once each time a hand has been there for a while without opening. */
  resting(now: number) {
    const {view} = this.live;
    if (view?.phase !== 'seen' || view.hint !== 'open') this.restFrom = null;
    else this.restFrom ??= now;
    if (this.restFrom === null || now - this.restFrom < REST_MS) return false;
    this.restFrom = now;
    return true;
  }

  private count(what: Did | 'wake', gesture: GestureId) {
    this.did = {what, id: (this.did?.id ?? 0) + 1};
    if (!this.trial) this.counts = {...this.counts, [gesture]: this.counts[gesture] + 1};
  }

  /** The camera is off: no hand, and a test stops where it was. */
  dark() {
    this.engine.reset();
    this.live.view = null;
    this.restFrom = null;
    this.stopTest();
  }

  /** The page shows other things to aim at. */
  show() {
    this.stage.open = null;
    this.stage.locked = false;
    this.stage.aimAt(MUSIC);
    this.publish();
  }

  startTest(tiles: readonly string[]) {
    this.tiles = tiles;
    this.trial = new Trial(this.now(), tiles);
    this.prepare();
    this.publish();
  }

  stopTest() {
    this.trial = null;
    this.stage.locked = false;
    this.publish();
  }

  /** Time passes, with or without a hand. */
  tick(now = this.now()) {
    const {trial, stage} = this;
    const awake = this.engineAwake();
    if (trial?.tick(now, awake ? stage.focus : null, awake || this.live.view?.phase === 'waking')) {
      this.prepare();
      if (trial.step.kind === 'done') {
        const {perSecond, engine} = this.pace();
        useLastResult.setState({result: {...resultOf(trial), perSecond, engine}});
        this.stopTest();
      }
    }
    this.publish();
  }

  private engineAwake() {
    const phase = this.live.view?.phase;
    return phase === 'awake' || phase === 'holding';
  }

  // Each try starts from the same place: nothing open, and the aim on the music, where it stays unless it is asked for.
  private prepare() {
    const step = this.trial?.step;
    if (!step) return;
    this.stage.open = null;
    this.stage.playing = true;
    if (step.kind === 'try' && this.stage.volume > 60) this.stage.volume = 30;
    this.stage.locked = step.kind === 'try' && step.ask !== 'aim';
    if (step.kind !== 'busy') this.stage.aimAt(MUSIC);
  }

  private publish() {
    const {stage, live, trial} = this;
    const view = live.view;
    const grip = view?.grip ?? null;
    const holding = view?.phase === 'holding';
    const far = !!grip && (stage.open ? pushed(grip) >= 1 : Math.abs(grip.dx) >= PULL_AT);
    const pull = holding && grip ? {axis: grip.axis, left: grip.dx < 0, far} : STILL;
    let making: GestureId | null = null;
    if (view?.phase === 'waking') making = 'wake';
    else if (holding) {
      if (stage.open) making = 'back';
      else if (stage.focus !== MUSIC) making = pull.axis ? null : 'open';
      else making = pull.axis === 'x' ? (pull.left ? 'next' : 'previous') : pull.axis === 'y' ? 'volume' : 'pause';
    }
    const step = trial?.step;
    const next: Snapshot = {
      phase: view?.phase ?? 'away', hint: view?.hint ?? null, focus: stage.focus, track: stage.track,
      playing: stage.playing, open: stage.open, pull, making, counts: this.counts, did: this.did,
      test: trial && step ? {step, answer: trial.answer, seconds: Math.ceil(trial.left(this.now()) / 1000)} : null,
    };
    const before = this.store.getState();
    const same = (Object.keys(next) as (keyof Snapshot)[])
      .every(key => next[key] === before[key] || JSON.stringify(next[key]) === JSON.stringify(before[key]));
    if (!same) this.store.setState(next, true);
  }
}

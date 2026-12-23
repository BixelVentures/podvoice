// What the family has done with an answer: the persons chosen, the step they are on, what is ticked, what is pointed
// at and the timers started from it. It belongs to the answer (its receipt), not to the open screen, so an answer that
// is taken up again stands as it was left, also after the page has been loaded again. It is what Chad is told about
// the answer he is asked about (panel/wall-talk.ts) and what keeps the answer on the wall (svar-present.tsx).
// Only figures, places and a timer's own name are kept: never what was asked or said.
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';
import type {AnswerUse} from '../wall-talk';

export interface StartedTimer {
  name: string;
  seconds: number;
  at: number;
}

export interface Use {
  portions?: number | undefined;
  step?: number | undefined;
  ticks?: number[] | undefined;
  picked?: number | undefined;
  timers?: StartedTimer[] | undefined;
  /** The last touch on the answer itself (ms). */
  at: number;
}

interface UseState {
  uses: Record<string, Use | undefined>;
}

const LIMIT = 24;
const storage = createJSONStorage<UseState>(() => {
  try {
    return window.localStorage;
  } catch {
    return undefined as unknown as Storage;
  }
});

export const useSvarUse = create<UseState>()(
  persist<UseState>(() => ({uses: {}}), {name: 'podview.svar-use.v1', storage}),
);

/** Something was changed on this answer. */
export function touchAnswer(id: string, change: Partial<Omit<Use, 'at'>>, now = Date.now()) {
  useSvarUse.setState(({uses}) => {
    const next: Use = {...uses[id], ...change, at: now};
    const rest = Object.entries(uses).filter(([key, use]) => key !== id && use)
      .sort(([, a], [, b]) => (b?.at ?? 0) - (a?.at ?? 0)).slice(0, LIMIT - 1);
    return {uses: Object.fromEntries([[id, next], ...rest])};
  });
}

/** Answers that have left the add-on take what was done with them along. */
export function keepUses(ids: readonly string[]) {
  const known = new Set(ids);
  const {uses} = useSvarUse.getState();
  if (Object.keys(uses).every(id => known.has(id))) return;
  useSvarUse.setState({uses: Object.fromEntries(Object.entries(uses).filter(([id]) => known.has(id)))});
}

/** The use as Chad gets it: figures and places in the answer he already knows. */
export function toldChad(use: Use | undefined, now = Date.now()): AnswerUse | undefined {
  if (!use || !inUse(use)) return undefined;
  const {portions, step, ticks, picked} = use;
  const timers = (use.timers ?? []).filter(timer => endOf(timer) > now).map(timer => timer.seconds);
  return {...(portions === undefined ? {} : {portions}), ...(step === undefined ? {} : {step}),
    ...(ticks?.length ? {ticks} : {}), ...(picked === undefined ? {} : {picked}), ...(timers.length ? {timers} : {})};
}

const endOf = (timer: StartedTimer) => timer.at + timer.seconds * 1000;
/** An answer someone works with waits this long for the next touch on it: as an open recipe does. */
export const USE_STAY_MS = 30 * 60_000;
/** A longer timer (a roast, the night) is followed on Hjem and in Timer; it does not keep the wall lit. */
export const TIMER_STAY_MS = 2 * 60 * 60_000;

/** Until when the answer stays on the wall by itself: while it is in use, and while a timer from it runs. */
export function stayUntil(use: Use | undefined): number {
  if (!use || !inUse(use)) return 0;
  return Math.max(use.at + USE_STAY_MS,
    ...(use.timers ?? []).map(timer => Math.min(endOf(timer), timer.at + TIMER_STAY_MS)));
}

/** The answer is in the middle of something: a chosen amount, a step taken, a tick, a choice or a timer. */
export function inUse(use: Use | undefined): boolean {
  return !!use && (use.portions !== undefined || !!use.step || !!use.ticks?.length || use.picked !== undefined ||
    !!use.timers?.length);
}

export function resetSvarUse() {
  useSvarUse.setState({uses: {}});
}

// The timer bridge as the whole panel reads it (Hjem's widget, the topbar's chip, Ro, the alarm, a recipe's steps and
// the Timer screen). The screen itself (Timers.tsx) is not part of the page's start (panel/screen-chunks.ts).
import {useEffect} from 'react';
import {useStore} from 'zustand';
import {useShallow} from 'zustand/react/shallow';
import {commands, inFlight} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import {bridgeTimers, nextTimerTick, panelEndpoints, settleTimerWishes, timerWishKey, timerWishPrefix,
  useTimerStatus} from '../../lib/ha/timers';
import type {TimerAction, TimerEndpoint, TimerRead} from '../../lib/ha/timers';
import {useLink, usePanelConfig} from '../../lib/ha/transport';
import {useNow, useRefreshAt} from '../../lib/hooks/clock';
import type {Timer, TimerAccess} from '../../screens/timer/model';
import {timerName, timerPresentation} from '../../screens/timer/presentation';
import {timerLeft, timerLength} from '../../screens/timer/timer-model';
import type {WidgetState} from '../../ui';
import {wishNotice} from '../ui';

const waiting = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';

// The cards stay tappable without a link to HA (they show the last known snapshot, dimmed): a tap then reports
// »Ikke sendt« instead of being swallowed by a disabled control.
export function timerAccess(read: TimerRead | undefined, wish: Wish | undefined): TimerAccess {
  const observed = read?.status.ok === true;
  const adjust = wish && waiting(wish) ? (wish.value as TimerAction) : null;
  return {
    connected: observed,
    canStart: observed,
    canCancel: observed,
    restartIds: [],
    pending: wish?.phase === 'sending',
    waiting: waiting(wish),
    // Never locked: a tap during a command is its own wish (last tap wins).
    awaitingObservation: false,
    allowIndependentCancel: true,
    cancelBlockedIds: [],
    canAdjust: observed,
    adjustBlockedIds: [],
    adjustPending:
      adjust?.action === 'adjust' ? {timerId: adjust.timerId, deltaSeconds: adjust.deltaSeconds} : null,
    feedback: wishNotice(wish),
  };
}

// ONE timer (the owner, 29 Nov: »there should be just 1 timer«): the wall iPad's own endpoint, Talk, is THE timer of
// the panel, its screen, its Hjem widget, the topbar's chip, Ro and the alarm. A Voice PE is never offered as a second
// choice; its timers show on the Timer screen only while it is connected and one runs there (VoicePeTimers).
export function theTimer(endpoints: readonly TimerEndpoint[]): TimerEndpoint | null {
  return endpoints.find(item => item.kind === 'talk') ?? endpoints[0] ?? null;
}

export function useBridgeTimers() {
  const endpoints = panelEndpoints(usePanelConfig());
  return {endpoints, ...useEndpointTimers(theTimer(endpoints))};
}

// The timers that ended while Home Assistant was out of reach. Timer ids are never reused.
const endedAlone = new Set<string>();
const stops = (value: unknown) => (value as TimerAction | null)?.action === 'cancel';

// One endpoint's timers from the bridge, its wishes and what a card may do.
export function useEndpointTimers(endpoint: TimerEndpoint | null) {
  const link = useLink();
  const read = useTimerStatus(endpoint?.endpoint ?? null, link.generation);
  const prefix = endpoint ? timerWishPrefix(endpoint.endpoint) : null;
  const wishes = useStore(
    commands.store,
    useShallow(state =>
      prefix ? Object.values(state.wishes).filter((item): item is Wish => !!item?.key.startsWith(prefix)) : [],
    ),
  );
  const wishOf = (target: string) =>
    endpoint ? wishes.find(item => item.key === timerWishKey(endpoint.endpoint, target)) : undefined;
  // Only a read newer than a command's answer shows its effect (the bridge acts before it answers); a push that
  // arrived while the call was on its way, or the wish turning »awaiting«, proves nothing.
  const answered = wishes.map(item => item.answeredAt).join();
  useEffect(() => {
    if (endpoint && read.dataUpdatedAt) settleTimerWishes(commands, endpoint.endpoint, read.dataUpdatedAt);
  }, [read.dataUpdatedAt, endpoint, answered]);
  // Count down between reads while a timer runs: the page's clock is read again at each whole second after the read.
  const now = useNow();
  useRefreshAt(nextTimerTick(read.data, now));
  // Home Assistant is out of reach at 0:00: the page says itself that the time is up, and keeps saying it until a new
  // read tells what became of the timer. Not for one that was asked to stop: that it still runs is a guess.
  const outcomes = useStore(commands.store, state => state.outcomes);
  const timers = bridgeTimers(read.data, now, id => {
    if (link.connected) return endedAlone.has(id);
    const wish = wishOf(`id:${id}`);
    const outcome = endpoint ? outcomes[timerWishKey(endpoint.endpoint, `id:${id}`)] : undefined;
    if ((inFlight(wish) && stops(wish.value)) || (outcome?.as === 'unknown' && stops(outcome.value))) return false;
    endedAlone.add(id);
    return true;
  });
  const accessFor = (target: string) => timerAccess(read.data, wishOf(target));
  return {endpoint, read, timers, accessFor, wishFor: wishOf, startWish: wishOf('start')};
}

// When this page first saw each finished timer (the bridge's finished rows carry no time): »Timeren ringede 14.30«
// and the alarm's »ringede 14.39«. Timer ids are never reused.
const firstDone = new Map<string, number>();
export function doneAt(timer: Timer, now: number): number {
  const seen = firstDone.get(timer.id);
  if (seen !== undefined) return seen;
  firstDone.set(timer.id, now);
  return now;
}

// The Home shortcut's line: the running timer, else what can be done.
export const RECENT_MS = 6 * 3600_000;

// The Home widget's content (K-Widget timer): the first timer's count and state with its ring, else »Start en
// timer«.
export function useTimerWidget(): {state: WidgetState<'timer'>; prim: string; ctx: string; ring?: number;
  name?: string} {
  const {timers, endpoints, read} = useBridgeTimers();
  const now = useNow();
  const status = read.data?.status;
  const current = timerPresentation(timers).current ?? undefined;
  const last = status?.ok ? status.recent[0] : undefined;
  const at = last?.accepted_at;
  const until = at === undefined ? null : at * 1000 + RECENT_MS;
  // The line empties by itself when its six hours are up.
  useRefreshAt(until !== null && until > now ? until : null);
  if (!endpoints.length) return {state: 'startTom', prim: 'Start en timer', ctx: 'Ingen timer-endepunkt'};
  if (!current) {
    // »Senest brugt 5:00« for six hours after the last timer started here (K-Widget, besluttet 11. nov.), then an
    // empty line that keeps its height.
    return last && until !== null && now < until ? {state: 'start', prim: 'Start en timer',
      ctx: `Senest brugt ${timerLength(last.seconds)}`}
      : {state: 'startTom', prim: 'Start en timer', ctx: '\u00a0'};
  }
  const ring = current.duration ? Math.max(0, Math.min(1, current.remaining / current.duration)) : 1;
  const name = timerName(current);
  if (current.status === 'done') {
    return {state: 'faerdig', prim: 'Tiden er gået', ctx: name, name, ring: 1};
  }
  const paused = current.status === 'paused';
  const ctx = name === 'Timer' ? (paused ? 'På pause' : 'Tæller ned') : paused ? `På pause · ${name}` : name;
  return {state: paused ? 'pause' : 'koerer', prim: timerLeft(current.remaining), ctx, ring, name};
}

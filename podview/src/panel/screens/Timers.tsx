// Timer on HA: the PodVoice integration's timer bridge (pushed over podvoice/timer_subscribe; podvoice.timer_command_v2
// acts) for one of the endpoints the integration registered (panel config), one TimerFace (src/ui) per timer. The
// bridge owns the countdown and the page counts down between pushes. A tap is sent once; a read newer than its
// answer is its proof. Each timer has its own wish, so a tap on one card never shows on another.
import {AnimatePresence, motion} from 'motion/react';
import {useEffect, useRef, useState} from 'react';
import type {Ref} from 'react';
import {mergeRefs} from 'react-aria';
import {useStore} from 'zustand';
import {useShallow} from 'zustand/react/shallow';
import {commands, inFlight} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import {
  bridgeTimers,
  nextTimerTick,
  panelEndpoints,
  settleTimerWishes,
  timerWishKey,
  timerWishPrefix,
  useTimerCommands,
  useTimerStatus,
} from '../../lib/ha/timers';
import type {TimerAction, TimerEndpoint, TimerRead} from '../../lib/ha/timers';
import {useLink, usePanelConfig} from '../../lib/ha/transport';
import {useNow, useRefreshAt} from '../../lib/hooks/clock';
import {useProgress} from '../../lib/motion/value';
import {TRANSITION} from '../../lib/motion/tokens';
import type {Timer, TimerAccess, TimerEvent} from '../../screens/timer/model';
import {adjustAllowed, cancelAllowed, cardActions, cardContent, pageModel, recentChoices, runningLabel,
  timerName, timerPresentation} from '../../screens/timer/presentation';
import {adjustTimerDuration, timerDurationLabel, timerTime} from '../../screens/timer/timer-model';
import {Button, RecentTimers, SectionLabel, TimerDraft, TimerFace} from '../../ui';
import type {WidgetState} from '../../ui';
import {useScreenTitle} from '../titles';
import {LastKnown, Notice, wishNotice} from '../ui';

const PRESETS = [3, 5, 10, 15];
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
function useEndpointTimers(endpoint: TimerEndpoint | null) {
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

const DRAFT_SECONDS = 300;

// One timer's face (A-Timer, Timer-pause, Timer-faerdig): ±1 min in the ring and Annuller while it runs, Annuller while it is
// paused (the bridge has no resume: DECISIONS »no invented pause«). Done, the one key that ends it is »Stop alarm«
// while it rings (»Færdig« once nothing does), never a second Annuller, with »Start igen · 10 min« beside it.
function TimerPanel({timer, access, onCommand, now, ref}: {
  timer: Timer;
  access: TimerAccess;
  onCommand: (event: TimerEvent | {type: 'restart'; seconds: number}) => void;
  now: number;
  ref?: Ref<HTMLElement>;
}) {
  const done = timer.status === 'done';
  const alerted = timer.alerted === true;
  const completion = done ? {at: doneAt(timer, now), played: alerted, exhausted: false} : undefined;
  const content = cardContent(timer, 'detail', {live: true, completion});
  const actions = cardActions(timer, access, true);
  const [progress, panel] = useProgress<HTMLElement>(Number(content.progress), timer);
  const finishDisabled = !cancelAllowed(access) || access.cancelBlockedIds.includes(timer.id);
  const adjust = (deltaSeconds: number) => {
    if (adjustAllowed(timer, access, true, deltaSeconds))
      onCommand({type: 'timer', action: 'adjust', id: timer.id, deltaSeconds});
  };
  const duration = Number.isInteger(timer.duration) && (timer.duration ?? 0) > 0 ? timer.duration ?? 0 : null;
  const restart = done && duration !== null && !timer.stale;
  const tone = done ? 'faerdig' : timer.status === 'paused' ? 'pause' : 'koerer';
  return (
    <TimerFace
      ref={mergeRefs(panel, ref)}
      tone={tone}
      time={content.time}
      total={content.total}
      progress={content.progressKnown === 'true' || done ? progress : null}
      kicker={content.kicker}
      title={content.stateLabel}
      sub={content.state}
      long={content.long === 'true'}
      data-timer-id={content.timerId}
      data-status={content.status}
      aria-label={content.openLabel}
      aria-busy={access.waiting ? 'true' : undefined}
      {...(!actions.hidden ? {stepper: {
        minusDisabled: actions.minus.disabled, plusDisabled: actions.plus.disabled,
        minusBusy: actions.minus.loading, plusBusy: actions.plus.loading,
        onMinus: () => {
          adjust(-60);
        }, onPlus: () => {
          adjust(60);
        },
      }} : {})}
      actions={
        <>
          {/* A-Timer (the owner, 6 Dec): ±1 min inside the ring, so Annuller is the card's one primary key. */}
          <Button variant={done ? content.ringing ? 'alarm' : 'moerk' : 'lys'} size={56}
            {...(content.ringing ? {icon: 'stop' as const} : {})}
            aria-label={content.finishAria} isDisabled={finishDisabled} onPress={() => {
              if (!finishDisabled) onCommand({type: 'timer', id: timer.id, action: 'cancel'});
            }}>{content.finishLabel}</Button>
          {restart ? (
            <Button variant="moerk" size={56} icon="restart" isDisabled={finishDisabled} onPress={() => {
              if (!finishDisabled) onCommand({type: 'restart', seconds: duration});
            }}>{`Start igen · ${timerDurationLabel(duration)}`}</Button>
          ) : null}
        </>
      }
      note={
        <>
          <TimerNote feedback={access.feedback} busy={access.waiting} />
          <LastKnown className="text-pv-on-dark-3" />
        </>
      }
    />
  );
}

// The card's one feedback line (an unknown or refused outcome).
function TimerNote({feedback, busy}: {feedback: string; busy: boolean}) {
  return (
    <p className="text-pv-meta text-pv-on-dark-2" role="status" hidden={!feedback} aria-busy={busy}>
      {feedback}
    </p>
  );
}

const MotionPanel = motion.create(TimerPanel);

// A card's press as the bridge's command.
function useTimerActs(endpoint: TimerEndpoint | null, epoch: string | null) {
  const send = useTimerCommands();
  const act = (request: TimerAction) => {
    if (endpoint && epoch) send(endpoint.endpoint, epoch, request);
  };
  const onCommand = (timer: Timer) => (event: TimerEvent | {type: 'restart'; seconds: number}) => {
    if (event.type === 'restart') {
      act({action: 'restart', timerId: timer.id, seconds: event.seconds, name: timer.name === 'Timer' ? ''
        : timer.name ?? ''});
      return;
    }
    if (event.type !== 'timer') return;
    if (event.action === 'cancel')
      act({action: timer.status === 'done' ? 'acknowledge_finished' : 'cancel', timerId: timer.id});
    else if (event.action === 'adjust' && timer.sourceRevision)
      act({action: 'adjust', timerId: timer.id, deltaSeconds: event.deltaSeconds, expectedRevision: timer.sourceRevision});
  };
  return {act, onCommand};
}

// A Voice PE's own timers (set by voice on it), shown under the wall's timer only while that Voice PE is connected
// (its bridge read is ok) and a timer runs or rings there. Never a choice, never a second empty timer.
function VoicePeTimers({endpoint, now}: {endpoint: TimerEndpoint; now: number}) {
  const {read, timers, accessFor} = useEndpointTimers(endpoint);
  const status = read.data?.status;
  const {onCommand} = useTimerActs(endpoint, status?.ok ? status.epoch : null);
  if (!status?.ok || !timers.length) return null;
  return (
    <section className="flex flex-col gap-3" aria-label={`Timere på ${endpoint.name}`} data-timer-endpoint="voice_pe">
      <SectionLabel>{`På ${endpoint.name}`}</SectionLabel>
      {timers.map(timer => (
        <TimerPanel key={timer.id} timer={timer} access={accessFor(`id:${timer.id}`)} onCommand={onCommand(timer)}
          now={now} />
      ))}
    </section>
  );
}

export function TimersScreen() {
  const {endpoints, endpoint, read, timers, accessFor, startWish} = useBridgeTimers();
  const now = useNow();
  const [draft, setDraft] = useState(DRAFT_SECONDS);
  const status = read.data?.status;
  const epoch = status?.ok ? status.epoch : null;
  const {act, onCommand} = useTimerActs(endpoint, epoch);
  const voicePe = endpoints.filter(item => item.kind === 'voice_pe' && item.endpoint !== endpoint?.endpoint);
  const shown = timerPresentation(timers);
  const current = shown.current;
  // The current timer first (an unfinished alarm, then the one ending first); the others under it.
  const ordered = current ? [current, ...timers.filter(timer => timer.id !== current.id)] : [];
  const recent = recentChoices(status?.ok ? status.recent : []);
  const startAccess = accessFor('start');
  const page = pageModel({current, seconds: draft, access: startAccess, recent});
  // The screen's title follows the wall's timer: »Aktuel timer«, »Timer på pause«, »Afsluttet timer«; »Timer« without.
  useScreenTitle('timers', current ? runningLabel(current) : null);
  const form = useRef<HTMLFormElement>(null);
  const unavailable = !endpoints.length
    ? 'Timere kræver en PodVoice-højttaler (Voice PE eller Talk).'
    : status && !status.ok
      ? `Timerne kan ikke læses: ${status.error}`
      : read.isError
        ? 'Timerne kunne ikke hentes fra Home Assistant.'
        : '';
  const fill = (seconds: number) => {
    if (current || !Number.isInteger(seconds) || seconds < 1 || seconds > 86400) return;
    setDraft(seconds);
  };
  return (
    <section
      id="timers-view"
      className="relative flex flex-[1_0_auto] flex-col gap-4"
      aria-labelledby="timers-title"
    >
      <header hidden>
        <h1 id="timers-title">Timer</h1>
        <p>{endpoint ? endpoint.name : 'Ingen timer-endepunkt'}</p>
      </header>
      {unavailable ? <p className="max-w-[36ch] text-pv-body leading-normal text-pv-ink-3">{unavailable}</p> : null}
      {/* A new timer's face arrives, a finished one leaves out of the flow, and what is below glides into place. */}
      <AnimatePresence initial={false} mode="popLayout">
        {ordered.map(timer => (
          <MotionPanel key={timer.id} timer={timer} access={accessFor(`id:${timer.id}`)} onCommand={onCommand(timer)}
            now={now} layout="position" initial={{opacity: 0, scale: 0.96}} animate={{opacity: 1, scale: 1}}
            exit={{opacity: 0, scale: 0.96}} transition={{...TRANSITION.smooth, opacity: TRANSITION.fade}} />
        ))}
      </AnimatePresence>
      {epoch && !current ? (
        <TimerDraft
          ref={form}
          time={page.time}
          unit={page.unit}
          long={page.long === 'true'}
          presets={PRESETS.map(minutes => ({minutes, chosen: draft === minutes * 60, onPress: () => {
            fill(minutes * 60);
          }}))}
          onMinus={() => {
            fill(adjustTimerDuration(draft, -60));
          }}
          onPlus={() => {
            fill(adjustTimerDuration(draft, 60));
          }}
          onStart={() => {
            if (!page.startDisabled) act({action: 'start', seconds: draft, name: ''});
          }}
          minusDisabled={page.minusDisabled}
          plusDisabled={page.plusDisabled}
          draftDisabled={page.draftDisabled}
          startDisabled={page.startDisabled}
          busy={page.formBusy === true}
          note={<Notice text={wishNotice(startWish)} />}
        />
      ) : null}
      {voicePe.map(item => <VoicePeTimers key={item.endpoint} endpoint={item} now={now} />)}
      {epoch && !page.recentHidden ? (
        <RecentTimers choices={page.recent} isDisabled={page.recentWaiting} onChoose={seconds => {
          fill(seconds);
          // »Justér før start«: the draft comes into view.
          form.current?.scrollIntoView({block: 'nearest', behavior: 'instant'});
        }} />
      ) : null}
    </section>
  );
}

// The Home shortcut's line: the running timer, else what can be done.
export const RECENT_MS = 6 * 3600_000;
const clockOf = (seconds: number) => `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;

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
    return last && until !== null && now < until ? {state: 'start', prim: 'Start en timer', ctx: `Senest brugt ${timerTime(last.seconds)}`}
      : {state: 'startTom', prim: 'Start en timer', ctx: '\u00a0'};
  }
  const ring = current.duration ? Math.max(0, Math.min(1, current.remaining / current.duration)) : 1;
  const name = timerName(current);
  if (current.status === 'done') {
    return {state: 'faerdig', prim: 'Tiden er gået', ctx: name, name, ring: 1};
  }
  const paused = current.status === 'paused';
  const ctx = name === 'Timer' ? (paused ? 'På pause' : 'Tæller ned') : paused ? `På pause · ${name}` : name;
  return {state: paused ? 'pause' : 'koerer', prim: clockOf(current.remaining), ctx, ring, name};
}

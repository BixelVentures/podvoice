// Timer on HA: the PodVoice integration's timer bridge (pushed over podvoice/timer_subscribe; podvoice.timer_command_v2
// acts) for one of the endpoints the integration registered (panel config), one TimerFace (src/ui) per timer. The
// bridge owns the countdown and the page counts down between pushes. A tap is sent once; a read newer than its
// answer is its proof. Each timer has its own wish, so a tap on one card never shows on another.
import {AnimatePresence, motion} from 'motion/react';
import {useRef, useState} from 'react';
import type {Ref} from 'react';
import {mergeRefs} from 'react-aria';
import {useTimerCommands} from '../../lib/ha/timers';
import type {TimerAction, TimerEndpoint} from '../../lib/ha/timers';
import {useNow} from '../../lib/hooks/clock';
import {useProgress} from '../../lib/motion/value';
import {TRANSITION} from '../../lib/motion/tokens';
import type {Timer, TimerAccess, TimerEvent} from '../../screens/timer/model';
import {adjustAllowed, cancelAllowed, cardActions, cardContent, pageModel, recentChoices, runningLabel,
  timerPresentation} from '../../screens/timer/presentation';
import {adjustTimerDuration, timerDurationLabel} from '../../screens/timer/timer-model';
import {Button, RecentTimers, SectionLabel, TimerDraft, TimerFace} from '../../ui';
import {useScreenTitle} from '../titles';
import {LastKnown, Notice, wishNotice} from '../ui';
import {doneAt, useBridgeTimers, useEndpointTimers} from './timers-tile';

const PRESETS = [3, 5, 10, 15];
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

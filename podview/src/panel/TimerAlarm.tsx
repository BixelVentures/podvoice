// The full-screen timer alarm over the panel (lærred »Timer-Alarm«): when the PodVoice
// integration's timer bridge reports a finished timer (podvoice.timer_status `finished`), the page is covered by the
// alarm with »Tiden er gået« (the done state's one wording, as on the timer's face, Hjem and Ro), and Stop acknowledges it once (podvoice.timer_command_v2 acknowledge_finished). It
// needs no add-on. The bridge's next read is the proof: the row leaves and the alarm goes. »Luk visning« only hides
// this view; it never claims to stop the alarm on the device. Not modal: React Aria's
// FocusScope owns focus (into Stop, back where it was) and the page under it is never made inert; it lies over an open
// sheet too. Motion: in from .94 on the
// snappy spring with a quick fade, out as a quick fade (docs/MOTION.md P2); reduced: the fade only. A new alarm's
// dotted material pulses (opacity) for its first minute. Transform and opacity only.
// The wall rings its own bell in the kitchen (the old wall's timer-notice.js, the lead's ruling): when a timer this
// page saw running ends, timer-bell.wav plays at a modest gain every 4 s for at most 5 minutes, as the old wall did.
// »Stop alarm« (and +1 min or »Luk visning«) silences it at once. A finished timer found on opening the page (a
// reload, the 04 o'clock maintenance) never rings here, unless it ended while Home Assistant was down (the bridge
// restored it as a missed alarm). One screen rings: the first to claim the bell at the bridge (claim_alert). The
// wall (the Home Assistant Companion app) claims at once; any other screen (a browser) waits WALL_GRACE_MS, so the
// wall wins, and still rings when no wall does. The others show the alarm without sound.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useEffect, useRef, useState} from 'react';
import {FocusScope} from 'react-aria';
import {OFFLINE_TEXT} from '../lib/ha/outcome';
import {installBellUnlock, prepareBell, ringBell} from '../lib/audio/bell';
import type {Wish} from '../lib/ha/commands';
import {claimTimerBell, useTimerCommands} from '../lib/ha/timers';
import {useNow, useRefreshAt} from '../lib/hooks/clock';
import {TRANSITION} from '../lib/motion/tokens';
import {Button, Glyph} from '../ui';
import type {Timer} from '../screens/timer/model';
import {clockTime, timerName} from '../screens/timer/presentation';
import {timerDurationLabel} from '../screens/timer/timer-model';
import {useRest} from './Rest';
import {doneAt, useBridgeTimers} from './screens/timers-tile';
import {wishNotice} from './ui';

// The first pulse of a new alarm lasts a minute (timer-notice.js).
export const PULSE_MS = 60_000;
const BUSY_TEXT = 'Afventer timerens svar';
const BLOCKED_NATIVE = 'Alarmen kan ikke stoppes herfra lige nu. Luk visning stopper ikke alarmen.';
const BLOCKED = 'Timeren kan ikke afsluttes herfra lige nu.';
// The old wall's bell: again every 4 s, for at most 5 minutes from the first ring (timer-notice.js).
export const BELL_EVERY_MS = 4000;
export const BELL_MAX_MS = 5 * 60_000;
export const SOUND_FAILED = 'Lyden kunne ikke afspilles.';
// The time is the last known; whether the timer was changed elsewhere meanwhile cannot be known here.
export const RINGS_ALONE = `${OFFLINE_TEXT}. Skærmen ringer efter den sidst kendte tid.`;

// The timers this page saw running (only their end rings the bell), and when each one's bell first rang.
const seenRunning = new Set<string>();
const bellStarted = new Map<string, number>();
// Per finished timer: this page's one claim of its bell (claim_alert): true when this page holds it.
const claims = new Map<string, Promise<boolean>>();
const PAGE_SINK = `panel:${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)),
  byte => byte.toString(16).padStart(2, '0')).join('')}`;
// A screen that is not the wall waits this long before it claims a bell.
export const WALL_GRACE_MS = 3000;
const onWall = () => globalThis.navigator.userAgent.includes('Home Assistant/');

/** Tests only. */
export function resetTimerBell() {
  seenRunning.clear();
  bellStarted.clear();
  claims.clear();
}

// Whether this page rings the bell for one finished timer it may ring for: it asks the bridge once.
function useBellClaim(id: string | null, candidate: boolean, endpoint: string | null, epoch: string | null) {
  const [held, setHeld] = useState<string | null>(null);
  useEffect(() => {
    if (!id || !candidate || !endpoint || !epoch) return;
    let live = true;
    const ask = () => {
      let claim = claims.get(id);
      if (!claim) {
        claim = claimTimerBell(endpoint, epoch, id, PAGE_SINK);
        claims.set(id, claim);
      }
      void claim.then(mine => {
        if (live && mine) setHeld(id);
      });
    };
    const handle = setTimeout(ask, claims.has(id) || onWall() ? 0 : WALL_GRACE_MS);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [id, candidate, endpoint, epoch]);
  return candidate && held === id;
}

// The bell for one finished timer while `ring` holds: 'ringing', 'failed' (it could not play) or 'quiet'.
function useBell(id: string, ring: boolean): 'ringing' | 'failed' | 'quiet' {
  const [state, setState] = useState<'ringing' | 'failed' | 'quiet'>(ring ? 'ringing' : 'quiet');
  const playing = useRef<AudioBufferSourceNode | null>(null);
  useEffect(() => {
    if (!ring) return;
    const started = bellStarted.get(id) ?? Date.now();
    bellStarted.set(id, started);
    let stopped = false;
    let handle: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const remaining = BELL_MAX_MS - (Date.now() - started);
      if (remaining <= 0) {
        setState('quiet');
        return;
      }
      const source = await ringBell();
      if (stopped) {
        source?.stop();
        return;
      }
      if (!source) {
        setState('failed');
        return;
      }
      playing.current = source;
      setState('ringing');
      handle = setTimeout(() => void tick(), Math.min(BELL_EVERY_MS, remaining));
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(handle);
      try {
        playing.current?.stop();
      } catch {
        // Already ended.
      }
      playing.current = null;
    };
  }, [id, ring]);
  return ring ? state : 'quiet';
}

const waiting = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';

// The bridge still rings the device until it reports the alarm physically stopped or drained.
export function alarmRinging(timer: Timer): boolean {
  return typeof timer.ownerBootId === 'string' && !timer.physicalStopped && !timer.physicalDrained;
}

// Lærred »Timer-Alarm«: »Timer · 10 min · ringede 14.39« above the title. The duration comes from the start's own
// receipt (lib/ha/timers.ts bridgeTimers); »ringede« only once the device rang (physical_started), at the time this
// page first saw the timer finished.
export function alarmKicker(timer: Timer, rangAt: number | null = null): string {
  const duration = timer.duration;
  return [timerName(timer), Number.isInteger(duration) && (duration ?? 0) > 0 ? timerDurationLabel(duration ?? 0) : '',
    timer.alerted === true && rangAt !== null ? `ringede ${clockTime(rangAt)}` : '']
    .filter(Boolean)
    .join(' · ');
}

function AlarmView({
  timer,
  allowed,
  busy,
  notice,
  onStop,
  onClose,
  onAdd,
  rangAt,
  bell,
}: {
  timer: Timer;
  allowed: boolean;
  busy: boolean;
  notice: string;
  onStop: () => void;
  onClose: () => void;
  onAdd: () => void;
  rangAt: number;
  /** The wall rings its own bell for this timer (it saw it running). */
  bell: boolean;
}) {
  const reduced = useReducedMotion() ?? false;
  // A new alarm (this view is keyed per timer) pulses for its first minute, never with reduced motion.
  const [pulse, setPulse] = useState(!reduced);
  useEffect(() => {
    const handle = setTimeout(() => {
      setPulse(false);
    }, PULSE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, []);
  // A press on Stop alarm, +1 min or »Luk visning« silences the wall's bell at once.
  const [silenced, setSilenced] = useState(false);
  const sound = useBell(timer.id, bell && !silenced);
  const ringing = alarmRinging(timer) || sound === 'ringing';
  // »Stop alarm« while something rings (the old wall's word), »Færdig« once nothing does.
  const label = ringing ? 'Stop alarm' : 'Færdig';
  const message = notice || (timer.offline ? [RINGS_ALONE, sound === 'failed' ? SOUND_FAILED : ''].filter(Boolean).join(' ')
    : busy ? BUSY_TEXT : !allowed ? (alarmRinging(timer) ? BLOCKED_NATIVE : BLOCKED)
    : sound === 'failed' ? SOUND_FAILED : '');
  const silence = (then: () => void) => () => {
    setSilenced(true);
    then();
  };
  return (
    <motion.div
      role="alertdialog"
      tabIndex={-1}
      aria-labelledby="timer-alert-name"
      id="timer-alert"
      className="fixed inset-0 z-[1000] overflow-hidden bg-pv-ink text-center text-pv-on-dark outline-none touch-pan-y"
      aria-describedby="timer-alert-kicker timer-alert-status"
      data-timer-id={timer.id}
      data-darkest=""
      data-pulse={String(pulse && !reduced)}
      // In over 360 ms from 1.04 with a fade (Timer-Alarm), out as a quick fade.
      initial={reduced ? {opacity: 0} : {opacity: 0, scale: 1.04}}
      animate={reduced ? {opacity: 1} : {opacity: 1, scale: 1}}
      exit={{opacity: 0, transition: reduced ? TRANSITION.reduced : TRANSITION.fade}}
      transition={reduced ? TRANSITION.reduced : {duration: 0.36, ease: [0.2, 0.9, 0.3, 1]}}
    >
      <motion.span
        className="pointer-events-none absolute inset-0 bg-[url(/assets/timer/alarm-material.svg)]
          bg-[length:1180px_820px] bg-center bg-no-repeat"
        aria-hidden="true"
        initial={{opacity: 0.9}}
        animate={pulse && !reduced ? {opacity: [0.45, 1, 0.45]} : {opacity: 0.9}}
        transition={pulse && !reduced ? TRANSITION.ambient() : {duration: 0}}
      />
      <span
        className="pointer-events-none absolute inset-0"
        style={{background: 'radial-gradient(60% 70% at 50% 46%,'
          + 'color-mix(in srgb,var(--color-pv-ink) 92%,transparent) 30%,'
          + 'color-mix(in srgb,var(--color-pv-ink) 20%,transparent) 100%)'}}
        aria-hidden="true"
      />
      <div className="absolute inset-x-0 top-[150px] flex flex-col items-center gap-3 [overflow-wrap:anywhere]">
        <small id="timer-alert-kicker" className="text-[20px] leading-6 font-semibold text-pv-on-dark-3">
          {alarmKicker(timer, rangAt)}
        </small>
        <span
          id="timer-alert-name"
          className="text-[88px] leading-none font-[800] tracking-[-0.04em] text-pv-on-dark"
        >
          Tiden er gået
        </span>
        <strong className="mt-2 text-[64px] leading-none font-semibold tracking-[-0.04em]">0:00</strong>
      </div>
      <p
        id="timer-alert-status"
        className="absolute inset-x-0 top-[420px] mx-auto max-w-[640px] text-[18px] leading-[1.4] text-pv-on-dark-3"
        role="status"
        hidden={!message}
      >
        {message}
      </p>
      <div className="absolute inset-x-0 bottom-[120px] flex justify-center gap-4">
        <Button
          id="timer-alert-dismiss"
          variant="alarm"
          className="h-[88px] min-w-[280px] gap-3.5 px-10 text-[26px] leading-none font-[800]"
          busy={busy && allowed}
          isDisabled={!allowed}
          onPress={silence(onStop)}
        >
          {ringing ? <Glyph name="stop" size={28} /> : null}
          {label}
        </Button>
        {/* +1 min: the alarm is stopped and a one-minute timer with the same name starts, only once the stop was
            accepted (lib/ha/timers.ts restart); an unknown stop starts nothing. */}
        <Button
          id="timer-alert-add"
          variant="moerk"
          className="h-[88px] min-w-[200px] px-8 text-[24px] leading-none font-bold"
          aria-label="1 minut mere"
          isDisabled={!allowed}
          onPress={silence(onAdd)}
        >
          +1 min
        </Button>
      </div>
      <Button
        id="timer-alert-open"
        variant="quiet"
        className="absolute bottom-12 left-1/2 h-11 min-h-11 -translate-x-1/2 px-5 text-[16px] leading-none
          text-pv-on-dark-3"
        onPress={silence(onClose)}
      >
        Luk visning
      </Button>
    </motion.div>
  );
}

// Mounted once by the shell, over everything (the coordinator places it in Shell).
export function TimerAlarm() {
  const {endpoint, read, timers, accessFor, wishFor} = useBridgeTimers();
  const send = useTimerCommands();
  const now = useNow();
  // »Luk visning« per finished timer; a timer id is never reused, so the set only ever covers this page's alarms.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  // The first touch lets the wall's bell play later (WebKit); the timers seen running may ring when they end.
  useEffect(() => installBellUnlock(), []);
  useEffect(() => {
    for (const row of timers) if (row.status === 'running' || row.status === 'paused') seenRunning.add(row.id);
  }, [timers]);
  // The bell is at hand before the timer ends: Home Assistant may be out of reach by then.
  const running = timers.some(row => row.status === 'running');
  useEffect(() => {
    if (running) void prepareBell();
  }, [running]);
  const status = read.data?.status;
  const epoch = status?.ok ? status.epoch : null;
  const finished = timers.filter(timer => timer.status === 'done');
  // While its bell may ring, an alarm holds the wall lit. One nobody answered gives way to Ro after that (Ro's small
  // card says it), and is there again when someone wakes the wall.
  const resting = useRest(state => state.active);
  const silentAt = (item: Timer) => doneAt(item, now) + BELL_MAX_MS;
  const open = finished.filter(item => !dismissed.has(item.id));
  const timer = open.find(item => now < silentAt(item)) ?? (resting ? null : open[0]) ?? null;
  const ringing = !!timer && now < silentAt(timer);
  useRefreshAt(ringing ? silentAt(timer) : null);
  useEffect(() => {
    useRest.setState({ringing});
  }, [ringing]);
  const id = timer?.id ?? null;
  // The alarm's own timer: its wish and access (one wish per timer).
  const target = `id:${id ?? ''}`;
  const access = accessFor(target);
  const wish = wishFor(target);

  const allowed = access.canCancel === true && !!endpoint && !!epoch;
  // Without Home Assistant nobody else can ring for it: this page does, also when it woke up a little late.
  const alone = timer?.offline === true;
  const claimed = useBellClaim(id, !!timer && !alone && (seenRunning.has(timer.id) || timer.missed === true),
    endpoint?.endpoint ?? null, epoch);
  const ring = alone ? seenRunning.has(timer.id) && now - (timer.deadline ?? now) < BELL_MAX_MS : claimed;
  const stop = () => {
    if (!timer || !endpoint || !epoch) return;
    // Nothing can be sent, and it is only this page that rings.
    if (alone) {
      close();
      return;
    }
    send(endpoint.endpoint, epoch, {action: 'acknowledge_finished', timerId: timer.id});
  };
  const close = () => {
    if (id) setDismissed(previous => new Set([...previous, id]));
  };
  const add = () => {
    if (!timer || !endpoint || !epoch) return;
    send(endpoint.endpoint, epoch, {action: 'restart', timerId: timer.id, seconds: 60,
      name: timer.name === 'Timer' ? '' : timer.name ?? ''});
  };
  return (
    // React Aria makes everything outside an open sheet inert and closes the sheet on a tap there, except its top
    // layer. The alarm is that layer: it takes every tap itself, and the sheet under it stays as it was.
    <div data-react-aria-top-layer="true">
      <AnimatePresence>
        {timer ? (
          <FocusScope key={timer.id} autoFocus restoreFocus>
            <AlarmView
              timer={timer}
              allowed={allowed}
              busy={waiting(wish)}
              notice={wishNotice(wish)}
              onStop={stop}
              onClose={close}
              onAdd={add}
              rangAt={doneAt(timer, now)}
              bell={ring}
            />
          </FocusScope>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

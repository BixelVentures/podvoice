// The wall tells HA it is alive: every heartbeat_seconds (panel config) while the page is visible, the websocket
// command podvoice/panel_heartbeat carries the bundle digest the wall runs, its uptime, room and screen. HA's
// binary_sensor »PodView væg online« turns off when the beats stop, and flags a wall that still runs an old bundle.
// Alongside, the frame meter's touch summaries are folded into one »frames« report every few minutes.
import {recordFault} from '../lib/diagnostics/faults';
import type {CommandStore} from '../lib/ha/commands';
import type {HaTransport} from '../lib/ha/transport';
import {readFailure, transport as appTransport} from '../lib/ha/transport';
import type {Reporter} from './report';
import {getWebKioskSnapshot} from './web-kiosk';

export interface HeartbeatInfo {
  bundle: string;
  room: string | null;
  screen: string;
  rest?: boolean;
  webDimDeviceId?: string | null;
  webKiosk?: boolean;
  webIdleHome?: boolean;
  /** At night outside Ro, with the lamps of the wall's room off. */
  webDark?: boolean;
}

/** Whether the wall could open its microphone (a long press on Svar talking to PodVoice, 6 Dec 2026): »insecure«
 * (served over plain http: no getUserMedia), »no_api« (the web view offers none), else the permission's state
 * (»granted«, »prompt«, »denied«), or »unknown« where the browser cannot say. It never asks for the microphone. */
export type MicState = 'insecure' | 'no_api' | 'granted' | 'prompt' | 'denied' | 'unknown';

export async function micState(win: Window = globalThis.window): Promise<MicState> {
  if (!win.isSecureContext) return 'insecure';
  // Typed as always there, but a web view on plain http (or an old one) has neither.
  const nav = win.navigator as Partial<Pick<Navigator, 'mediaDevices' | 'permissions'>>;
  if (typeof nav.mediaDevices?.getUserMedia !== 'function') return 'no_api';
  try {
    const state: string = (await nav.permissions?.query({name: 'microphone'}))?.state ?? '';
    return state === 'granted' || state === 'denied' || state === 'prompt' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

// The Companion host can be the only document notified of an app switch. Count each observed
// input channel once per return. Silence (including a return without a tap) is never a failure.
function watchIpadReturns(win: Window) {
  const pages = [{target: win, doc: win.document}];
  try {
    const host = win.parent;
    if (host !== win && host.document !== win.document) pages.push({target: host, doc: host.document});
  } catch { /* A cross-origin host is out of scope. */ }
  const cleanup: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, listener: EventListener) => {
    target.addEventListener(type, listener, {capture: true, passive: true});
    cleanup.push(() => { target.removeEventListener(type, listener, true); });
  };
  let away = false;
  let seen: Set<string> | null = null;
  const hide = () => {
    away = true;
    seen = null;
  };
  const show = () => {
    if (!away || pages.some(page => page.doc.visibilityState !== 'visible')) return;
    away = false;
    seen = new Set();
    recordFault('ipad_return', 'ok');
  };
  const first = (action: string) => (event: Event) => {
    if (!seen || !event.isTrusted || seen.has(action)) return;
    seen.add(action);
    recordFault(action, 'ok');
  };
  for (const {target, doc} of pages) {
    listen(doc, 'visibilitychange', () => {
      if (doc.visibilityState === 'hidden') hide();
      else show();
    });
    listen(target, 'pagehide', hide);
    listen(target, 'pageshow', show);
    listen(target, 'pointerdown', first(target === win ? 'ipad_pointer' : 'ipad_host_pointer'));
  }
  listen(win, 'touchstart', first('ipad_touch'));
  listen(win, 'click', first('ipad_click'));
  return () => {
    for (const remove of cleanup) remove();
  };
}

// Only while visible. HA's ordinary next beat or a new state push can recover the link, with no action replay.
const HEARTBEAT_TIMEOUT_MS = 5000;
// The iPad itself says that its network is gone: only an answer already on its way can prove it wrong.
export const OFFLINE_TIMEOUT_MS = 2500;
// A tap this old that Home Assistant has not answered puts the link in doubt: ask it now, not at the next beat.
export const UNANSWERED_MS = 2500;

/** Calls `doubt` once for each command that is still unanswered after UNANSWERED_MS. The command is left alone. */
export function watchUnanswered(store: CommandStore, doubt: () => void): () => void {
  const watched = new Map<string, {seq: number; timer: ReturnType<typeof setTimeout>}>();
  const stop = store.store.subscribe(({wishes}) => {
    for (const [key, {seq, timer}] of watched) {
      if (wishes[key]?.seq === seq && wishes[key].phase === 'sending') continue;
      clearTimeout(timer);
      watched.delete(key);
    }
    for (const wish of Object.values(wishes)) {
      if (wish?.phase !== 'sending' || watched.has(wish.key)) continue;
      watched.set(wish.key, {seq: wish.seq, timer: setTimeout(doubt, UNANSWERED_MS)});
    }
  });
  return () => {
    stop();
    for (const {timer} of watched.values()) clearTimeout(timer);
  };
}

// Desktop-mode iPads identify as Macs. A platform hint never grants access to hardware.
export function isIpadCompanion(nav: Navigator) {
  return nav.userAgent.includes('Home Assistant/') &&
    (nav.platform === 'iPad' || nav.userAgent.includes('iPad') ||
      (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1));
}

export function installHeartbeat({
  info,
  subscribeRest,
  subscribeDoubt,
  seconds,
  onAnswer = () => undefined,
  source = appTransport,
  win = globalThis.window,
  startedAt = win.performance.now(),
}: {
  info: () => HeartbeatInfo;
  subscribeRest?: (beat: () => void) => () => void;
  // Calls back when a tap has gone unanswered (watchUnanswered).
  subscribeDoubt?: (doubt: () => void) => () => void;
  seconds: () => number;
  // HA's answer to a beat: {expected_bundle, stale} (custom_components/podvoice/panel_ws.py).
  onAnswer?: (answer: unknown) => void;
  source?: HaTransport;
  win?: Window;
  startedAt?: number;
}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ipadApp = isIpadCompanion(win.navigator);
  const stopReturns = ipadApp ? watchIpadReturns(win) : null;
  let clientId: string | null = null;
  function identity() {
    if (clientId) return clientId;
    try {
      const key = 'podview.screen-client.v1';
      const stored = win.localStorage.getItem(key);
      if (stored && /^[0-9a-f]{32}$/.test(stored)) return clientId = stored;
      const id = win.crypto.randomUUID().replaceAll('-', '');
      win.localStorage.setItem(key, id);
      return clientId = id;
    } catch { return null; }
  }
  let owns = false;
  // Home Assistant has been told that this iPad is on screen: it must hear when it no longer is.
  let told: {web_client?: string} | null = null;
  // `stays`: PodView closes while the app stays on screen (another Home Assistant view), so the light can come back now.
  function leave(stays = false) {
    if (!told) return;
    const message = {type: 'podvoice/panel_leave', ...told, ...(stays && {stays})};
    owns = false;
    told = null;
    try {
      if (source.connected()) {
        void source.current()?.callWS(message).catch(() => {
          recordFault('dim_restore_failed', 'unconfirmed');
        });
      }
    } catch { recordFault('dim_restore_failed', 'unconfirmed'); }
  }
  let mic: MicState | null = null;
  const readMic = () => {
    void micState(win).then(state => {
      mic = state;
    }, () => undefined);
  };
  readMic();
  let visibleSince = startedAt;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let sequence = 0;
  const invalidate = () => {
    sequence += 1;
    clearTimeout(deadline);
    givesUpAt = null;
  };
  // When the check on its way is given up, or null while none is.
  let givesUpAt: number | null = null;
  const beat = (handleAnswer = true, within = HEARTBEAT_TIMEOUT_MS) => {
    if (win.document.visibilityState !== 'visible' || (!handleAnswer && !source.connected())) return;
    const check = source.heartbeat();
    if (!check) return;
    const {bundle, room, screen, rest, webDimDeviceId, webKiosk, webIdleHome, webDark} = info();
    if (owns && !webKiosk) leave();
    const now = win.performance.now();
    const message: Record<string, unknown> = {
      type: 'podvoice/panel_heartbeat',
      bundle: bundle.slice(0, 64),
      uptime_s: Math.max(0, Math.floor((now - startedAt) / 1000)),
      screen: screen.slice(0, 32),
    };
    if (rest !== undefined) {
      message.rest = rest;
      message.visible_s = Math.max(0, Math.floor((now - visibleSince) / 1000));
    }
    if (room) message.room = room.slice(0, 128);
    if (mic) message.mic = mic;
    if (ipadApp) message.ipad_app = true;
    if (ipadApp && webKiosk && identity()) {
      message.web_client = clientId;
      const idleHome = webIdleHome === true && screen === 'home' && rest === false;
      owns = !!webDimDeviceId && (rest === true || idleHome || webDark === true);
      if (owns) {
        message.web_dim_device_id = webDimDeviceId;
        message.web_idle_home = idleHome;
        if (webDark) message.web_dark = true;
      }
    } else if (ipadApp && !webKiosk && rest && webDimDeviceId) {
      message.web_dim_device_id = webDimDeviceId;
    }
    if (ipadApp) told = message.web_client && clientId ? {web_client: clientId} : {};
    readMic();
    if (handleAnswer) invalidate();
    const id = sequence;
    const current = () => id === sequence && win.document.visibilityState === 'visible';
    let expired = false;
    if (handleAnswer) {
      givesUpAt = now + within;
      deadline = setTimeout(() => {
        givesUpAt = null;
        if (!current()) return;
        expired = true;
        check.settle(false);
      }, within);
    }
    const failed = (error: unknown) => {
      // An explicit HA refusal proves contact. A lost send or timeout still needs the deadline above.
      if (!handleAnswer || !current() || readFailure(error).outcome !== 'rejected') return;
      clearTimeout(deadline);
      givesUpAt = null;
      check.settle(true);
    };
    try {
      void Promise.resolve(check.hass.callWS(message)).then(answer => {
        if (!handleAnswer || !current()) return;
        clearTimeout(deadline);
        givesUpAt = null;
        if (check.settle(true) && !expired) onAnswer(answer);
      }, failed);
    } catch (error) {
      failed(error);
    }
  };
  // The link is in doubt: ask at once. A check on its way that gives up no later is the answer already.
  const doubt = (within: number) => {
    if (!source.connected()) return;
    if (givesUpAt === null || givesUpAt > win.performance.now() + within) beat(true, within);
  };
  const offline = () => { doubt(OFFLINE_TIMEOUT_MS); };
  const online = () => { beat(); };
  win.addEventListener('offline', offline);
  win.addEventListener('online', online);
  const undoubt = subscribeDoubt?.(() => { doubt(HEARTBEAT_TIMEOUT_MS); });
  const schedule = () => {
    clearTimeout(timer);
    const every = Math.min(3600, Math.max(10, seconds() || 60)) * 1000;
    timer = setTimeout(() => {
      beat();
      schedule();
    }, every);
  };
  const shown = () => {
    if (win.document.visibilityState !== 'visible') {
      invalidate();
      leave();
    }
    else {
      visibleSince = win.performance.now();
      beat();
      schedule();
    }
  };
  win.document.addEventListener('visibilitychange', shown);
  const hidden = () => { if (win.parent.document.hidden) leave(); };
  const gone = () => { leave(); };
  if (ipadApp) {
    win.addEventListener('pagehide', gone);
    win.parent.document.addEventListener('visibilitychange', hidden);
    win.parent.addEventListener('pagehide', gone);
  }
  // Report entering and leaving Ro at once. These extra beats must not trigger a reload during the transition.
  const unsubscribe = subscribeRest?.(() => { beat(false); });
  // The first beat once HA's `hass` has arrived.
  const first = setTimeout(beat, 1500);
  schedule();
  return () => {
    invalidate();
    clearTimeout(timer);
    clearTimeout(first);
    unsubscribe?.();
    undoubt?.();
    win.removeEventListener('offline', offline);
    win.removeEventListener('online', online);
    stopReturns?.();
    if (ipadApp) {
      leave(win.document.visibilityState === 'visible' && !win.parent.document.hidden);
      win.removeEventListener('pagehide', gone);
      win.parent.document.removeEventListener('visibilitychange', hidden);
      win.parent.removeEventListener('pagehide', gone);
    }
    win.document.removeEventListener('visibilitychange', shown);
  };
}

export interface FrameSession {
  kind?: string;
  frames?: number;
  over34?: number;
  maxFrameMs?: number | null;
  p95FrameMs?: number | null;
}

// One line for HA's log from the frame meter's sessions since the last summary.
export function frameSummary(sessions: FrameSession[]): string | null {
  if (!sessions.length) return null;
  const frames = sessions.reduce((sum, item) => sum + (item.frames ?? 0), 0);
  const dropped = sessions.reduce((sum, item) => sum + (item.over34 ?? 0), 0);
  const worst = Math.max(0, ...sessions.map(item => item.maxFrameMs ?? 0));
  const p95 = Math.max(0, ...sessions.map(item => item.p95FrameMs ?? 0));
  const kinds = [...new Set(sessions.map(item => item.kind ?? 'tap'))].join(',');
  return `${String(sessions.length)} touches (${kinds}): ${String(frames)} frames, ${String(dropped)} over 34 ms, ` +
    `worst ${String(worst)} ms, worst p95 ${String(p95)} ms`;
}

export function installFrameReports(
  reporter: Reporter,
  take: () => FrameSession[],
  everyMs = 5 * 60_000,
): () => void {
  const handle = setInterval(() => {
    const line = frameSummary(take());
    if (line) reporter.report({kind: 'frames', message: line});
  }, everyMs);
  return () => {
    clearInterval(handle);
  };
}

// An old bundle on the wall (HA serves a newer one after an update): the page reloads itself once, but only while
// nobody uses it (Ro, or Hjem untouched), and never twice for the same expected bundle, so a reload that still gets
// the old bundle (a cache) cannot loop. Returns whether it reloaded.
export const STALE_RELOAD_KEY = 'podview.stale-reload';

export function reloadForStaleBundle({
  answer,
  running,
  idle,
  storage,
  reload,
}: {
  answer: unknown;
  running: string;
  idle: () => boolean;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  reload: () => void;
}): boolean {
  const {expected_bundle: expected, stale} = (answer ?? {}) as {expected_bundle?: unknown; stale?: unknown};
  if (stale !== true || typeof expected !== 'string' || !expected || expected === running) return false;
  if (!idle()) return false; // The next beat asks again.
  try {
    if (!storage || storage.getItem(STALE_RELOAD_KEY) === expected) return false;
    storage.setItem(STALE_RELOAD_KEY, expected);
  } catch {
    return false; // Without storage there is no loop guard: stay on the old bundle.
  }
  reload();
  return true;
}

// No one touched the wall for `seconds()` (panel config idle_home_seconds; 0 = off): back to Hjem in the URL's room.
// A touch, a key, the wheel or a scroll starts the wait again (the old wall page's screen-lifecycle.js). When it runs
// out while a finger is down or the page is `busy()` (a dialog or sheet is open, a command is on its way), it waits
// once more instead: a »Lås op?« never vanishes mid-choice. Ro still comes on its own longer clock (Rest.tsx), so a
// forgotten sheet never keeps the wall lit.
export const IDLE_ACTIVITY = ['pointerdown', 'touchstart', 'keydown', 'wheel', 'scroll'] as const;

export function installIdleHome({
  seconds,
  onIdle,
  busy = () => false,
  win = globalThis.window,
}: {
  seconds: () => number;
  onIdle: () => void;
  busy?: () => boolean;
  win?: Window;
}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const down = new Set<number>();
  const arm = () => {
    clearTimeout(timer);
    const wait = seconds();
    if (!(wait > 0)) return;
    timer = setTimeout(() => {
      // A finger still down waits one more window (a lift the page never heard ends with it).
      const held = down.size > 0;
      down.clear();
      if (held || busy()) arm();
      else onIdle();
    }, wait * 1000);
  };
  const press = (event: Event) => {
    const id = (event as {pointerId?: unknown}).pointerId;
    if (typeof id === 'number') down.add(id);
    arm();
  };
  const lift = (event: Event) => {
    const id = (event as {pointerId?: unknown}).pointerId;
    if (typeof id === 'number') down.delete(id);
  };
  const options = {capture: true, passive: true};
  for (const type of IDLE_ACTIVITY) win.addEventListener(type, type === 'pointerdown' ? press : arm, options);
  win.addEventListener('pointerup', lift, options);
  win.addEventListener('pointercancel', lift, options);
  arm();
  return () => {
    clearTimeout(timer);
    for (const type of IDLE_ACTIVITY) win.removeEventListener(type, type === 'pointerdown' ? press : arm, options);
    win.removeEventListener('pointerup', lift, options);
    win.removeEventListener('pointercancel', lift, options);
  };
}

/** A dialog or a sheet is open on the page (the kit's Modal: React Aria's dialog or alertdialog). */
export function modalOpen(doc: Document = globalThis.document): boolean {
  return doc.querySelector('[role=dialog], [role=alertdialog]') !== null;
}

// The wall's own upkeep (the old wall page's screen-lifecycle.js): once a day after 04:00 Copenhagen time the page
// reloads itself (a page that hangs for weeks gathers memory and timers), and a screen that has been blank for 5 s
// (the stage lost its layout) or whose React root went silent again right after the watchdog rebuilt it reloads too.
// Never while someone uses the wall: the daily reload waits for `safe()` (Ro or its night face, nobody touched it for
// 90 s, the link is there, nothing is on its way, no dialog open); a blank or silent screen waits until no finger has
// touched it for 5 s. The daily reload runs once per day, and a recovery reload at most once per 10 minutes (both
// kept in the panel's lasting storage, so a reload that does not help can never loop). `allowed()` is the panel's own
// reload gate (reload.ts: never in the first two minutes, at most one reload of any kind every 10 minutes); a reload
// it refuses is not marked, so it is tried again at the next check.
export const DAILY_RELOAD_KEY = 'podview.daily-reload';
export const RECOVERY_RELOAD_KEY = 'podview.recovery-reload';
export const MAINTENANCE_HOUR = 4;
export const BLANK_MS = 5000;
export const RECOVERY_EVERY_MS = 10 * 60_000;
export const UPKEEP_CHECK_MS = 5000;
export const UNTOUCHED_MS = 5000;

const copenhagen = new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/Copenhagen', year: 'numeric',
  month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'});

/** The Copenhagen day (»2026-11-29«) and hour of `at` (ms). */
export function copenhagenClock(at: number): {day: string; hour: number} {
  const parts = copenhagen.formatToParts(new Date(at));
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? '';
  return {day: `${part('year')}-${part('month')}-${part('day')}`, hour: Number(part('hour')) % 24};
}

export interface Upkeep {
  /** The React root went silent and was rebuilt (watchdog.ts): silent again soon after, the page reloads. */
  rebuilt: () => void;
  frameWait: (ms: number) => void;
  suspend: () => void;
  resume: () => void;
  check: () => void;
  dispose: () => void;
}

export function installUpkeep({
  safe,
  touchedAt,
  blank,
  reload,
  storage,
  allowed = () => true,
  now = () => Date.now(),
  visible = () => globalThis.document.visibilityState === 'visible',
  checkMs = UPKEEP_CHECK_MS,
  canRecover = () => true,
  linked = () => true,
  reachable,
}: {
  /** The wall is idle enough for the daily reload (Ro, untouched 90 s, linked, nothing on its way, no dialog). */
  safe: () => boolean;
  /** When a finger or key last touched the wall (Date.now()). */
  touchedAt: () => number;
  /** The stage has no layout (nothing drawn). */
  blank: () => boolean;
  /** Reloads the page; `why` is the upkeep's reason (»daily«, »blank«, »silent«) for the flight recorder. */
  reload: (why: string) => void;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** The panel's reload gate allows a reload now. */
  allowed?: () => boolean;
  now?: () => number;
  visible?: () => boolean;
  checkMs?: number;
  canRecover?: () => boolean;
  linked?: () => boolean;
  reachable?: () => Promise<boolean>;
}): Upkeep {
  const started = copenhagenClock(now());
  let blankSince: number | null = null;
  let rebuiltAt: number | null = null;
  const read = (key: string) => {
    try {
      return storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  // Writes the guard first: without storage there is no loop guard, and the page stays as it is.
  const mark = (key: string, value: string) => {
    try {
      if (!storage) return false;
      storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };
  let disposed = false;
  let slowAt: number | null = null;
  let lastFrameCheck = 0;
  let session = 0;
  let wakeAt: number | null = null;
  let probeAt = 0;
  let probing = false;
  const suspend = () => {
    session++;
    wakeAt = null;
    blankSince = slowAt = null;
    probing = false;
  };
  const recover = (at: number, why: string) => {
    if (disposed || !visible() || !canRecover()) return;
    if (at - touchedAt() < UNTOUCHED_MS) return;
    const last = Number(read(RECOVERY_RELOAD_KEY));
    if (Number.isFinite(last) && at - last < RECOVERY_EVERY_MS) return;
    if (allowed() && mark(RECOVERY_RELOAD_KEY, String(at))) reload(why);
  };
  // A closed HA connection at wake needs a fresh host handoff. Never bless the old snapshot or
  // resend a command. A positive HTTP check distinguishes a stranded host from a network outage.
  const checkHost = (at: number) => {
    if (wakeAt === null || !reachable || probing || at < probeAt) return;
    if (linked() || at - wakeAt > 180_000) {
      wakeAt = null;
      return;
    }
    if (!canRecover() || !allowed() || at - touchedAt() < UNTOUCHED_MS) return;
    const wake = session;
    probing = true;
    probeAt = at + 30_000;
    void reachable().then(ok => {
      if (wake !== session || disposed) return;
      if (ok && !linked()) recover(now(), 'host');
    }).catch(() => undefined).finally(() => {
      if (wake === session) probing = false;
    });
  };
  const check = () => {
    if (!visible()) {
      suspend();
      return;
    }
    const at = now();
    checkHost(at);
    if (blank()) {
      blankSince ??= at;
      if (at - blankSince >= BLANK_MS) {
        recover(at, 'blank');
        return;
      }
    } else blankSince = null;
    const {day, hour} = copenhagenClock(at);
    // Due when 04:00 has passed since the page started (a page loaded at 10.00 waits for tomorrow).
    const due = hour >= MAINTENANCE_HOUR && (day !== started.day || started.hour < MAINTENANCE_HOUR);
    if (!due || read(DAILY_RELOAD_KEY) === day || !safe() || !allowed()) return;
    // A fresh Companion document can require a tap to regain the lock, leaving an idle iPad asleep.
    // Defer only routine maintenance. Recovery and version changes still reload the page.
    if (isIpadCompanion(globalThis.navigator)) {
      const {available, enabled, wake} = getWebKioskSnapshot();
      if (available && enabled && (wake === 'held' || wake === 'pending' || wake === 'activation')) return;
    }
    if (mark(DAILY_RELOAD_KEY, day)) reload('daily');
  };
  const handle = setInterval(check, checkMs);
  return {
    suspend,
    resume() {
      suspend();
      wakeAt = now();
      probeAt = wakeAt + 15_000;
    },
    frameWait(ms) {
      // A delayed timer on its own only means the app slept. Require consecutive visible
      // samples from the flight recorder while the same frame still has not been painted.
      const at = now();
      if (ms < BLANK_MS || !visible() || at - lastFrameCheck > 2500) slowAt = null;
      lastFrameCheck = at;
      if (ms < BLANK_MS || !visible() || disposed) return;
      slowAt ??= at;
      if (at - slowAt >= BLANK_MS && linked()) recover(at, 'frames');
    },
    rebuilt() {
      const at = now();
      if (rebuiltAt !== null && at - rebuiltAt < RECOVERY_EVERY_MS) recover(at, 'silent');
      rebuiltAt = at;
    },
    check,
    dispose() {
      disposed = true;
      suspend();
      clearInterval(handle);
    },
  };
}

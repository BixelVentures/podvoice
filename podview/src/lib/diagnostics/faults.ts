// Count outcomes at their owner, before the page's text log coalesces repeated messages. An immutable, random
// batch id lets HA acknowledge a second delivery without counting it twice. Only counters can ever be retried.
import {z} from 'zod';
import {traceSchema} from './cause';
import type {FaultTrace} from './cause';
import type {HaTransport} from '../ha/transport';
import type {VehicleAction} from '../ha/vehicle';

// Never derive a metric from a wish key, device, argument or error message. Keep the old
// 'vehicle' category readable for queued batches and for unrecognised wish shapes.
const vehicleWrites = {
  climateOn: 'vehicle_climate_on', climateOff: 'vehicle_climate_off', temperature: 'vehicle_temperature',
  defrostOn: 'vehicle_defrost_on', defrostOff: 'vehicle_defrost_off',
  driverSeatHeat: 'vehicle_driver_seat', passengerSeatHeat: 'vehicle_passenger_seat',
  lock: 'vehicle_lock', unlock: 'vehicle_unlock', rearTrunkToggle: 'vehicle_trunk',
} as const satisfies Record<VehicleAction, string>;

export function vehicleActivity(value: unknown) {
  if (!value || typeof value !== 'object' || !('action' in value)) return 'vehicle';
  const {action} = value;
  if (typeof action !== 'string' || !Object.hasOwn(vehicleWrites, action)) return 'vehicle';
  if ('preparing' in value && value.preparing === true) return 'vehicle_prepare';
  return vehicleWrites[action as VehicleAction];
}

// Only observation owners signal recovery. Silence alone is never evidence for resume_no_input.
const deviceEvents = {
  wake_activation_needed: 'blocked', wake_denied: 'policy', wake_lost: 'unavailable', wake_unavailable: 'unavailable',
  resume_no_input: 'blocked',
  dim_unconfirmed: 'unconfirmed', dim_restore_failed: 'unconfirmed', dim_unavailable: 'unavailable',
  volume_unconfirmed: 'unconfirmed', volume_restore_failed: 'unconfirmed', volume_unavailable: 'unavailable',
} as const;
export type DeviceFault = keyof typeof deviceEvents;
let deviceEdge: ((event: DeviceFault, active: boolean) => void) | undefined;

export function recordDeviceFault(event: DeviceFault, active = true): void {
  if (typeof event !== 'string' || !Object.hasOwn(deviceEvents, event) || typeof active !== 'boolean') return;
  try {
    deviceEdge?.(event, active);
  } catch { /* Device control must not depend on diagnostics. */ }
}

function validDeviceCode(action: string, code: string) {
  return !Object.hasOwn(deviceEvents, action) || code === 'recovered' || code === deviceEvents[action as DeviceFault];
}

const screens = new Set([
  'home', 'music', 'find', 'radio', 'lights', 'weather', 'timers', 'robot', 'vehicle', 'answers', 'tasks',
  'recipes', 'recipe', 'house', 'rest', 'queue', 'other',
]);
const actions = new Set([
  ...Object.keys(deviceEvents),
  'card_received', 'card_rendered', 'card_display',
  'read', 'wall', 'radio_read', 'speaker_rooms',
  'vehicle_status', 'vehicle_history', 'vehicle_prepare', ...Object.values(vehicleWrites),
  'start', 'move', 'play', 'skip', 'skip_next', 'skip_previous', 'volume', 'mute', 'seek',
  'queue_jump', 'queue_add', 'light', 'timer', 'robot',
  'vehicle', 'task_read', 'task_write', 'command', 'radio', 'search', 'picks', 'library', 'queue_read', 'weather',
  'photos', 'recipes', 'recipe_add', 'recipe_duplicate', 'answers', 'talk', 'link', 'tap', 'page', 'navigation', 'ro_open', 'ro_close', 'scroll',
  'press', 'render', 'speaker', 'resume_frame',
  'ipad_return', 'ipad_touch', 'ipad_pointer', 'ipad_click', 'ipad_host_pointer',
]);
const codes = new Set([
  'unknown_service', 'unknown_low_soc', 'unknown_no_response', 'unknown_wake_failed', 'unknown_vehicle_offline',
  'unknown_rate_limited', 'unknown_policy',
  'ok', 'unknown', 'unconfirmed', 'rejected', 'not_sent', 'timeout', 'unreadable', 'offline', 'unavailable',
  'conflict', 'login', 'rate_limited', 'policy', 'error', 'unhandledrejection', 'boundary', 'remount', 'load',
  'slow', 'stall', 'recovered', 'blocked',
]);

const prefix = 'podview.faults.v1.';
const maxPending = 16;
const interval = 10_000;
const seconds = () => Math.floor(Date.now() / 1000);
const fresh = (at: number) => at <= seconds() && at > seconds() - 86_400;
const digest = /^[a-f0-9]{12}$/;
const known = (set: Set<string>) => z.string().refine(value => set.has(value));
const row = z.strictObject({
  screen: known(screens), action: known(actions), code: known(codes),
  count: z.int().min(1).max(10_000), max_ms: z.int().min(0).max(3_600_000),
});
const schema = z.strictObject({
  batch: z.string().regex(/^[a-f0-9]{32}$/),
  bundle: z.string().regex(digest),
  at: z.int().refine(fresh),
  rows: z.array(row.extend(traceSchema.partial().shape).refine(r => validDeviceCode(r.action, r.code)).refine(r =>
    (r.stage === undefined && r.cause === undefined) ||
    (!!r.stage && !!r.cause && r.code !== 'ok' && r.code !== 'recovered'),
  )).min(1).max(32),
});
type Batch = z.infer<typeof schema>;

interface Options {
  source: Pick<HaTransport, 'current' | 'connected'>;
  win: Window;
  context: () => {screen: string; bundle: string};
}

type Collector = (action: string, code: string, elapsedMs: number, screen?: string, trace?: FaultTrace) => void;
let collector: {record: Collector; context: Options['context']} | undefined;

// A delayed check belongs to the screen that received the touch, even if navigation has finished by then.
export function faultScreen(): string {
  try {
    return collector?.context().screen ?? 'other';
  } catch {
    return 'other';
  }
}

export function recordFault(
  action: string, code: string, elapsedMs = 0, screen?: string, trace?: FaultTrace,
): void {
  try {
    const collect = collector?.record;
    if (!collect || !actions.has(action) || !codes.has(code) || !validDeviceCode(action, code)) return;
    if (trace === undefined) {
      collect(action, code, elapsedMs, screen);
      return;
    }
    const parsed = traceSchema.safeParse(trace);
    if (parsed.success && code !== 'ok' && code !== 'recovered') collect(action, code, elapsedMs, screen, parsed.data);
  } catch { /* Reporting must never affect the action. */ }
}

export function isTestPanel(win: Window): boolean {
  try {
    return win.localStorage.getItem('podview.test') === '1';
  } catch {
    return false; // Private browsing can still send from memory.
  }
}

export function installFaults({source, win, context}: Options) {
  const noop = () => undefined;
  if (isTestPanel(win)) return {flush: noop, dispose: noop};

  // A key per sealed batch, so a second tab can't overwrite the first tab's pending observations.
  const pending: Batch[] = [];
  const remove = (key: string) => {
    try { win.localStorage.removeItem(key); } catch { /* A later delivery has the same id. */ }
  };
  const prune = () => {
    while (pending[0] && (pending.length > maxPending || !fresh(pending[0].at))) {
      const old = pending.shift();
      if (old) remove(prefix + old.batch);
    }
  };
  try {
    const storage = win.localStorage;
    const keys = Array.from({length: storage.length}, (_, i) => storage.key(i));
    for (const key of keys) {
      if (!key?.startsWith(prefix)) continue;
      try {
        const raw = storage.getItem(key);
        const result = schema.safeParse(raw && raw.length < 8192 ? JSON.parse(raw) as unknown : null);
        if (result.success && key === prefix + result.data.batch) pending.push(result.data);
        else remove(key);
      } catch { remove(key); }
    }
    pending.sort((a, b) => a.at - b.at);
    prune();
  } catch { /* Storage may be disabled. */ }

  let open: Batch | null = null;
  const seal = () => {
    if (!open) return;
    const batch = open;
    open = null;
    if (!fresh(batch.at)) return;
    pending.push(batch);
    prune();
    try { win.localStorage.setItem(prefix + batch.batch, JSON.stringify(batch)); } catch { /* Memory only. */ }
  };

  let disposed = false;
  let sending = false;
  let retry = interval;
  let next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let dueAt = Infinity;
  const schedule = (wait: number) => {
    // A backing-off socket must not defer writing a new batch to local storage.
    if (disposed || Date.now() + wait >= dueAt) return;
    clearTimeout(timer);
    dueAt = Date.now() + wait;
    timer = setTimeout(flush, wait);
  };

  function flush() {
    if (disposed) return;
    clearTimeout(timer);
    dueAt = Infinity;
    seal();
    prune();
    const head = pending[0];
    if (sending || !head || !source.connected()) return;
    const hass = source.current();
    if (!hass) return;
    if (next > Date.now()) {
      schedule(next - Date.now());
      return;
    }
    sending = true;
    let settled = false;
    const finish = (answer: unknown) => {
      if (settled || disposed) return;
      settled = true;
      clearTimeout(deadline);
      sending = false;
      const stored = (answer as {stored?: unknown} | null)?.stored === true;
      if (stored) {
        if (head === pending[0]) pending.shift();
        remove(prefix + head.batch);
      }
      next = Date.now() + (stored ? interval : retry);
      retry = stored ? interval : Math.min(300_000, retry * 2);
      if (pending.length || open) schedule(next - Date.now());
    };
    deadline = setTimeout(() => { finish(null); }, interval);
    try {
      void hass.callWS({type: 'podvoice/panel_faults', ...head}).then(finish, () => { finish(null); });
    } catch { finish(null); }
  }

  const record: Collector = (action, code, elapsedMs, override, trace) => {
    const {screen: active, bundle} = context();
    if (!digest.test(bundle)) return;
    const requested = override ?? active;
    const screen = screens.has(requested) ? requested : 'other';
    const ms = Number.isFinite(elapsedMs) ? Math.max(0, Math.min(3_600_000, Math.round(elapsedMs))) : 0;
    if (open && (open.bundle !== bundle || seconds() - open.at >= 60)) seal();
    const row = open?.rows.find(r => r.screen === screen && r.action === action && r.code === code &&
      r.stage === trace?.stage && r.cause === trace?.cause);
    if (row && row.count < 10_000) {
      row.count++;
      row.max_ms = Math.max(row.max_ms, ms);
      return;
    }
    if (row || open?.rows.length === 32) seal();
    open ??= {
      bundle, at: seconds(), rows: [],
      batch: Array.from(win.crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join(''),
    };
    open.rows.push({screen, action, code, count: 1, max_ms: ms, ...trace});
    schedule(interval);
  };
  const openDeviceFaults = new Map<DeviceFault, string>();
  deviceEdge = (event, active) => {
    const origin = openDeviceFaults.get(event);
    if (active === (origin !== undefined)) return;
    if (active) {
      const {bundle, screen} = context();
      if (!digest.test(bundle)) return;
      record(event, deviceEvents[event], 0, screen);
      openDeviceFaults.set(event, screens.has(screen) ? screen : 'other');
    } else {
      record(event, 'recovered', 0, origin);
      openDeviceFaults.delete(event);
    }
  };
  collector = {record, context};
  const visibility = () => {
    if (win.document.hidden) seal();
    else flush();
  };
  win.document.addEventListener('visibilitychange', visibility);
  win.addEventListener('pagehide', seal);
  if (pending.length) schedule(interval);
  return {
    flush,
    dispose() {
      disposed = true;
      if (collector?.record === record) {
        collector = undefined;
        deviceEdge = undefined;
      }
      clearTimeout(timer);
      clearTimeout(deadline);
      win.document.removeEventListener('visibilitychange', visibility);
      win.removeEventListener('pagehide', seal);
      seal();
    },
  };
}

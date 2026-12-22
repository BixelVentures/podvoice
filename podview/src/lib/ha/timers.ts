// Timers from the PodVoice integration's HA timer bridge (custom_components/podvoice/timer_bridge.py), pushed:
// the panel subscribes with the websocket command podvoice/timer_subscribe and HA sends the endpoint's whole
// snapshot after every change (a native timer event or a command). podvoice/timer_read reads it once (on open, after
// a resync and after each command's answer). Nothing polls: a service call is a recorded event on HA's slow eMMC, a
// websocket command is not. podvoice.timer_command_v2 acts on the timers. The bridge owns the countdown; the page only
// counts down from the last snapshot between pushes.
import {queryFailure} from '../diagnostics/cause';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';
import {z} from 'zod';
import type {Timer} from '../../screens/timer/model';
import type {CommandStore} from './commands';
import {commands as appCommands} from './commands';
import {haKeys, readWs, serviceResponse, subscribeHa, transport as appTransport} from './transport';
import type {HaTransport} from './transport';

export const endpointSchema = z.object({
  endpoint: z.string().min(1).max(80),
  name: z.string().max(120),
  // talk: the wall iPad's own endpoint (THE timer); voice_pe: a Voice PE (custom_components/podvoice/panel.py).
  kind: z.string().max(16).optional(),
  device_id: z.string().max(128),
});
export type TimerEndpoint = z.infer<typeof endpointSchema>;

export function panelEndpoints(config: Record<string, unknown> | null): TimerEndpoint[] {
  const parsed = z.array(endpointSchema).max(32).safeParse(config?.endpoints);
  return parsed.success ? parsed.data : [];
}

const REVISION = /^(0|[1-9][0-9]{0,23})$/;
const timerRow = z.looseObject({
  id: z.string().min(1).max(200),
  name: z.string().max(120).default(''),
  seconds_left: z.number().int().min(0).max(86400),
  state: z.enum(['active', 'paused', 'finished']),
  duration_seconds: z.number().int().min(1).max(86400).optional(),
  revision: z.string().regex(REVISION).optional(),
});
const finishedRow = z.looseObject({
  id: z.string().min(1).max(200),
  name: z.string().max(120).default(''),
  alert_state: z.string().max(40).optional(),
  physical_started: z.boolean().optional(),
  physical_stopped: z.boolean().optional(),
  physical_drained: z.boolean().optional(),
  // It ended while HA was down: the bridge restored it as an alarm when HA came back.
  missed: z.boolean().optional(),
});
export const timerStatusSchema = z.union([
  z.looseObject({
    ok: z.literal(true),
    epoch: z.string().min(1).max(64),
    endpoint: z.string(),
    timers: z.array(timerRow).max(64),
    finished: z.array(finishedRow).max(64),
    recent: z
      .array(z.looseObject({id: z.string(), name: z.string(), seconds: z.number().int().min(1).max(86400),
        // When the bridge accepted the start (s since the epoch): »Senest brugt« lasts six hours from it.
        accepted_at: z.number().nonnegative().optional()}))
      .max(12)
      .default([]),
  }),
  z.looseObject({ok: z.literal(false), error: z.string().max(80)}),
]);
export type TimerStatus = z.infer<typeof timerStatusSchema>;

export interface TimerRead {
  status: TimerStatus;
  // Date.now() when the read arrived: the local countdown runs from here, on the page's clock (lib/hooks/clock.ts).
  readAt: number;
}

export const timerKey = (endpoint: string) => [...haKeys.read, 'timers', endpoint] as const;

const readOf = (status: TimerStatus, at = Date.now()): TimerRead => ({status, readAt: at});

export async function readTimers(endpoint: string, source: HaTransport = appTransport): Promise<TimerRead> {
  const result = await readWs({type: 'podvoice/timer_read', endpoint}, timerStatusSchema, source);
  if (!result.ok) throw queryFailure(result);
  return readOf(result.value);
}

// One subscription per endpoint and link generation, however many parts of the page read it (Hjem's tile, Timer).
const live = new Map<string, {count: number; stop: () => void}>();

export function subscribeTimers(
  client: QueryClient,
  endpoint: string,
  generation: number,
  source: HaTransport = appTransport,
): () => void {
  const id = `${endpoint}\u0000${String(generation)}`;
  const held = live.get(id);
  if (held) held.count += 1;
  else {
    const stop = subscribeHa({type: 'podvoice/timer_subscribe', endpoint}, message => {
      const parsed = timerStatusSchema.safeParse(message);
      if (!parsed.success) return;
      // A push is newer than any read still on its way: that read is dropped, so it can never put an older snapshot
      // back over this one (a finished timer's alarm vanishing under a late read of the running timer).
      void client.cancelQueries({queryKey: timerKey(endpoint)}, {silent: true});
      client.setQueryData<TimerRead>(timerKey(endpoint), readOf(parsed.data));
    }, () => undefined, source);
    live.set(id, {count: 1, stop});
  }
  return () => {
    const entry = live.get(id);
    if (!entry) return;
    entry.count -= 1;
    if (entry.count > 0) return;
    live.delete(id);
    entry.stop();
  };
}

export function useTimerStatus(endpoint: string | null, generation: number) {
  const client = useQueryClient();
  useEffect(() => {
    if (!endpoint) return;
    return subscribeTimers(client, endpoint, generation);
  }, [client, endpoint, generation]);
  const query = useQuery({
    queryKey: timerKey(endpoint ?? ''),
    enabled: !!endpoint,
    // Pushed: the cache is current while subscribed. A resync reads once more (generation below).
    staleTime: Infinity,
    gcTime: 60_000,
    queryFn: () => readTimers(endpoint ?? ''),
  });
  const {refetch} = query;
  useEffect(() => {
    if (endpoint && generation > 0) void refetch();
  }, [endpoint, generation, refetch]);
  return query;
}

// The bridge's timers as PodView's timer records (screens/timer/model.ts): the screen's cards draw these unchanged.
// `now` (ms epoch) is always passed: a clock read hidden in a default would be memoized away by the React Compiler.
// `endedAlone`: whether a running timer that reached 0:00 ended with Home Assistant out of reach, so that nobody but
// this page can say that its time is up (`offline`).
export function bridgeTimers(read: TimerRead | undefined, now: number,
  endedAlone: (id: string) => boolean = () => false): Timer[] {
  const status = read?.status;
  if (!read || !status?.ok) return [];
  const elapsed = Math.max(0, Math.floor((now - read.readAt) / 1000));
  const alone = (row: (typeof status.timers)[number]) =>
    row.state === 'active' && elapsed >= row.seconds_left && endedAlone(row.id);
  const running = status.timers.map(row => alone(row) ? {
    id: row.id,
    name: row.name || 'Timer',
    status: 'done',
    remaining: 0,
    duration: row.duration_seconds ?? null,
    deadline: read.readAt + row.seconds_left * 1000,
    offline: true,
  } : {
    id: row.id,
    name: row.name || 'Timer',
    status: row.state === 'active' ? 'running' : row.state === 'paused' ? 'paused' : 'done',
    remaining: row.state === 'active' ? Math.max(0, row.seconds_left - elapsed) : row.seconds_left,
    duration: row.duration_seconds ?? null,
    sourceRevision: row.revision,
    // »Færdig kl. 14.39«: from the read, so it holds still between ticks.
    deadline: row.state === 'active' ? read.readAt + row.seconds_left * 1000 : null,
    ownerBootId: status.epoch,
  });
  // A finished row carries no duration; the start's own receipt in the history does (the same timer id).
  const finished = status.finished.map(row => ({
    id: row.id,
    name: row.name || 'Timer',
    status: 'done',
    remaining: 0,
    duration: status.recent.find(item => item.id === row.id)?.seconds ?? null,
    alerted: row.physical_started ?? null,
    deadline: null,
    ownerBootId: status.epoch,
    alertState: row.alert_state ?? null,
    physicalStopped: row.physical_stopped ?? null,
    physicalDrained: row.physical_drained ?? null,
    missed: row.missed === true,
  }));
  return [...running, ...finished];
}

// When the countdown shows its next second (ms epoch), or null when no timer runs.
export function nextTimerTick(read: TimerRead | undefined, now: number): number | null {
  const status = read?.status;
  if (!read || !status?.ok || !status.timers.some(row => row.state === 'active')) return null;
  return read.readAt + (Math.floor(Math.max(0, now - read.readAt) / 1000) + 1) * 1000;
}

const commandReply = z.looseObject({ok: z.boolean(), error: z.string().optional(), outcome: z.string().optional()});

// The bridge's refusals in plain Danish (timer_bridge.py's closed codes); never the code itself.
const TIMER_REASONS: Record<string, string> = {
  stale_timer_revision: 'Timeren blev ændret imens. Prøv igen.',
  timer_not_found: 'Timeren findes ikke længere.',
  core_epoch_changed: 'Home Assistant er startet igen. Prøv igen.',
  endpoint_unavailable: 'Timerne er ikke tilgængelige lige nu.',
  invalid_duration: 'En timer skal være mellem 1 sekund og 24 timer.',
  invalid_remaining: 'Timeren er næsten færdig og kan ikke ændres.',
  too_many_timers: 'Der kører allerede for mange timere.',
  adjust_unavailable: 'Timeren kan ikke ændres herfra.',
  alert_drain_required: 'Alarmen ringer stadig på højttaleren.',
  timer_not_finished: 'Timeren er ikke færdig endnu.',
};
export const timerReason = (code: string) => TIMER_REASONS[code] ?? 'Timeren kunne ikke ændres.';
// A refusal because the page's copy was older than the bridge's: read again and send once more, at most this often.
const STALE_RETRIES = 2;

export type TimerAction =
  | {action: 'start'; seconds: number; name: string}
  // »Start igen · 10 min« and the alarm's »+1 min«: the finished timer is acknowledged, and only when the bridge
  // accepted that is a new timer started (with the name); a refused or unknown stop starts nothing (T3).
  | {action: 'restart'; timerId: string; seconds: number; name: string}
  | {action: 'cancel' | 'acknowledge_finished'; timerId: string}
  | {action: 'adjust'; timerId: string; deltaSeconds: number; expectedRevision: string};

// One wish per timer (cancel, adjust, acknowledge) and one for starting a new one, so a tap on one card never
// replaces or shows on another.
export const timerWishKey = (endpoint: string, target: string) => `timer:${endpoint}:${target}`;
export const timerWishPrefix = (endpoint: string) => `timer:${endpoint}:`;
export const timerTarget = (request: TimerAction) => (request.action === 'start' ? 'start' : `id:${request.timerId}`);

const requestId = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');

// One explicit tap → one timer_command_v2 with a fresh request id, in the epoch of the last read. The proof is a
// read newer than the answer (the bridge acts before it answers; settled by the screen, see settleTimerWishes): the
// answer asks for that read at once. A refused or unreadable answer is shown, never resent.
export function timerCommands(store: CommandStore = appCommands, client?: QueryClient) {
  const once = async (endpoint: string, epoch: string, action: string, fields: Record<string, string | number>) => {
    const data: Record<string, string | number> = {endpoint, epoch, request_id: requestId(), action, ...fields};
    const result = await serviceResponse(
      {domain: 'podvoice', service: 'timer_command_v2', data, returnResponse: true},
      commandReply,
      store.source,
    );
    if (!result.ok) {
      if (result.outcome !== 'not_sent') void client?.invalidateQueries({queryKey: timerKey(endpoint)});
      return result;
    }
    if (result.value.ok) return {ok: true as const, response: result.value};
    return {
      ok: false as const,
      outcome: result.value.outcome === 'unknown' ? ('unknown' as const) : ('rejected' as const),
      reason: timerReason(result.value.error ?? 'rejected'),
      code: result.value.error ?? 'rejected',
    };
  };
  // HA started again since the page's last read: the bridge refused the call without acting (the epoch is checked
  // first), so the same tap is sent once in the new epoch.
  const call = async (endpoint: string, epoch: string, action: string, fields: Record<string, string | number>) => {
    const result = await once(endpoint, epoch, action, fields);
    if (result.ok || !('code' in result) || result.code !== 'core_epoch_changed') return result;
    const fresh = await readTimers(endpoint, store.source).catch(() => null);
    if (!fresh?.status.ok || fresh.status.epoch === epoch) return result;
    client?.setQueryData(timerKey(endpoint), fresh);
    return once(endpoint, fresh.status.epoch, action, fields);
  };
  // ±1 min from a copy older than the bridge's (voice changed the timer, or a tap's push had not come yet): the
  // bridge refuses it unsent; the page reads the timer again and sends the same change from what it shows now.
  const adjust = async (endpoint: string, epoch: string, request: {timerId: string; deltaSeconds: number;
    expectedRevision: string}) => {
    let revision = request.expectedRevision;
    for (let attempt = 0; ; attempt += 1) {
      const result = await call(endpoint, epoch, 'adjust',
        {timer_id: request.timerId, delta_seconds: request.deltaSeconds, expected_revision: revision});
      if (result.ok || !('code' in result) || result.code !== 'stale_timer_revision' || attempt >= STALE_RETRIES)
        return result;
      const fresh = await readTimers(endpoint, store.source).catch(() => null);
      const row = fresh?.status.ok ? fresh.status.timers.find(item => item.id === request.timerId) : undefined;
      if (fresh) client?.setQueryData(timerKey(endpoint), fresh);
      if (!row?.revision) return result;
      revision = row.revision;
    }
  };
  return (endpoint: string, epoch: string, request: TimerAction) => {
    // One start per tap: a second tap while a start is on its way is the same wish (a double tap), not a new timer.
    const key = timerWishKey(endpoint, timerTarget(request));
    const pending = store.store.getState().wishes[key];
    if (request.action === 'start' && (pending?.phase === 'sending' || pending?.phase === 'awaiting')) return;
    store.send({
      key,
      entityId: null,
      value: request,
      confirm: () => false,
      call: async () => {
        let result;
        if (request.action === 'start') result = await call(endpoint, epoch, 'start',
          {seconds: request.seconds, name: request.name});
        else if (request.action === 'adjust') result = await adjust(endpoint, epoch, request);
        else if (request.action === 'restart') {
          const stopped = await call(endpoint, epoch, 'acknowledge_finished', {timer_id: request.timerId});
          result = stopped.ok ? await call(endpoint, epoch, 'start', {seconds: request.seconds, name: request.name})
            : stopped;
        } else result = await call(endpoint, epoch, request.action, {timer_id: request.timerId});
        // After the answer (the wish has its answeredAt by the time this read lands).
        if (result.ok) setTimeout(() => {
          void client?.invalidateQueries({queryKey: timerKey(endpoint)});
        }, 0);
        return result;
      },
    });
  };
}

// Ends every answered timer wish of the endpoint once a read newer than its answer has arrived.
export function settleTimerWishes(store: CommandStore, endpoint: string, readAt: number) {
  for (const wish of Object.values(store.store.getState().wishes)) {
    if (!wish?.key.startsWith(timerWishPrefix(endpoint))) continue;
    if (wish.phase === 'awaiting' && wish.answeredAt > 0 && readAt > wish.answeredAt) store.settle(wish.key, true);
  }
}

// One screen rings a finished timer's bell: the first to claim it at the bridge (claim_alert with this page's own
// sink). True: this page holds it; false: another screen does, or the alarm is gone. An answer that never came is
// true: an alarm is never silenced by the network.
export async function claimTimerBell(endpoint: string, epoch: string, timerId: string, sink: string,
  source: HaTransport = appTransport): Promise<boolean> {
  const result = await serviceResponse(
    {domain: 'podvoice', service: 'timer_command_v2', returnResponse: true,
      data: {endpoint, epoch, request_id: requestId(), action: 'claim_alert', timer_id: timerId,
        alert_id: requestId(), sink_id: sink}},
    commandReply,
    source,
  );
  return result.ok ? result.value.ok : true;
}

export function useTimerCommands() {
  const client = useQueryClient();
  return timerCommands(appCommands, client);
}

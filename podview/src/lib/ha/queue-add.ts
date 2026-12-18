// One tap appends one song to an existing native queue. The bridge checks the session, prepares and commits;
// only its explicit confirmation counts. Neither a play command nor an optimistic queue row is a fallback.
import type {FaultTrace} from '../diagnostics/cause';
import {commandTrace} from '../diagnostics/cause';
import type {QueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import {recordFault} from '../diagnostics/faults';
import {failureCode} from './errors';
import type {HassEntityState} from './hass';
import {accountOf, hasTrack, queueKey, sourceOf, trackKey} from './podconnect';
import {haKeys, serviceResponse} from './transport';
import type {FailedOutcome, HaTransport, Link} from './transport';

const receipt = z.union([
  z.object({ok: z.literal(true), outcome: z.literal('confirmed')}),
  z.object({ok: z.literal(false), outcome: z.enum(['unknown', 'rejected']), reason: z.string().max(80).optional()}),
]);
export type QueueOutcome = FailedOutcome | 'confirmed' | 'read_only' | 'no_session';

// Paused queues are readable, but only a playing speaker can offer a writable output route.
export function canQueue(entity: HassEntityState | null, uri: string) {
  return /^spotify:track:[a-zA-Z0-9]{22}$/.test(uri) && entity?.state === 'playing' && hasTrack(entity) &&
    accountOf(entity) === 'own' && sourceOf(entity) === 'spotify';
}

interface Insert {
  client: QueryClient;
  source: HaTransport;
  room: string;
  uri: string;
  generation: number;
  track: string;
}

async function send({client, source, room, uri, generation, track}: Insert, at: number): Promise<QueueOutcome> {
  const finish = (outcome: QueueOutcome, code: string, trace?: FaultTrace): QueueOutcome => {
    if (trace) recordFault('queue_add', code, Date.now() - at, undefined, trace);
    else recordFault('queue_add', code, Date.now() - at);
    return outcome;
  };
  const entity = source.read(room);
  if (!source.connected()) return finish('not_sent', 'not_sent');
  if (!canQueue(entity, uri)) return finish('not_sent', 'policy');
  if (track !== trackKey(entity) || generation !== client.getQueryData<Link>(haKeys.link)?.generation) {
    return finish('not_sent', 'conflict');
  }

  // A missing reply releases the next explicit tap. A late reply can never send another command.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => { resolve(null); }, 15_000);
  });
  const result = await Promise.race([timeout, serviceResponse({
    domain: 'podvoice', service: 'music_queue_add', data: {entity_id: room, uri}, returnResponse: true,
  }, receipt, source)]);
  clearTimeout(timer);
  if (!result) return finish('unknown', 'timeout', {stage: 'command_send', cause: 'timeout'});
  if (!result.ok) return finish(result.outcome, failureCode(result), commandTrace(result));
  const answer = result.value;
  if (!answer.ok) {
    if (answer.outcome === 'unknown') return finish('unknown', 'unknown', {stage: 'command_reply', cause: 'service'});
    if (answer.reason === 'read_only') return finish('read_only', 'policy');
    if (answer.reason === 'no_session' || answer.reason === 'session_changed') {
      return finish('no_session', 'conflict');
    }
    return finish('rejected', answer.reason === 'other_account' ? 'policy' : 'rejected');
  }

  // Discard a pre-insert read even on a cold cache. Only mounted queue readers refetch.
  const filter = {queryKey: queueKey(room, track, generation)};
  await client.cancelQueries(filter);
  void client.invalidateQueries(filter);
  return finish('confirmed', 'ok');
}

// Serialize per speaker, including repeated taps on the same song. Each waiting tap rechecks its original room
// and track before sending, so it cannot follow a change of output or a reconnect into a new session.
const tails = new WeakMap<HaTransport, Map<string, Promise<QueueOutcome>>>();
export function addToQueue(insert: Insert): Promise<QueueOutcome> {
  const {source, room} = insert;
  const rooms = tails.get(source) ?? new Map<string, Promise<QueueOutcome>>();
  tails.set(source, rooms);
  const previous = rooms.get(room);
  const at = Date.now();
  const next = previous ? previous.then(() => send(insert, at)) : send(insert, at);
  rooms.set(room, next);
  return next.finally(() => {
    if (rooms.get(room) === next) rooms.delete(room);
  });
}

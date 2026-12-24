// The command lifecycle for HA actions, in one Zustand store. A tap is a wish: the screen shows it at once, the call
// is sent exactly once, and the wish ends when HA shows the effect (the observed entity), when HA refuses it, or as
// an honest »unknown« when neither happens in time. A call that never left the page (no link to HA) ends as »not
// sent«. HA's state is proof only once HA answered the call: a change seen while the call is still on its way (a
// song ending by itself) is judged against the answer, never before it. Nothing is ever locked: a new tap on the
// same control replaces the wish (last tap wins) and is sent; an older call's late answer no longer counts. Nothing
// is resent by itself. A control whose effect the user sees on it (the player's transport, volume and mute: `visible`)
// is answered by that effect alone: the speaker's own state is the confirmation, and an outcome that is not known is
// never told (only HA's refusal or a call that never left is). A wish for a state the engine says it produced after
// a command (play/pause: PodConnect's command revision) also holds against history: a state the engine produced
// before the tap never flips the control back.
import {commandTrace, withCause} from '../diagnostics/cause';
import {create, useStore} from 'zustand';
import {recordFault, vehicleActivity} from '../diagnostics/faults';
import {failureCode} from './errors';
import type {HaFailure} from './errors';
import type {HassEntityState} from './hass';
import type {CallOutcome, HaTransport} from './transport';
import {readFailure, transport as appTransport} from './transport';

// 'held': HA accepted the call and shows the wish (its own write), but the engine has not yet observed it after the
// tap; the control shows the wish, without busy, until it does.
export type WishPhase = 'sending' | 'awaiting' | 'held' | 'unknown' | 'rejected' | 'not_sent';
const NOTICES = new Set<WishPhase>(['unknown', 'rejected', 'not_sent']);

export interface Wish {
  key: string;
  alsoObserve?: string;
  entityId: string | null;
  // What the control shows while the wish stands (e.g. 'paused', 0.4, true).
  value: unknown;
  phase: WishPhase;
  seq: number;
  reason: string;
  // Date.now() when HA answered the call (0 until then): reads that are not pushed must be newer than this.
  answeredAt: number;
  // Date.now() at the tap.
  sentAt: number;
}

// How the last wish on a control ended, kept until the next tap there, so no screen has to guess it from a wish that
// is gone. `confirmed`: HA showed the effect. `superseded`: the engine moved on, or a newer state held. `quiet`: a
// visible control whose answer never came. The other three are failures.
export interface Outcome {
  seq: number;
  value: unknown;
  as: 'confirmed' | 'superseded' | 'quiet' | 'unknown' | 'rejected' | 'not_sent';
}

export interface WishRequest {
  // One control: `${entityId}:${what}` (play state, volume, light power, …).
  key: string;
  entityId: string | null;
  value: unknown;
  // A second entity whose state can complete the confirmation (e.g. the source room of a move).
  alsoObserve?: string;
  // HA shows the effect.
  confirm: (entity: HassEntityState | null) => boolean;
  call: () => Promise<CallOutcome>;
  // The entity as now known when HA answers (default: the cache's copy of entityId): an accepted call whose effect is
  // already shown (play while playing, or the effect HA wrote before its answer) ends at once.
  observed?: () => HassEntityState | null;
  // Other controls that also move this entity (a lamp's room switch): while one of them is on its way, the state HA
  // shows now is not yet the answer to this tap.
  behind?: readonly string[];
  timeoutMs?: number;
  // Only for a slow physical effect after acceptance. An unanswered call still expires at timeoutMs.
  confirmationMs?: number;
  // A wish that only stands for the engine moving on (a start, a queue jump): any other move of the engine — it plays,
  // pauses, stops or changes track, whoever did it — ends the wish too, so the screen shows the real state at once and
  // never waits out the timeout on a state that is no longer true. Buffering is not a move (the engine is on its way).
  // A multi-step action can distinguish its own intermediate state from a superseding move. 'hold': it may be another
  // command's effect that is reported late; it ends the wish only when it still stands after CONTRADICT_MS.
  endsOnChange?: boolean | ((entity: HassEntityState | null, phase: WishPhase) => boolean | 'hold');
  // Older presses this one takes the place of (a queue jump after »next«, »next« after a queue jump): theirs end here,
  // quietly, and their late answers no longer count.
  replaces?: readonly string[];
  // Whether the engine produced this state after the tap (media.ts producedAfter). With it, the latest explicit wish
  // wins over history: a contradicting state produced before the tap is never shown over the wish; one produced after
  // it is shown once it has held for CONTRADICT_MS. An agreeing state ends the wish only once it was produced after
  // the tap; until then the wish is 'held'.
  producedAfter?: (entity: HassEntityState | null, tap: Tap) => boolean;
  // The effect is what the control shows (the player's play/pause, next/previous, timeline, volume and mute): the
  // speaker's state is the answer the user sees. Its effect ends the wish as soon as it is seen after the tap, also
  // while the call is on its way (a slow answer never keeps a key busy over a change already shown), and an unknown
  // outcome (no answer in time, a lost answer) ends it quietly: the control shows the speaker as it is, with no text.
  // HA's explicit refusal and a call that never left are told as before.
  visible?: boolean;
  // The effect takes so long (a car waking, a robot, a radio stream) that nobody stands and waits for it: a failure is
  // told until the wall is touched, not for NOTICE_MS only.
  stands?: boolean;
}

// The tap a wish is judged against: when it was made and the entity as the page knew it then.
export interface Tap {
  at: number;
  entity: HassEntityState | null;
}

// What an engine's move is judged by: its play state (buffering is on the way, not a state) and its track.
function engineMark(entity: HassEntityState | null): string {
  const state = entity?.state ?? null;
  return JSON.stringify([state, entity?.attributes.media_content_id ?? null, entity?.attributes.media_title ?? null]);
}

export const WISH_TIMEOUT_MS = 6000;
// A refused or unknown wish is shown this long, unless HA shows what was asked for first.
export const NOTICE_MS = 5000;
// A notice that stood until the wall was touched goes this long after the touch, never under the finger.
export const TOUCH_READ_MS = 1000;
// How long a newer state that contradicts an observed wish must hold before it is shown (someone else's tap).
export const CONTRADICT_MS = 3000;

/** The wish is on its way: sent, or answered and not yet shown by HA. */
export const inFlight = (wish: Wish | undefined): wish is Wish & {phase: 'sending' | 'awaiting'} =>
  wish?.phase === 'sending' || wish?.phase === 'awaiting';
/** The wish failed, and is told until its notice ends. */
export const failed = (wish: Wish | undefined): wish is Wish & {phase: 'unknown' | 'rejected' | 'not_sent'} =>
  !!wish && NOTICES.has(wish.phase);

// A wish key normally contains an entity id. Only the control family may leave the command owner.
function action({key, value}: Wish) {
  if (key === 'music:start') return 'start';
  if (key === 'music:move') return 'move';
  if (key === 'radio:command') return 'radio';
  if (key.startsWith('timer:')) return 'timer';
  if (key.startsWith('vehicle:')) return vehicleActivity(value);
  if (key.startsWith('vacuum.')) return 'robot';
  switch (key.split(':').at(-1)) {
    case 'play': return 'play';
    case 'skip': return value === 'next' ? 'skip_next' : value === 'previous' ? 'skip_previous' : 'skip';
    case 'volume': return 'volume';
    case 'mute': return 'mute';
    case 'seek': return 'seek';
    case 'queue': return 'queue_jump';
    case 'scene':
    case 'power':
    case 'brightness': return 'light';
    default: return 'command';
  }
}

interface Store {
  wishes: Record<string, Wish | undefined>;
  outcomes: Record<string, Outcome | undefined>;
}

export function createCommandStore(source: HaTransport = appTransport) {
  const store = create<Store>(() => ({wishes: {}, outcomes: {}}));
  const confirms = new Map<string, (entity: HassEntityState | null) => boolean>();
  // What a wish asked for, also after it failed: a failure is over when HA shows it.
  const effects = new Map<string, (entity: HassEntityState | null) => boolean>();
  const moved = new Map<string, (entity: HassEntityState | null, phase: WishPhase) => boolean | 'hold'>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  // Per key: whether a state was produced after that wish's tap.
  const observers = new Map<string, (entity: HassEntityState | null) => boolean>();
  const contradictions = new Map<string, ReturnType<typeof setTimeout>>();
  // Keys whose wish is answered by what the control shows (WishRequest.visible).
  const visible = new Set<string>();
  // Failures of requests that `stands`: when each failed, until a touch lets it end (touched()).
  const slow = new Set<string>();
  const standing = new Map<string, number>();
  // Two skips are separate calls. A newer tap owns the UI, but a late failure of an
  // unanswered skip still belongs in diagnostics. Settled calls never enter this set.
  const replacedSkips = new WeakSet<Wish>();
  // Another device or a prior tap can change the track before HA refuses this skip.
  // Free the UI at once, but keep the original deadline and time to the visible change.
  const earlySkips = new Map<Wish, {timer: ReturnType<typeof setTimeout>; elapsed: number}>();
  let seq = 0;

  const put = (wish: Wish | null, key: string) => {
    store.setState(state => {
      const wishes = Object.fromEntries(Object.entries(state.wishes).filter(([name]) => name !== key));
      if (wish) wishes[key] = wish;
      return {wishes};
    });
  };
  const conclude = ({key, value, seq: id}: Wish, as: Outcome['as']) => {
    store.setState(state => ({outcomes: {...state.outcomes, [key]: {seq: id, value, as}}}));
  };
  const clearContradiction = (key: string) => {
    const timer = contradictions.get(key);
    if (timer !== undefined) clearTimeout(timer);
    contradictions.delete(key);
  };
  const clearTimer = (key: string) => {
    const timer = timers.get(key);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(key);
    clearContradiction(key);
  };
  // A settled wish drops its confirmation predicate, even if the UI retains its notice. A late
  // response, a new tap replacing it, or dismissal of that notice is never a second result.
  const end = (key: string, confirmed = false, as: Outcome['as'] = confirmed ? 'confirmed' : 'superseded') => {
    const wish = store.getState().wishes[key];
    // A failure said its outcome when it failed; only the effect shown after all changes it.
    if (wish && (confirmed || !failed(wish))) conclude(wish, as);
    if (confirmed && wish && confirms.has(key) && !earlySkips.has(wish)) {
      recordFault(action(wish), 'ok', Date.now() - wish.sentAt);
    }
    clearTimer(key);
    standing.delete(key);
    confirms.delete(key);
    moved.delete(key);
    observers.delete(key);
    visible.delete(key);
    put(null, key);
  };
  const current = (key: string, id: number) => store.getState().wishes[key]?.seq === id;
  const notice = (key: string, id: number, failure: HaFailure, expired = false) => {
    const {outcome: phase, reason} = failure;
    const wish = store.getState().wishes[key];
    if (wish?.seq !== id) return;
    if (wish.phase !== 'held' && confirms.has(key)) {
      const code = expired ? (wish.phase === 'awaiting' ? 'unconfirmed' : 'timeout') : failureCode(failure);
      const trace = expired
        ? (wish.phase === 'awaiting'
          ? {stage: 'command_confirm', cause: 'unobserved'} as const
          : {stage: 'command_send', cause: 'timeout'} as const)
        : commandTrace(failure);
      recordFault(action(wish), code, Date.now() - wish.sentAt, undefined, trace);
    }
    if (wish.phase === 'held' || (phase === 'unknown' && visible.has(key))) {
      // HA accepted it and shows it (the engine just never said it observed it), or the control shows the speaker's
      // own state, which is the answer: nothing to tell.
      end(key, false, wish.phase === 'held' ? 'confirmed' : 'quiet');
      return;
    }
    conclude(wish, phase);
    // Shown already when it failed (another station played there): it can prove nothing afterwards.
    if (wish.entityId && effects.get(key)?.(source.read(wish.entityId))) effects.delete(key);
    confirms.delete(key);
    moved.delete(key);
    observers.delete(key);
    put({...wish, phase, reason}, key);
    clearTimer(key);
    if (slow.has(key)) standing.set(key, Date.now());
    else endLater(key, id, NOTICE_MS);
  };
  const endLater = (key: string, id: number, ms: number) => {
    timers.set(key, setTimeout(() => {
      if (current(key, id)) end(key);
    }, ms));
  };
  // Someone is at the wall: what stood where they are (`told`) is read, after at least the time every notice has.
  const touched = (told: (key: string) => boolean = () => true) => {
    for (const [key, at] of [...standing]) {
      if (!told(key)) continue;
      standing.delete(key);
      const wish = store.getState().wishes[key];
      if (wish) endLater(key, wish.seq, Math.max(TOUCH_READ_MS, at + NOTICE_MS - Date.now()));
    }
  };

  // An answered wish with an observation time, judged against the entity as HA now shows it.
  const judge = (wish: Wish, entity: HassEntityState | null) => {
    const {key} = wish;
    const newer = observers.get(key)?.(entity) ?? true;
    if (confirms.get(key)?.(entity)) {
      clearContradiction(key);
      if (newer) end(key, true);
      else if (wish.phase !== 'held') put({...wish, phase: 'held'}, key);
      return;
    }
    // Observed before the tap: history, never shown over the wish.
    if (!newer || contradictions.has(key)) return;
    contradictions.set(
      key,
      setTimeout(() => {
        contradictions.delete(key);
        const now = store.getState().wishes[key];
        if (now?.seq !== wish.seq) return;
        // The newer contradicting state held: it is the truth now, shown as it is.
        if (!confirms.get(key)?.(now.entityId ? source.read(now.entityId) : null)) end(key);
      }, CONTRADICT_MS),
    );
  };

  // A move that may be an older command's late report: it is the truth only once it has held.
  const holds = ({key, seq: id}: Wish) => {
    if (contradictions.has(key)) return;
    contradictions.set(key, setTimeout(() => {
      contradictions.delete(key);
      const now = store.getState().wishes[key];
      if (now?.seq === id && moved.get(key)?.(now.entityId ? source.read(now.entityId) : null, now.phase)) end(key);
    }, CONTRADICT_MS));
  };

  const reconcile = (changed: HassEntityState | null, entityId: string) => {
    for (const wish of Object.values(store.getState().wishes)) {
      if (!wish || (wish.entityId !== entityId && wish.alsoObserve !== entityId)) continue;
      const entity = wish.entityId === entityId ? changed : wish.entityId ? source.read(wish.entityId) : null;
      if (failed(wish)) {
        // An independent change in either room cannot reverse an explicit refusal.
        if (wish.alsoObserve && wish.phase !== 'unknown') continue;
        // What was asked for happened after all; other news of the entity says nothing about it.
        if (effects.get(wish.key)?.(entity)) end(wish.key, true);
        continue;
      }
      if ((wish.phase === 'awaiting' || wish.phase === 'held') && observers.has(wish.key)) {
        judge(wish, entity);
        continue;
      }
      // A visible control: its effect, produced after the tap, is the answer, sent or answered.
      if (visible.has(wish.key) && (observers.get(wish.key)?.(entity) ?? true) && confirms.get(wish.key)?.(entity)) {
        const timer = timers.get(wish.key);
        if (timer !== undefined && wish.phase === 'sending' && wish.key.endsWith(':skip')) {
          earlySkips.set(wish, {timer, elapsed: Date.now() - wish.sentAt});
          timers.delete(wish.key);
        }
        end(wish.key, true);
        continue;
      }
      // Before HA answered, a change is not this call's effect yet; the answer judges the state it then sees.
      if (wish.phase === 'awaiting' && confirms.get(wish.key)?.(entity)) {
        end(wish.key, true);
        continue;
      }
      // The engine moved on (by this call or by anyone): the real state replaces the wish, sent or answered.
      const move = entity?.state !== 'buffering' && moved.get(wish.key)?.(entity, wish.phase);
      if (move === 'hold') holds(wish);
      else if (move) end(wish.key);
      else clearContradiction(wish.key);
    }
  };
  const unsubscribe = source.onEntity(reconcile);

  function send(request: WishRequest): number {
    seq += 1;
    const id = seq;
    const {key, producedAfter} = request;
    for (const older of request.replaces ?? []) {
      if (older !== key && inFlight(store.getState().wishes[older])) end(older);
    }
    clearTimer(key);
    moved.delete(key);
    observers.delete(key);
    standing.delete(key);
    if (request.stands) slow.add(key);
    else slow.delete(key);
    if (request.visible) visible.add(key);
    else visible.delete(key);
    const tap: Tap = {at: Date.now(), entity: request.entityId ? source.read(request.entityId) : null};
    // A drag can return to its original level, and a lamp be turned off and on again, before HA reports the step in
    // between. Neither the cached match nor an unrelated update proves the last command. Wait for a change and
    // return, or the normal timeout, without sending again. Only while an earlier wish is still on its way.
    const previous = store.getState().wishes[key];
    if (previous?.phase === 'sending' && confirms.has(key) && previous.key.endsWith(':skip')) {
      replacedSkips.add(previous);
    }
    const earlier = [previous, ...(request.behind ?? []).map(name => store.getState().wishes[name])].some(inFlight);
    let unchanged = earlier && !!request.observed && !producedAfter && request.confirm(tap.entity);
    const confirm = unchanged ? (entity: HassEntityState | null) => {
      const matches = request.confirm(entity);
      if (!matches) unchanged = false;
      return !unchanged && matches;
    } : request.confirm;
    confirms.set(key, confirm);
    effects.set(key, request.confirm);
    if (producedAfter) observers.set(key, entity => producedAfter(entity, tap));
    if (request.endsOnChange && request.entityId) {
      const baseline = engineMark(tap.entity);
      moved.set(key, request.endsOnChange === true ? entity => engineMark(entity) !== baseline : request.endsOnChange);
    }
    const sending: Wish = {key, entityId: request.entityId, value: request.value, phase: 'sending', seq: id,
      ...(request.alsoObserve ? {alsoObserve: request.alsoObserve} : {}), reason: '', answeredAt: 0, sentAt: tap.at};
    put(sending, key);
    const expire = () => {
      if (earlySkips.delete(sending)) {
        recordFault(action(sending), 'timeout', Date.now() - tap.at, undefined,
          {stage: 'command_send', cause: 'timeout'});
        return;
      }
      // HA never showed the step between two quick taps, and stands where the last one asked: done.
      if (unchanged && current(key, id) && request.observed && request.confirm(request.observed())) end(key, true);
      else notice(key, id, {outcome: 'unknown', reason: 'timeout'}, true);
    };
    timers.set(key, setTimeout(expire, request.timeoutMs ?? WISH_TIMEOUT_MS));
    // A thrown adapter error is not proof of refusal. It may have happened after dispatch.
    const interrupted = (error: unknown) => {
      if (current(key, id) && confirms.has(key)) notice(key, id, withCause(readFailure(null), error));
    };
    let dispatched: Promise<CallOutcome>;
    try {
      dispatched = request.call();
    } catch (error) {
      interrupted(error);
      return id;
    }
    void dispatched.then(result => {
      if (!current(key, id)) {
        const early = earlySkips.get(sending);
        if (early) {
          clearTimeout(early.timer);
          earlySkips.delete(sending);
          if (result.ok) recordFault(action(sending), 'ok', early.elapsed);
        }
        if (!result.ok && (early || replacedSkips.delete(sending))) {
          recordFault(
            action(sending), failureCode(result), Date.now() - sending.sentAt, undefined, commandTrace(result),
          );
        }
        return;
      }
      if (!result.ok) {
        notice(key, id, result);
        return;
      }
      const entityId = request.entityId;
      const observed = request.observed ?? (entityId ? () => source.read(entityId) : null);
      if (producedAfter) {
        const wish = store.getState().wishes[key];
        if (!wish) return;
        const answered: Wish = {...wish, phase: 'awaiting', answeredAt: Date.now()};
        put(answered, key);
        judge(answered, observed ? observed() : null);
        return;
      }
      if (observed && confirm(observed())) {
        end(key, true);
        return;
      }
      const wish = store.getState().wishes[key];
      if (wish?.phase === 'sending') {
        if (request.confirmationMs !== undefined) {
          clearTimer(key);
          timers.set(key, setTimeout(expire, request.confirmationMs));
        }
        const answered: Wish = {...wish, phase: 'awaiting', answeredAt: Date.now()};
        put(answered, key);
        if (observed && moved.get(key)?.(observed(), 'awaiting') === 'hold') holds(answered);
      }
    }, interrupted);
    return id;
  }

  return {
    store,
    source,
    send,
    // Ends a wish whose proof is not an entity (the timer bridge's next read).
    settle: (key: string, confirmed: boolean) => {
      const wish = store.getState().wishes[key];
      if (!wish) return;
      // Vehicle confirmation dialogs also close a wish before a command reaches the car.
      if (confirmed) end(key, wish.phase === 'awaiting');
    },
    // The person took it back, and HA said yes: nothing more is expected of it, and nothing is told.
    withdraw: (key: string, id: number) => {
      if (current(key, id) && inFlight(store.getState().wishes[key])) end(key);
    },
    reconcile,
    touched,
    dispose: () => {
      unsubscribe();
      for (const {timer} of earlySkips.values()) clearTimeout(timer);
      earlySkips.clear();
      for (const key of [...timers.keys()]) clearTimer(key);
      for (const key of [...contradictions.keys()]) clearContradiction(key);
    },
  };
}

export type CommandStore = ReturnType<typeof createCommandStore>;

export const commands = createCommandStore();

export function useWish(key: string): Wish | undefined {
  // useStore, not the store as a function: the React Compiler memoizes plain calls and breaks hook order.
  return useStore(commands.store, state => state.wishes[key]);
}

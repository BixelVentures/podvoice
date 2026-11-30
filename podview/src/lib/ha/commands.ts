// The command lifecycle for HA actions, in one Zustand store. A tap is a wish: the screen shows it at once, the call
// is sent exactly once, and the wish ends when HA shows the effect (the observed entity), when HA refuses it, or as
// an honest »unknown« when neither happens in time. A call that never left the page (no link to HA) ends as »not
// sent«. HA's state is proof only once HA answered the call: a change seen while the call is still on its way (a
// song ending by itself) is judged against the answer, never before it. Nothing is ever locked: a new tap on the
// same control replaces the wish (last tap wins) and is sent; an older call's late answer no longer counts. Nothing
// is resent by itself. A wish for a state the engine says it produced after a command (play/pause: PodConnect's
// command revision) also holds against history: a state the engine produced before the tap never flips the control
// back.
import {create, useStore} from 'zustand';
import type {HassEntityState} from './hass';
import type {CallOutcome, HaTransport} from './transport';
import {transport as appTransport} from './transport';

// 'held': HA accepted the call and shows the wish (its own write), but the engine has not yet observed it after the
// tap; the control shows the wish, without busy, until it does.
// 'unknown' (a timeout) is never a rollback (K4, review-interaction §4.3): the control keeps showing the wish while
// the notice says the outcome is unknown, and after the notice as 'kept' (no notice, no busy), until HA shows anything
// new for the entity; only then is the truth shown. Only 'rejected' and 'not_sent' roll back, at once, with the
// control's own spring (a switch's knob, a slider's glide).
export type WishPhase = 'sending' | 'awaiting' | 'held' | 'unknown' | 'kept' | 'rejected' | 'not_sent';
const NOTICES = new Set<WishPhase>(['unknown', 'rejected', 'not_sent']);
// Ends as soon as HA shows anything new for the entity.
const OPEN = new Set<WishPhase>([...NOTICES, 'kept']);
const STANDS = new Set<WishPhase>(['sending', 'awaiting', 'held', 'unknown', 'kept']);

/** The control shows this wish over HA's state (it is not refused, not unsent and not over). */
export const wishStands = (wish: Wish | undefined): boolean => !!wish && STANDS.has(wish.phase);
/** The wish is on its way (sent, not yet answered or shown): the control may say it is busy. */
export const wishBusy = (wish: Wish | undefined): boolean =>
  !!wish && (wish.phase === 'sending' || wish.phase === 'awaiting');

export interface Wish {
  key: string;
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

export interface WishRequest {
  // One control: `${entityId}:${what}` (play state, volume, light power, …).
  key: string;
  entityId: string | null;
  value: unknown;
  // HA shows the effect.
  confirm: (entity: HassEntityState | null) => boolean;
  call: () => Promise<CallOutcome>;
  // The entity as now known when HA answers (default: the cache's copy of entityId): an accepted call whose effect is
  // already shown (play while playing, or the effect HA wrote before its answer) ends at once.
  observed?: () => HassEntityState | null;
  timeoutMs?: number;
  // A wish that only stands for the engine moving on (a start, a queue jump): any other move of the engine — it plays,
  // pauses, stops or changes track, whoever did it — ends the wish too, so the screen shows the real state at once and
  // never waits out the timeout on a state that is no longer true. Buffering is not a move (the engine is on its way).
  endsOnChange?: boolean;
  // Whether the engine produced this state after the tap (media.ts producedAfter). With it, the latest explicit wish
  // wins over history: a contradicting state produced before the tap is never shown over the wish; one produced after
  // it is shown once it has held for CONTRADICT_MS. An agreeing state ends the wish only once it was produced after
  // the tap; until then the wish is 'held'.
  producedAfter?: (entity: HassEntityState | null, tap: Tap) => boolean;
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
// A refused or unknown wish is shown this long, unless HA shows something new first.
export const NOTICE_MS = 5000;
// The longest a timed-out wish is kept on the control when HA never shows anything new for its entity: then the
// truth as HA last showed it is all there is.
export const KEPT_MS = 60_000;
// How long a newer state that contradicts an observed wish must hold before it is shown (someone else's tap).
export const CONTRADICT_MS = 3000;

interface Store {
  wishes: Record<string, Wish | undefined>;
}

export function createCommandStore(source: HaTransport = appTransport) {
  const store = create<Store>(() => ({wishes: {}}));
  const confirms = new Map<string, (entity: HassEntityState | null) => boolean>();
  // The engine as it was when a wish with endsOnChange was sent (its mark).
  const baselines = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  // Per key: whether a state was produced after that wish's tap.
  const observers = new Map<string, (entity: HassEntityState | null) => boolean>();
  const contradictions = new Map<string, ReturnType<typeof setTimeout>>();
  let seq = 0;

  const put = (wish: Wish | null, key: string) => {
    store.setState(state => {
      const wishes = Object.fromEntries(Object.entries(state.wishes).filter(([name]) => name !== key));
      if (wish) wishes[key] = wish;
      return {wishes};
    });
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
  const end = (key: string) => {
    clearTimer(key);
    confirms.delete(key);
    baselines.delete(key);
    observers.delete(key);
    put(null, key);
  };
  const current = (key: string, id: number) => store.getState().wishes[key]?.seq === id;
  const notice = (key: string, id: number, phase: 'unknown' | 'rejected' | 'not_sent', reason: string) => {
    const wish = store.getState().wishes[key];
    if (wish?.seq !== id) return;
    if (wish.phase === 'held') {
      // HA accepted it and shows it: the engine just never said it observed it. Nothing to tell.
      end(key);
      return;
    }
    confirms.delete(key);
    baselines.delete(key);
    observers.delete(key);
    put({...wish, phase, reason}, key);
    clearTimer(key);
    // A timeout on an entity keeps the wish after its notice, until HA shows something new (reconcile).
    const keep = phase === 'unknown' && wish.entityId !== null;
    timers.set(
      key,
      setTimeout(() => {
        if (!current(key, id)) return;
        if (!keep) {
          end(key);
          return;
        }
        const now = store.getState().wishes[key];
        if (now) put({...now, phase: 'kept'}, key);
        timers.set(
          key,
          setTimeout(() => {
            if (current(key, id)) end(key);
          }, KEPT_MS - NOTICE_MS),
        );
      }, NOTICE_MS),
    );
  };

  // An answered wish with an observation time, judged against the entity as HA now shows it.
  const judge = (wish: Wish, entity: HassEntityState | null) => {
    const {key} = wish;
    const newer = observers.get(key)?.(entity) ?? true;
    if (confirms.get(key)?.(entity)) {
      clearContradiction(key);
      if (newer) end(key);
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

  const reconcile = (entity: HassEntityState | null, entityId: string) => {
    for (const wish of Object.values(store.getState().wishes)) {
      if (wish?.entityId !== entityId) continue;
      if (OPEN.has(wish.phase)) {
        // HA showed something new: the observed truth replaces the notice (or the wish kept after a timeout).
        end(wish.key);
        continue;
      }
      if ((wish.phase === 'awaiting' || wish.phase === 'held') && observers.has(wish.key)) {
        judge(wish, entity);
        continue;
      }
      // Before HA answered, a change is not this call's effect yet; the answer judges the state it then sees.
      if (wish.phase === 'awaiting' && confirms.get(wish.key)?.(entity)) {
        end(wish.key);
        continue;
      }
      // The engine moved on (by this call or by anyone): the real state replaces the wish, sent or answered.
      const baseline = baselines.get(wish.key);
      if (baseline !== undefined && entity?.state !== 'buffering' && engineMark(entity) !== baseline) end(wish.key);
    }
  };
  const unsubscribe = source.onEntity(reconcile);

  function send(request: WishRequest): number {
    seq += 1;
    const id = seq;
    const {key} = request;
    clearTimer(key);
    confirms.set(key, request.confirm);
    baselines.delete(key);
    observers.delete(key);
    const tap: Tap = {at: Date.now(), entity: request.entityId ? source.read(request.entityId) : null};
    const {producedAfter} = request;
    if (producedAfter) observers.set(key, entity => producedAfter(entity, tap));
    if (request.endsOnChange && request.entityId) baselines.set(key, engineMark(tap.entity));
    put({key, entityId: request.entityId, value: request.value, phase: 'sending', seq: id, reason: '', answeredAt: 0,
      sentAt: tap.at}, key);
    timers.set(
      key,
      setTimeout(() => {
        notice(key, id, 'unknown', 'timeout');
      }, request.timeoutMs ?? WISH_TIMEOUT_MS),
    );
    void request.call().then(result => {
      if (!current(key, id)) return;
      if (!result.ok) {
        notice(key, id, result.outcome, result.reason);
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
      if (observed && request.confirm(observed())) {
        end(key);
        return;
      }
      const wish = store.getState().wishes[key];
      if (wish?.phase === 'sending') put({...wish, phase: 'awaiting', answeredAt: Date.now()}, key);
    });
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
      if (confirmed) end(key);
    },
    reconcile,
    dispose: () => {
      unsubscribe();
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

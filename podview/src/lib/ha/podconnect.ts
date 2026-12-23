// Music beyond play/pause: a room's queue, moving the music between rooms, and starting music in a room. PodConnect
// owns all of it; the panel reaches it through the PodVoice integration's music bridge
// (custom_components/podvoice/music_bridge.py: podvoice.music_queue, music_queue_play, music_move), which finds the
// PodConnect room behind a media_player and keeps the add-on's rules (never another Spotify login's music), and
// through HA's own media_player.play_media on a PodConnect room (a start). Rules (music memory):
// - Status = the speaker: what HA reports for the room's media_player confirms every wish.
// - Last tap wins: a new choice replaces the wish on its control; an older call's answer no longer counts.
// - Errors never lock or stick: an unknown outcome is shown once, never resent, and the next tap goes through.
// The speaker picker's own lifecycle (2.1.33): the next start's destination, a choice made while the player shows
// the room's last report (warm-up) and a choice made while a start is on its way are each made once, later.
import {queryFailure} from '../diagnostics/cause';
import type {QueryClient} from '@tanstack/react-query';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import {create} from 'zustand';
import type {CommandStore, Wish, WishPhase} from './commands';
import {commands as appCommands, inFlight, useWish} from './commands';
import type {HassEntityState} from './hass';
import {UNAVAILABLE} from './hass';
import {loginText, profileReason, reasonText} from './errors';
import {itemSchema} from './find-music';
import {followedMusic} from './followed';
import {enginePlaying, playKey, queueKeyOf, revisionOf, skipKey, START_KEY} from './media';
import {chosenAt, gaveWay, profilesOf} from './profile';
import type {CallOutcome, FailedOutcome, ServiceCall} from './transport';
import {callService, haKeys, readService, serviceResponse} from './transport';

// ---- Reading the room's PodConnect facts ------------------------------------------------------------------------

export type Account = 'own' | 'other' | 'unknown';
export type Source = 'spotify' | 'radio' | null;

export const accountOf = (entity: HassEntityState | null): Account => {
  const value = entity?.attributes.podconnect_account;
  return value === 'own' || value === 'other' ? value : 'unknown';
};
export const sourceOf = (entity: HassEntityState | null): Source => {
  const value = entity?.attributes.podconnect_source;
  return value === 'spotify' || value === 'radio' ? value : null;
};
export const ACTIVE = new Set(['playing', 'paused', 'buffering']);
export const isActive = (entity: HassEntityState | null) => !!entity && ACTIVE.has(entity.state);
// A track is loaded: a title or a content id (a speaker paused with nothing in it has neither).
export const hasTrack = (entity: HassEntityState | null) => {
  const a = entity?.attributes;
  return (typeof a?.media_title === 'string' && !!a.media_title) ||
    (typeof a?.media_content_id === 'string' && !!a.media_content_id);
};
// Music the panel may act on: a track plays (or is paused) in the room and is not another Spotify login's. A speaker
// paused with no track is not music (G7 #2: it never turns another room's player into »away«).
export const ownMusic = (entity: HassEntityState | null) =>
  isActive(entity) && hasTrack(entity) && accountOf(entity) !== 'other' && sourceOf(entity) !== 'radio';
export const sharedSpotify = (entity: HassEntityState | null) =>
  entity?.state === 'playing' && accountOf(entity) === 'own' && sourceOf(entity) === 'spotify' && hasTrack(entity);

/**
 * The one »playing« rule for every music tile (Find musik's shelves, its search and Hurtigt igen): the speaker
 * reports, right now, that it plays this uri (its media_content_id). PodConnect's rooms report the track only, never
 * the playlist, album or artist it plays from, so a context's tile is not marked. Nothing is remembered from an
 * earlier tap: when the speaker moves on to the next song, the tile is no longer marked.
 */
export const playsNow = (entity: HassEntityState | null, uri: string) =>
  !!uri && ownMusic(entity) && entity?.state === 'playing' && entity.attributes.media_content_id === uri;

// The playlist or album the room's music comes from, as PodConnect says it (podconnect_context); null when it says
// nothing: a song on its own, a list that has ended, or an older PodConnect.
const LIST_URI = /^spotify:(playlist|album):[A-Za-z0-9]{22}$/;
export const listOf = (entity: HassEntityState | null): string | null => {
  const value = entity?.attributes.podconnect_context;
  return typeof value === 'string' && LIST_URI.test(value) ? value : null;
};
/** Whether the room's own music (playing or paused) comes from this playlist or album. */
export const playsFrom = (entity: HassEntityState | null, uri: string) => ownMusic(entity) && listOf(entity) === uri;

// After a lost route the room is idle. Only Control can offer a one-use start at the saved position.
const interruption = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  uri: z.string().regex(/^spotify:track:[A-Za-z0-9]{22}$/),
  title: z.string().trim().min(1).max(256),
  artists: z.array(z.string().max(256)).max(64),
  position_ms: z.number().int().nonnegative(),
  duration_ms: z.number().int().positive(),
  artwork_url: itemSchema.shape.artwork.catch(null),
}).refine(item => item.position_ms < item.duration_ms);

export function interruptedTrack(entity: HassEntityState | null) {
  if (entity?.state !== 'idle' || accountOf(entity) === 'other' || sourceOf(entity) || hasTrack(entity)) return null;
  return interruption.safeParse(entity.attributes.podconnect_interrupted).data ?? null;
}

// ---- Queue ------------------------------------------------------------------------------------------------------

const queueItem = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  title: z.string().max(256),
  artist: z.string().max(512),
  artwork: z.string().max(2048).nullable().optional(),
  uri: z.string().regex(/^spotify:track:[A-Za-z0-9]{22}$/),
  order: z.number().int().min(1).max(20),
  // Why it is there: somebody put it in the queue, it belongs to the list that plays, or Spotify chose it. Absent from
  // an older PodConnect; a word this panel does not know is as none.
  origin: z.enum(['queued', 'context', 'autoplay']).optional().catch(undefined),
});
export type QueueItem = z.infer<typeof queueItem>;

export const QUEUE_STATUSES = ['ready', 'empty', 'idle', 'radio', 'other_account', 'elsewhere', 'unobserved',
  'unavailable', 'pending', 'not_podconnect'] as const;
// Reads that pass by themselves while the room plays (custom_components/podvoice/music_bridge.py TRANSIENT):
// PodConnect's account observation has not caught up with the room's engine yet, or Spotify still picks the autoplay
// songs. They are read again soon, and never shown as a fact about the playback.
export const TRANSIENT_QUEUE = new Set<QueueRead['status']>(['unobserved', 'elsewhere', 'unavailable', 'pending']);
// The queue is read when the player opens it, when the speaker's track changes (a new key), and once a minute while
// Afspiller is open (a song added from the Spotify app). Only while nothing is shown yet, a read that does not get
// through (Speakers busy for a moment, e.g. while the engine loads a song after quick taps) is tried again briskly, a
// little slower each time, for about 20 s, with the quiet skeleton rows shown meanwhile, so the first rows never wait
// a whole minute (owner, 30 Nov 15:44: »det var dælme længe«; 8 Dec: »Køen skal komme prompte«).
export const QUEUE_REFRESH_MS = 60_000;
export const QUEUE_FIRST_RETRY_MS = [1500, 1500, 2000, 2000, 2500, 3000, 3000, 3000] as const;
// The engine names the queue's songs in the background (a moment after a new song): a list with songs that have no
// name yet is read again this often, this many times, so the whole queue shows (never only its first named rows).
export const QUEUE_NAMES_MS = 1500;
export const QUEUE_NAME_READS = 4;
export const queueSchema = z.looseObject({
  ok: z.literal(true),
  status: z.enum(QUEUE_STATUSES),
  items: z.array(queueItem).max(20),
  // The songs heard before the one that plays, oldest first: the last one is where »Forrige« goes. An older PodConnect
  // does not tell (undefined), and that is not »none heard yet« (an empty list).
  played: z.array(queueItem).max(20).optional().catch(undefined),
  selectable: z.boolean(),
  truncated: z.boolean().optional(),
  // The list the rows were read under. Its name is a read of its own (find-music.ts useList): the rows never wait.
  context: z.object({uri: z.string().regex(LIST_URI), kind: z.enum(['playlist', 'album'])}).optional()
    .catch(undefined),
  // Spotify asked PodConnect to wait (rate limit): the queue comes in a moment, it has not failed.
  wait: z.literal('rate_limited').optional().catch(undefined),
});
// `behind`: the read still has the queue of the song before (useQueue). `again`: the song that plays is in its own
// queue. It may come twice, or the queue was read before it had moved: one more read tells.
export type QueueRead = z.infer<typeof queueSchema> & {behind?: boolean; again?: boolean};

// The queue belongs to what plays: a new track (or a resync) is a new read. A pause or a resume is not a new track:
// the room's last queue stays in the cache under the same key (read again in the background, useQueueRead), so the
// player opens with its rows while the music is paused too.
export const trackKey = (entity: HassEntityState | null) =>
  JSON.stringify([entity?.attributes.media_content_id ?? null, entity?.attributes.media_title ?? null]);

export const queueKey = (entityId: string, track: string, generation: number) =>
  [...haKeys.read, 'queue', entityId, track, generation] as const;

// A song that is played again (previous, a song that comes twice) has another queue than the last time: every visit to
// a song is a read of its own. Per room: the song it plays, its visit, the last list read during it, and the last list
// of the song before.
// `mark` is PodConnect's own word for the room's queue (podconnect_queue; null on an older PodConnect): a new text is a
// changed queue, whoever changed it (a song added from a phone, the same song twice in a row), and so a new read.
interface Visit {track: string; mark: string | null; visit: number; list: QueueRead | null; before: QueueRead | null}
const visits = new Map<string, Visit>();
export const queueMark = (entity: HassEntityState | null) => {
  const value = entity?.attributes.podconnect_queue;
  return typeof value === 'string' && value ? value : null;
};
function visitOf(entityId: string, track: string, mark: string | null): Visit {
  const last = visits.get(entityId);
  if (last && mark && last.mark !== mark) {
    const next = {track, mark, visit: last.visit + 1, list: last.list, before: null};
    visits.set(entityId, next);
    return next;
  }
  if (last?.track === track) return last;
  // The song's title may come a moment after its id: still the same visit.
  const [id] = JSON.parse(track) as [string | null];
  if (last && id !== null && id === (JSON.parse(last.track) as [string | null])[0]) {
    last.track = track;
    return last;
  }
  const next = {track, mark, visit: (last?.visit ?? 0) + 1, list: null, before: last?.list ?? last?.before ?? null};
  visits.set(entityId, next);
  return next;
}

// Whether a read made for a new song still has the list of the song before: the very same songs is the queue that has not
// moved yet. (The first row alone says nothing: a song the family added stays first when a row below it is chosen.)
function sameQueue(before: QueueRead | null, now: QueueRead) {
  const [old, next] = [before?.items ?? [], now.items];
  return !!next.length && old.length === next.length && old.every((item, index) => item.uri === next[index]?.uri);
}

// What the wall last knew as this song's queue, from an earlier visit to it.
const lastVisit = (client: QueryClient, key: readonly unknown[]) => client.getQueryCache().findAll({queryKey: key})
  .map(query => query.state).filter(state => state.data !== undefined && !(state.data as QueueRead).behind)
  .sort((a, b) => b.dataUpdatedAt - a.dataUpdatedAt)[0]?.data as QueueRead | undefined;

// One read per key (the speaker and its track). A list once shown for this track stays until a newer list replaces
// it: an answer without rows for the same track (a read that did not get through, Spotify still picking, or a
// moment's empty answer) never empties it (owner, 30 Nov 14:26: the list vanished at 39 s and came back at 52 s).
// `follow`: Afspiller is open (it reads again on opening, and once a minute).
// Until the song's own list is read, the wall shows what it knows: this song's list from an earlier visit, else the
// rows of the song before (`before`: the song that plays may still be among them, and the rows above it have left). A
// read whose song is over is dropped when it arrives (the query's signal), and nothing is read between quick presses on
// next and previous: that answer would be out of date before it came.
export function useQueue(entityId: string | null, track: string, generation: number, enabled: boolean,
  follow = false, mark: string | null = null) {
  const client = useQueryClient();
  const room = entityId ?? '';
  const song = queueKey(room, track, generation);
  const {visit} = visitOf(room, track, mark);
  const key = [...song, visit] as const;
  const skipping = inFlight(useWish(skipKey(room)));
  const query = useQuery({
    queryKey: key,
    enabled: !!entityId && enabled && !skipping,
    staleTime: QUEUE_REFRESH_MS,
    gcTime: 10 * 60_000,
    // No empty in-between while the new song's queue is read.
    placeholderData: (previous: QueueRead | undefined, from) =>
      lastVisit(client, song) ?? (from?.queryKey[3] === room ? previous : undefined),
    refetchOnMount: follow ? 'always' : true,
    refetchInterval: query => (unfinished(query.state.data, query.state.dataUpdateCount) ? QUEUE_NAMES_MS
      : follow ? QUEUE_REFRESH_MS : false),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    retry: (failures: number) => failures < QUEUE_FIRST_RETRY_MS.length,
    retryDelay: (attempt: number) => QUEUE_FIRST_RETRY_MS[Math.min(attempt, QUEUE_FIRST_RETRY_MS.length - 1)] ?? 3000,
    queryFn: async ({signal}): Promise<QueueRead> => {
      // Reading the signal is what makes a read end with its last reader.
      signal.throwIfAborted();
      const result = await readService('music_queue', {entity_id: entityId ?? ''}, queueSchema);
      const shown = client.getQueryData<QueueRead>(key);
      if (!result.ok) {
        if (shown) return shown;
        throw queryFailure(result);
      }
      if (shown?.status === 'ready' && result.value.status !== 'ready') return shown;
      // A moment's »not yet« with nothing shown is tried again soon (the retry above), not shown for a minute.
      // Spotify's own »wait« (rate limit) is never hurried: it is read again a minute later, as before.
      if (!shown && TRANSIENT_QUEUE.has(result.value.status) && !result.value.wait) throw new Error(result.value.status);
      const now = visits.get(room);
      if (now?.visit !== visit || result.value.status !== 'ready') return result.value;
      now.list = result.value;
      // A read made under the queue's own mark is that queue: nothing to doubt.
      if (mark) return result.value;
      const [playing] = JSON.parse(track) as [string | null];
      return {...result.value, behind: sameQueue(now.before, result.value),
        again: result.value.items.some(item => item.uri === playing)};
    },
  });
  // Songs in the list still wait for their names (read again shortly): the card shows skeleton rows for them.
  const state = client.getQueryState<QueueRead>(key);
  return {
    ...query,
    naming: naming(state?.data, state?.dataUpdateCount ?? 0),
    before: query.isPlaceholderData ? !lastVisit(client, song) : query.data?.behind === true,
  };
}

// A list that is read again within seconds: songs without a name yet, or still the queue of the song before.
function unfinished(data: QueueRead | undefined, reads: number) {
  return naming(data, reads) || (data?.behind === true && reads <= QUEUE_NAME_READS) ||
    (data?.again === true && reads <= 2);
}

// A ready list with songs the engine has not named yet, while the short name reads last.
function naming(data: QueueRead | undefined, reads: number) {
  return data?.status === 'ready' && reads <= QUEUE_NAME_READS &&
    [...data.items, ...data.played ?? []].some(item => !item.title);
}

// ---- One bridge call, read into the command lifecycle's outcome ------------------------------------------------

const receiptSchema = z.looseObject({
  ok: z.boolean(),
  outcome: z.enum(['accepted', 'rejected', 'unknown']),
  reason: z.string().max(80).optional(),
  // Whose Spotify login has ended, while that is the reason.
  login: z.string().max(256).optional().catch(undefined),
});

export async function bridgeCall(call: ServiceCall & {returnResponse: true}, source: CommandStore['source']):
  Promise<CallOutcome> {
  const result = await serviceResponse(call, receiptSchema, source);
  if (!result.ok) return result;
  const {outcome, reason = '', login} = result.value;
  if (outcome === 'accepted') return {ok: true, response: result.value};
  return {ok: false, outcome, reason: login ? loginText(login) : reasonText(reason)};
}

// ---- Commands ---------------------------------------------------------------------------------------------------

export {queueKeyOf, START_KEY};
// One wish for »where the music goes« and one for »start something«: a new tap replaces the older one.
export const MOVE_KEY = 'music:move';

const contentOf = (entity: HassEntityState | null) => entity?.attributes.media_content_id;

// How long a start may take before its outcome is unknown: the old wall page's wait for the chosen song
// (live-music-selection-view.js selectionDisplayWaitMs, 30 s).
export const START_WAIT_MS = 30_000;

const isNotice = (phase: string): phase is FailedOutcome =>
  phase === 'rejected' || phase === 'unknown' || phase === 'not_sent';
const watched = new WeakSet<CommandStore>();
const movesWatched = new WeakSet<CommandStore>();
// The speaker a move takes the music to, which the player follows once it plays there (watchMoves).
let following: string | null = null;

// A playlist's start is seen when the speaker plays another track than before, or a track that began after the tap
// (the old page's rule: its position is within the time since the tap, plus 2 s).
export function startedSince(entity: HassEntityState | null, before: unknown, at: number): boolean {
  if (entity?.state !== 'playing' || !ownMusic(entity)) return false;
  if (contentOf(entity) !== before) return true;
  const a = entity.attributes;
  const position = typeof a.media_position === 'number' ? a.media_position : NaN;
  const updated = typeof a.media_position_updated_at === 'string' ? Date.parse(a.media_position_updated_at) : NaN;
  return Number.isFinite(position) && Number.isFinite(updated) && updated >= at &&
    position * 1000 <= updated - at + 2000;
}

// The speaker plays as the profile a start was for, or as the one that took its place.
function loggedIn(entity: HassEntityState | null, before: HassEntityState | null, login: string) {
  const playing = profilesOf(entity)?.playing;
  return !!playing && (playing.id === login || playing.id !== profilesOf(before)?.playing?.id ||
    !!gaveWay(entity, login));
}

// A room may go idle between songs or finish the previous tap before it starts this one. Neither
// settles the new selection. An unrelated song, pause, account or source still takes over immediately.
// `login`: the profile this start may change the speaker's login to, or that may give way to Standard. The old song's
// last row then belongs to a login that has ended, and that is the start's own work, not somebody taking over.
// `jumps`: queue rows pressed just before this start, which may land first.
function trackChange(before: HassEntityState | null, previous: string | null, login: string | null,
  jumps: readonly Pressed[]) {
  const revision = revisionOf(before);
  // Only the pending starts can explain these transitions. A later Control command wins, even a stop.
  const lastStart = revision === null ? null : revision + (previous ? 2 : 1);
  return (entity: HassEntityState | null) => {
    if (!entity) return true;
    if (playsOne(entity, jumps)) return false;
    if (entity.state === 'idle' || (previous && playsNow(entity, previous))) {
      const current = revisionOf(entity);
      return current !== null && lastStart !== null && current > lastStart;
    }
    return entity.state !== before?.state || contentOf(entity) !== contentOf(before) ||
      sourceOf(entity) !== sourceOf(before) ||
      (accountOf(entity) !== accountOf(before) && (!login || !loggedIn(entity, before, login))) ||
      entity.attributes.media_title !== before.attributes.media_title;
  };
}

// The queue rows and starts pressed in a room lately. Each may still land after a newer press: it is no answer to that.
interface Pressed {uri: string; title: string; at: number}
const pressed = new Map<string, Pressed[]>();
const pressedLately = (entityId: string) =>
  (pressed.get(entityId) ?? []).filter(item => Date.now() - item.at < START_WAIT_MS);
const press = (entityId: string, uri: string, title = '') => {
  const earlier = pressedLately(entityId).filter(item => item.uri !== uri);
  pressed.set(entityId, [...earlier, {uri, title, at: Date.now()}]);
  return earlier;
};
// Spotify may play a copy of the song under another id: the same title and artist is the song.
const playsSong = (entity: HassEntityState | null, song: {uri: string; title: string; artist?: string}) => {
  if (!ownMusic(entity) || entity?.state !== 'playing') return false;
  if (contentOf(entity) === song.uri) return true;
  const {media_title: title, media_artist: artist} = entity.attributes;
  return !!song.title && title === song.title && (!song.artist || !artist || artist === song.artist);
};
const playsOne = (entity: HassEntityState | null, songs: readonly Pressed[]) =>
  songs.some(song => playsSong(entity, song));

// What the room may do before a chosen row plays, and what takes its place.
// - The song that played, an earlier press that lands late, and buffering are on the way.
// - A pause, another login and the radio are somebody's newer wish: the room's real state shows at once.
// - Another song while the call is on its way says nothing: only the answer knows whether the row is played. After the
//   answer it is the truth when it has held (it may be the report of a skip or a song's end just before the jump).
// From pause, music_queue_play first resumes the old song so that it can jump on the live session. That single step
// advances Control's revision. Row 1 reports the resume, but it cannot settle the chosen song. A later pause, new
// command, source, account or track still ends the wish immediately.
// `pausing`: a pause pressed just before the row is still to land. The row is the newer press.
function queueChange(before: HassEntityState | null, item: QueueItem, earlier: readonly Pressed[], pausing: boolean) {
  let revision = revisionOf(before);
  let paused = before?.state === 'paused';
  const same = (entity: HassEntityState) => contentOf(entity) || contentOf(before)
    ? contentOf(entity) === contentOf(before) : entity.attributes.media_title === before?.attributes.media_title;
  let resumed = false;
  return (entity: HassEntityState | null, phase: WishPhase): boolean | 'hold' => {
    if (!entity || (isActive(entity) && (accountOf(entity) === 'other' || sourceOf(entity) === 'radio'))) return true;
    if (playsSong(entity, item)) return !playsSong(before, item);
    if (!isActive(entity)) return phase === 'sending' ? false : 'hold';
    if (entity.state === 'paused' && pausing && same(entity)) {
      [pausing, paused, revision] = [false, true, revisionOf(entity)];
      return false;
    }
    if (entity.state === 'paused') return resumed || !paused || revisionOf(entity) !== revision;
    if (playsOne(entity, earlier)) return false;
    if (!same(entity)) return phase === 'sending' ? false : paused || 'hold';
    if (!paused || revision === null) return false;
    if (revisionOf(entity) !== revision + 1) return true;
    resumed = true;
    return false;
  };
}

export function musicCommands(store: CommandStore = appCommands) {
  watchStarts(store);
  watchMoves(store);
  return {
    source: store.source,
    // Play one queue row: the room's queue jumps to that occurrence (music_queue_play: prepare + commit, never a new
    // start with the queue's songs). The speaker playing that track confirms it, within a start's wait.
    // `following`: the song after it, which tells the same song twice in the queue apart when it is named anew.
    playQueueItem(entityId: string, item: QueueItem, following?: string): number {
      const before = store.source.read(entityId);
      const earlier = press(entityId, item.uri, item.title);
      const play = store.store.getState().wishes[playKey(entityId)];
      const pausing = !!play && inFlight(play) && play.value === 'paused';
      const start = store.store.getState().wishes[START_KEY];
      return store.send({
        key: queueKeyOf(entityId),
        entityId,
        value: item.id,
        replaces: [skipKey(entityId), playKey(entityId), ...(start?.entityId === entityId ? [START_KEY] : [])],
        confirm: entity => playsSong(entity, item) &&
          (contentOf(entity) === item.uri || contentOf(entity) !== contentOf(before)),
        call: () => bridgeCall({domain: 'podvoice', service: 'music_queue_play', returnResponse: true,
          data: {entity_id: entityId, option_id: item.id, uri: item.uri, ...(following ? {following} : {})}},
          store.source),
        timeoutMs: START_WAIT_MS,
        endsOnChange: queueChange(before, item, earlier, pausing),
      });
    },
    // Move the music from one room to another; the destination playing it confirms it.
    move(from: string, to: string) {
      const before = contentOf(store.source.read(from));
      following = to;
      store.send({
        key: MOVE_KEY,
        replaces: [queueKeyOf(from), queueKeyOf(to)],
        entityId: to,
        alsoObserve: from,
        value: to,
        // The song may change on the way (it ended, or Next): playing there while the old room is quiet is the move too.
        confirm: entity => ownMusic(entity) && (
          (typeof before === 'string' && before.length > 0 && contentOf(entity) === before) ||
          (entity?.state === 'playing' && store.source.read(from)?.state === 'idle')),
        observed: () => store.source.read(to),
        call: () => bridgeCall({domain: 'podvoice', service: 'music_move', returnResponse: true,
          data: {entity_id: from, target_entity_id: to}}, store.source),
        timeoutMs: 15_000,
      });
    },
    // Start Spotify content in a room (PodConnect's play_media selects the room, then plays). A track is confirmed
    // when the speaker plays it; a playlist when the speaker plays a track that started after the tap.
    // A song with `list` starts its playlist or album at that song and goes on from there; a PodConnect that does not
    // know the field plays the song alone.
    // `followedId`: the song somebody left here with (followed.ts) goes on, always on the household's own profile.
    start(entityId: string, uri: string, kind: 'music' | 'playlist' = 'music', resumeId?: string, list?: string,
      followedId?: string) {
      if (resumeId !== undefined) {
        // A row may have gone stale between paint and tap. Never redirect it or start the URI from zero.
        const offer = interruptedTrack(store.source.read(entityId));
        if (!store.source.connected() || offer?.id !== resumeId || offer.uri !== uri ||
          useSpeakers.getState().pending) return null;
      }
      if (followedId !== undefined && (!store.source.connected() ||
        followedMusic(store.source.read(entityId))?.id !== followedId)) return null;
      const content = resumeId ? `podconnect:resume:${resumeId}`
        : followedId ? `podconnect:followed:${followedId}` : uri;
      consumeDestination();
      const before = store.source.read(entityId);
      const prior = store.store.getState().wishes[START_KEY];
      const previous = prior?.entityId === entityId && !isNotice(prior.phase) &&
        typeof prior.value === 'string' && prior.value !== uri ? prior.value : null;
      const at = Date.now();
      const whose = profilesOf(before);
      // A song that goes on where it was interrupted stays on the login that plays.
      const login = !resumeId && whose && (whose.chosen.id !== whose.playing?.id || !whose.chosen.home)
        ? whose.chosen.id : null;
      // The very song that plays, chosen on another profile: it has started when it plays there, or on Standard.
      const same = login && login !== whose?.playing?.id && playsNow(before, uri);
      const jumps = press(entityId, uri).filter(item => item.uri !== previous);
      return store.send({
        key: START_KEY,
        replaces: [queueKeyOf(entityId)],
        entityId,
        value: uri,
        confirm: entity => kind !== 'music' ? startedSince(entity, contentOf(before), at)
          : playsNow(entity, uri) && (!same || loggedIn(entity, before, login)),
        call: () => callService({domain: 'media_player', service: 'play_media', entityId,
          data: {media_content_id: content, media_content_type: kind,
            ...(list ? {extra: {context_uri: list}} : {})}}, store.source),
        timeoutMs: START_WAIT_MS,
        endsOnChange: kind === 'music' || login ? trackChange(before, previous, login, jumps) : true,
      });
    },
  };
}

export const music = musicCommands();

// ---- The speaker picker's lifecycle ----------------------------------------------------------------------------

export interface QueuedChoice {
  to: string;
  at: number;
  // Made while the player showed the room's last report: waits for the room's own state.
  warmup: boolean;
}

// What a tap started, shown in the player at once (the old wall page's pending player, live-music-selection-view.js
// pendingPlayer): the chosen item's cover, title and artist with a loading mark, until the speaker plays it.
export interface StartItem {
  resumeId?: string;
  /** PodConnect's offer to go on with the song somebody left here with. */
  followedId?: string;
  uri: string;
  kind: 'music' | 'playlist';
  /** The playlist or album the song was chosen in: the music goes on through it. */
  list?: string;
  title: string;
  artist: string;
  artwork: string | null;
}
export interface PendingStart extends StartItem {
  // The wish it belongs to (START_KEY, or a queue row's key) and its sequence: a newer tap replaces it.
  key: string;
  seq: number;
  to: string;
  // Where the tap came from (a Find musik shelf, the activity results, the idle player, the queue).
  source: string;
  // Whose Spotify it was tapped for. Absent where there is nothing to choose between.
  profile?: string;
}
// A start without confirmation. Only an explicit refusal marks the speaker as failed. »gave_way« is no failure: the
// start plays, on Standard instead of the profile it was for.
export interface StartFailure {
  // The wish that failed (START_KEY, or a queue row's key).
  key: string;
  to: string;
  name: string;
  source: string;
  outcome: FailedOutcome | 'gave_way';
  seq: number;
  // HA's reason for refusing it, in short Danish ('' when it gave none or the outcome is unknown).
  reason: string;
}

interface Speakers {
  // Where the next start goes (a speaker chosen in »Afspil på« this session). Null: the screen's room's speaker.
  nextDestination: string | null;
  // Observed output on this session, never a persisted room preference.
  following: string | null;
  queued: QueuedChoice | null;
  pending: PendingStart | null;
  failed: StartFailure | null;
  // Speakers whose last start failed this session (»Blev afvist · Prøv igen« on their row).
  failedSpeakers: readonly string[];
  // The cover a confirmed track was tapped with: kept while that speaker plays that track, so the hand-over from the
  // pending item to the speaker's own state shows the same picture (HA's proxy URL for the same art is another URL).
  handover: {to: string; uri: string; artwork: string} | null;
}

export const SELECTED_IDLE_MS = 10 * 60_000;
// The chosen speaker survives a reload of the page (a new version, the night's upkeep), for as long as the 10-minute
// rule would keep it: a pause right after a reload never hands the player back to the wall's room (owner, 30 Nov).
// It is the one source of both the speaker the player shows and where a start goes (useRoomPlayer), so after a reload
// they are the same speaker; an older choice (e.g. Karla's room this morning) is gone and the wall's room is shown.
export const SELECTED_KEY = 'podview.selectedSpeaker';
function savedSpeaker() {
  try {
    const raw = globalThis.localStorage.getItem(SELECTED_KEY);
    const saved = raw ? (JSON.parse(raw) as {to?: unknown; at?: unknown; playing?: unknown}) : null;
    return saved && typeof saved.to === 'string' && typeof saved.at === 'number' &&
      Number.isFinite(saved.at) && saved.at <= Date.now()
      ? {to: saved.to, at: saved.at, playing: saved.playing === true} : null;
  } catch {
    return null;
  }
}
export function storedSelection(): string | null {
  const saved = savedSpeaker();
  return saved && Date.now() - saved.at < SELECTED_IDLE_MS ? saved.to : null;
}

export const useSpeakers = create<Speakers>(() => ({following: null, nextDestination: storedSelection(), queued: null, pending: null,
  failed: null, failedSpeakers: [], handover: null}));

// »Afspil på« picks the player's speaker (owner rule, 13 Nov: the player owns the speaker choice; the last tap wins).
// The choice stays: starts go there and the player shows that speaker, whatever plays on it (Spotify or radio,
// playing, paused or stopped). Once nothing has played on it for SELECTED_IDLE_MS the player goes back to the
// wall's own room (RoomPlayer's reset), so a pause in a child's room never lingers on the wall for long.
export function chooseDestination(to: string | null) {
  following = null;
  useSpeakers.setState({nextDestination: to, following: null});
  saveDestination(to);
}

function saveDestination(to: string | null, playing = false) {
  try {
    if (to) globalThis.localStorage.setItem(SELECTED_KEY, JSON.stringify({to, at: Date.now(), playing}));
    else globalThis.localStorage.removeItem(SELECTED_KEY);
  } catch {
    // Without storage the choice lives until the page reloads.
  }
}

// A reload must measure silence, not the age of the tap. Refresh only an explicit selection while that
// speaker is playing. A disconnected client or an incomplete catalogue cannot establish ten quiet minutes.
export function watchSpeakerSelection(to: string, state: string, confirmed: () => boolean): () => void {
  const current = () => useSpeakers.getState().nextDestination === to && confirmed();
  const remember = () => {
    if (current() && savedSpeaker()?.to === to) saveDestination(to, true);
  };
  if (enginePlaying(state)) {
    remember();
    const interval = setInterval(remember, 60_000);
    return () => { clearInterval(interval); };
  }
  if (!['idle', 'paused', 'off', 'standby'].includes(state)) return () => undefined;
  const saved = savedSpeaker();
  const same = saved?.to === to;
  if (same && saved.playing && current()) saveDestination(to);
  const elapsed = same && !saved.playing ? Date.now() - saved.at : 0;
  const timer = setTimeout(() => {
    if (!current()) return;
    if (savedSpeaker()?.to === to) saveDestination(null);
    useSpeakers.setState({nextDestination: null});
  }, Math.max(0, SELECTED_IDLE_MS - elapsed));
  return () => { clearTimeout(timer); };
}

// The player follows a move once the music plays on the new speaker (owner's rule H1: the song and the room stay
// while the move is on its way; a move that fails leaves everything as it was). Any newer choice ends the following.
function watchMoves(store: CommandStore) {
  if (movesWatched.has(store)) return;
  movesWatched.add(store);
  store.store.subscribe((state, before) => {
    const moved = state.outcomes[MOVE_KEY];
    if (moved === before.outcomes[MOVE_KEY] || moved?.as !== 'confirmed' || moved.value !== following) return;
    chooseDestination(following);
  });
}

// The speaker a move is taking the music to, while it is on its way.
export const movingTo = (wish: Wish | undefined): string | null =>
  inFlight(wish) ? wish.value as string : null;

// A start was sent: the chosen speaker stays the player's (kept for the existing callers; nothing to spend).
export function consumeDestination() {
  // The choice is the player's speaker, not a one-shot: a start never moves the player away from it.
}

// How long a failed start's notice stands, unless a new tap comes first.
export const START_FAILED_MS = 20_000;
// How long the wall says why a start plays on Standard.
export const GAVE_WAY_MS = 6000;

function endNotice(failed: StartFailure, after: number) {
  setTimeout(() => {
    if (useSpeakers.getState().failed === failed) useSpeakers.setState({failed: null});
  }, after);
}

// The pending item follows its wish: confirmed (the wish ends) it gives way to the speaker's own state; refused or
// unknown it goes too and the start's notice is shown. The speaker the player shows never changes by it.
function watchStarts(store: CommandStore) {
  if (watched.has(store)) return;
  watched.add(store);
  store.store.subscribe(state => {
    const {pending, failed: previous} = useSpeakers.getState();
    // A newer report from HA or expiry ends the command owner's uncertainty notice.
    if (previous?.outcome === 'unknown' && state.wishes[previous.key]?.seq !== previous.seq) {
      useSpeakers.setState({failed: null});
    }
    if (!pending) return;
    const wish = state.wishes[pending.key];
    if (wish?.seq === pending.seq && (wish.phase === 'sending' || wish.phase === 'awaiting')) return;
    if (wish?.seq === pending.seq && isNotice(wish.phase)) {
      if (pending.source === 'queue' && queueRows.get(pending.to)?.has(pending.uri)) {
        useSpeakers.setState({pending: null});
        return;
      }
      const outcome = wish.phase;
      const entity = store.source.read(pending.to);
      const name = typeof entity?.attributes.friendly_name === 'string' && entity.attributes.friendly_name
        ? entity.attributes.friendly_name : pending.to;
      const reason = outcome === 'rejected' && wish.reason !== 'rejected' ? wish.reason : '';
      const failed: StartFailure = {key: pending.key, to: pending.to, name, source: pending.source, outcome,
        seq: pending.seq, reason};
      useSpeakers.setState(current => ({
        pending: null,
        failed,
        // A queue row that was refused says nothing about the speaker: it plays on.
        ...(outcome === 'rejected' && pending.source !== 'queue' ? {
          failedSpeakers: [...current.failedSpeakers.filter(id => id !== pending.to), pending.to]} : {}),
      }));
      if (outcome !== 'unknown') endNotice(failed, START_FAILED_MS);
      return;
    }
    // Confirmed (the wish ended): the speaker's own state takes over, with the tapped cover for the same track.
    if (!wish) {
      useSpeakers.setState({pending: null, handover: pending.kind === 'music' && pending.artwork
        ? {to: pending.to, uri: pending.uri, artwork: pending.artwork} : null});
      const entity = store.source.read(pending.to);
      const why = pending.resumeId || entity?.state !== 'playing' ? null : gaveWay(entity, pending.profile);
      if (why) {
        const asked = profilesOf(entity)?.profiles.find(row => row.id === pending.profile);
        const failed: StartFailure = {key: pending.key, to: pending.to, name: '', source: pending.source,
          outcome: 'gave_way', seq: pending.seq, reason: asked?.state === 'needs_login' ? loginText(asked.name)
            : profileReason(why, asked?.name ?? '')};
        useSpeakers.setState({failed});
        endNotice(failed, GAVE_WAY_MS);
      }
      return;
    }
    // Replaced by a newer tap on the same control (it sets its own pending item).
    useSpeakers.setState({pending: null});
  });
}

const homeOf = (entity: HassEntityState | null) => profilesOf(entity)?.profiles.find(row => row.home)?.id;

const playsForAnother = (entity: HassEntityState | null) => {
  const whose = profilesOf(entity);
  return !!whose?.playing && whose.playing.id !== whose.chosen.id;
};

// One tap on an item: the start is sent and the player shows the item at once (last tap wins).
export function startMusic(to: string | null, item: StartItem, source: string, commands = music) {
  if (!to) return;
  // The same song again while it starts, or while it plays, is a double tap: it never starts from the beginning.
  // Chosen on another profile than the one it plays on, it is a new start there.
  const {pending} = useSpeakers.getState();
  if (pending ? pending.key === START_KEY && pending.to === to && pending.uri === item.uri
    : item.kind === 'music' && playsNow(commands.source.read(to), item.uri) &&
      !playsForAnother(commands.source.read(to))) return;
  const profile = item.followedId ? homeOf(commands.source.read(to)) : chosenAt(commands.source.read(to));
  const seq = commands.start(to, item.uri, item.kind, item.resumeId, item.list, item.followedId);
  if (seq === null) return;
  useSpeakers.setState(current => ({
    pending: {...item, key: START_KEY, seq, to, source, ...(profile ? {profile} : {})},
    failed: null,
    handover: null,
    failedSpeakers: current.failedSpeakers.filter(id => id !== to),
  }));
}

// A queue row: the player shows the row at once, as a start does.
// The songs on the rows shown now, per room (music-queue.tsx). A row that was pressed says itself what became of it;
// when it is not on the screen any more, the player does.
export const queueRows = new Map<string, ReadonlySet<string>>();
export function playQueueRow(entityId: string, item: QueueItem, following?: string, commands = music) {
  const seq = commands.playQueueItem(entityId, item, following);
  // A row whose song has no name yet is not shown in the player (no placeholder title): the player keeps the song
  // it shows until the speaker plays the chosen one, and the row itself says »Starter…«.
  if (!item.title) return;
  useSpeakers.setState({
    pending: {uri: item.uri, kind: 'music', title: item.title, artist: item.artist, artwork: item.artwork ?? null,
      key: queueKeyOf(entityId), seq, to: entityId, source: 'queue'},
    failed: null,
    handover: null,
  });
}

export const QUEUED_MS = 30_000;

export interface PickerContext {
  // The player whose music a choice moves (the full player's speaker).
  from: string | null;
  // HA's state for it now, and whether the page shows its last report instead (warm-up).
  entity: HassEntityState | null;
  lastKnownActive: boolean;
  // A start (Find musik, radio) is on its way.
  starting: boolean;
  now?: number;
}

export function speakerPicker(store: CommandStore = appCommands, commands = musicCommands(store)) {
  const warmingUp = (context: PickerContext) =>
    context.lastKnownActive && (!context.entity || UNAVAILABLE.has(context.entity.state));

  // One explicit choice, made once: a move of the music, the next start's destination, or queued for later.
  const choose = (to: string, context: PickerContext) => {
    const now = context.now ?? Date.now();
    if (warmingUp(context)) {
      useSpeakers.setState({queued: {to, at: now, warmup: true}});
      return 'queued' as const;
    }
    if (context.starting) {
      useSpeakers.setState({queued: {to, at: now, warmup: false}});
      return 'queued' as const;
    }
    useSpeakers.setState(current => ({queued: null, failed: null,
      failedSpeakers: current.failedSpeakers.filter(id => id !== to)}));
    // A tap on the output already playing the account is selection, never a handover
    // from a stale/paused origin. Re-read at the tap, including deferred choices.
    if (sharedSpotify(store.source.read(to))) {
      chooseDestination(to);
      return 'here' as const;
    }
    if (context.from && context.from !== to && ownMusic(context.entity)) {
      commands.move(context.from, to);
      return 'move' as const;
    }
    if (context.from === to && ownMusic(context.entity)) {
      // The music already plays here: nothing to send.
      return 'here' as const;
    }
    chooseDestination(to);
    return 'destination' as const;
  };

  // A queued choice runs once: after the warm-up when the room's own state is back, after a start when it settled
  // (within 30 s). Called whenever the context changes.
  const runQueued = (context: PickerContext) => {
    const queued = useSpeakers.getState().queued;
    if (!queued) return null;
    const now = context.now ?? Date.now();
    // Every queued choice expires: one made during a warm-up that never ends is dropped, never made much later.
    if (now - queued.at > QUEUED_MS) {
      useSpeakers.setState({queued: null});
      return null;
    }
    if (queued.warmup) {
      if (warmingUp(context)) return null;
      useSpeakers.setState({queued: null});
      return choose(queued.to, {...context, lastKnownActive: false, starting: false});
    }
    if (context.starting) return null;
    useSpeakers.setState({queued: null});
    return choose(queued.to, context);
  };

  return {choose, runQueued};
}

export const speakers = speakerPicker();

// The cover to show for a speaker's track: the tapped cover while it plays the track it was tapped for.
export function handoverCover(handover: Speakers['handover'], entity: HassEntityState | null,
  fallback: string | null): string | null {
  return handover && entity?.entity_id === handover.to && contentOf(entity) === handover.uri ? handover.artwork
    : fallback;
}

export function resetSpeakers() {
  visits.clear();
  pressed.clear();
  chooseDestination(null);
  useSpeakers.setState({nextDestination: null, queued: null, pending: null, failed: null, failedSpeakers: [],
    handover: null});
}

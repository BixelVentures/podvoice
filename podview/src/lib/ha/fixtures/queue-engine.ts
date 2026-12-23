// One room's music engine as it behaves on the wall (PodConnect Control, the manager and the Spotify engine), slow and
// out of step on purpose: an order given now is heard later, the room's state reports it later still, and the queue
// may be read before it has moved. Every occurrence is named anew at every read, as PodConnect does.
import type {FakeHass} from '../ha-fixture';

/** `queued`: added by the family (»Sat i kø«). */
export interface EngineTrack {title: string; artist: string; uri: string; origin?: 'queued'}

export const ENGINE_TRACKS: EngineTrack[] = ['Holocene', 'Re: Stacks', 'Skinny Love', 'Flume', 'Hey, Ma', 'Perth',
  'Calgary', 'Towers', 'Jumpman', 'Wash.', 'Michicant', 'Beth/Rest', 'Creature Fear', 'Team', 'For Emma', 'Blindsided']
  .map((title, index) => ({title, artist: 'Bon Iver', uri: `spotify:track:${String(index).padStart(22, 'E')}`}));

export const ENGINE_DEFAULTS = {
  /** From an accepted order to the state that shows it. */
  landMs: 400,
  /** One queue read; a function makes answers come out of order. */
  readMs: 150 as number | ((read: number) => number),
  /** The first reads after a move still have the queue before it. */
  lagReads: 0,
  /** The jump's own call. */
  playMs: 120,
  /** After a jump PodConnect offers no new one for this long; the bridge waits (music_bridge.py). */
  closedMs: 0,
  /** How long the bridge waits for an offer before it says `read_only`. */
  budgetMs: 12_000,
  /** Next's and previous' own call. */
  skipMs: 200,
  /** PodConnect tells with the room's state that its queue changed (podconnect_queue). An older one does not. */
  marks: false,
};

export function installQueueEngine(fake: FakeHass, room: string, tracks: readonly EngineTrack[] = ENGINE_TRACKS,
  options: Partial<typeof ENGINE_DEFAULTS> = {}) {
  const timing = {...ENGINE_DEFAULTS, ...options};
  const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
  let names = 0, reads = 0, lag = 0, presses = 0, closedUntil = 0;
  let list = [...tracks], at = 0, mark = 0;
  let before = {list, at};
  const report = (song: EngineTrack) => {
    fake.patch(room, 'playing', {media_title: song.title, media_artist: song.artist, media_content_id: song.uri,
      podconnect_source: 'spotify', podconnect_account: 'own',
      ...(timing.marks ? {podconnect_queue: `q${String(mark += 1)}`} : {})});
  };
  const engine = {
    timing,
    /** What the engine really plays, in order (the first one too): what the family hears. */
    heard: [list[0]?.title ?? ''],
    /** The jumps that were committed. */
    jumps: [] as string[],
    now: () => list[at],
    upcoming: () => list.slice(at + 1),
    /** The next jump is refused with this reason. */
    refuse: null as string | null,
    /** The engine moves (also from a phone or a song's end) and the room says so `after` ms later. */
    moveTo(next: number, after = timing.landMs) {
      before = {list, at};
      at = Math.max(0, Math.min(list.length - 1, next));
      lag = timing.lagReads;
      const song = list[at];
      if (!song) return;
      engine.heard.push(song.title);
      setTimeout(() => { report(song); }, after);
    },
    /** Somebody adds a song from a phone: the song that plays goes on. */
    add(track: EngineTrack) {
      list = [...list.slice(0, at + 1), {...track, origin: 'queued'}, ...list.slice(at + 1)];
      const song = list[at];
      if (song) report(song);
    },
    /** Other music in the room: another list, from a phone. */
    replace(next: readonly EngineTrack[]) {
      list = [...next];
      engine.moveTo(0);
    },
  };
  const answer = (response: Record<string, unknown>) => ({response});
  // The bridge finds a row that was named anew by its song, and by the song after it.
  const occurrence = (uri: unknown, following: unknown) => {
    const rows = engine.upcoming();
    const exact = rows.findIndex((row, index) => row.uri === uri && rows[index + 1]?.uri === following);
    const index = exact >= 0 ? exact : rows.findIndex(row => row.uri === uri);
    // A row the last jump passed over can still be chosen.
    return index < 0 ? list.findIndex((row, place) => place > before.at && place < at && row.uri === uri)
      : at + 1 + index;
  };

  const other = fake.handlerOf('podvoice.music_queue');
  fake.handle('podvoice.music_queue', async (data, entityId, returnResponse) => {
    if (data.entity_id !== room) return other?.(data, entityId, returnResponse);
    reads += 1;
    const late = lag > 0;
    if (late) lag -= 1;
    const from = late ? before : {list, at};
    const items = from.list.slice(from.at + 1).map((row, index) => ({...row, artwork: null, order: index + 1,
      id: String(names += 1).padStart(24, '0')}));
    await wait(typeof timing.readMs === 'function' ? timing.readMs(reads) : timing.readMs);
    return answer({ok: true, status: items.length ? 'ready' : 'empty', items, selectable: true});
  });
  fake.handle('podvoice.music_queue_play', async data => {
    const mine = presses += 1;
    const deadline = Date.now() + timing.budgetMs;
    await wait(timing.playMs);
    while (Date.now() < closedUntil && mine === presses) {
      if (Date.now() >= deadline) return answer({ok: false, outcome: 'rejected', reason: 'read_only'});
      await wait(20);
    }
    if (mine !== presses) return answer({ok: false, outcome: 'rejected', reason: 'superseded'});
    const reason = engine.refuse;
    engine.refuse = null;
    if (reason) return answer({ok: false, outcome: 'rejected', reason});
    const index = occurrence(data.uri, data.following);
    if (index < 0) {
      return answer(engine.now()?.uri === data.uri ? {ok: true, outcome: 'accepted'}
        : {ok: false, outcome: 'rejected', reason: 'queue_changed'});
    }
    engine.jumps.push(list[index]?.title ?? '');
    closedUntil = Date.now() + timing.closedMs;
    // The added songs that were jumped over still come, right after the chosen one.
    const chosen = list.slice(index, index + 1), jumped = list.slice(at + 1, index);
    const earlier = [...list.slice(0, Math.min(at + 1, index)), ...jumped.filter(row => !row.origin)];
    const kept = {list, at};
    list = [...earlier, ...chosen, ...jumped.filter(row => row.origin), ...list.slice(index + 1)];
    engine.moveTo(earlier.length);
    before = kept;
    return answer({ok: true, outcome: 'accepted'});
  });
  for (const [service, step] of [['media_next_track', 1], ['media_previous_track', -1]] as const) {
    fake.handle(`media_player.${service}`, async () => {
      presses += 1;
      engine.moveTo(at + step);
      await wait(timing.skipMs);
      return {context: {id: service}};
    });
  }
  const song = list[0];
  if (song) report(song);
  return engine;
}

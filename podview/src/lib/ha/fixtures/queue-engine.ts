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
  /** PodConnect tells what was heard before (`played`), names each row once, and »previous« is the last song heard.
   * Such a one also tells when its queue changed (`marks`), and it has moved by then: no read is late. */
  history: false,
};

export function installQueueEngine(fake: FakeHass, room: string, tracks: readonly EngineTrack[] = ENGINE_TRACKS,
  options: Partial<typeof ENGINE_DEFAULTS> = {}) {
  const timing = {...ENGINE_DEFAULTS, ...options, ...(options.history ? {marks: true, lagReads: 0} : {})};
  const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
  let names = 0, reads = 0, lag = 0, presses = 0, closedUntil = 0;
  // The same song twice is two rows.
  let list = tracks.map(track => ({...track})), at = 0, mark = 0;
  let past: EngineTrack[] = [];
  let before = {list, at, past};
  const ids = new WeakMap<EngineTrack, string>();
  const idOf = (row: EngineTrack) => {
    const known = timing.history ? ids.get(row) : undefined;
    const id = known ?? String(names += 1).padStart(24, '0');
    ids.set(row, id);
    return id;
  };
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
    /** The songs really heard before this one, oldest first. */
    past: () => past,
    /** The next jump is refused with this reason. */
    refuse: null as string | null,
    /** The engine moves (also from a phone or a song's end) and the room says so `after` ms later. */
    moveTo(next: number, after = timing.landMs, heard?: EngineTrack[]) {
      before = {list, at, past};
      const ended = list[at];
      past = heard ?? (ended && next !== at ? [...past, ended] : past);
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
      const ended = list[at];
      list = next.map(track => ({...track}));
      engine.moveTo(0, timing.landMs, ended ? [...past, ended] : past);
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
    const from = late ? before : {list, at, past};
    const named = (row: EngineTrack, index: number) => ({...row, artwork: null, order: index + 1, id: idOf(row)});
    const items = from.list.slice(from.at + 1).map(named);
    const played = from.past.slice(-20).map(named);
    await wait(typeof timing.readMs === 'function' ? timing.readMs(reads) : timing.readMs);
    return answer({ok: true, status: items.length ? 'ready' : 'empty', items, selectable: true,
      ...(timing.history ? {played} : {})});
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
    // A song that was heard: it plays, the added songs that wait come after it, then the list from there.
    const again = timing.history ? past.findIndex(row => ids.get(row) === data.option_id) : -1;
    const song = past[again];
    if (song && list.includes(song)) {
      engine.jumps.push(song.title);
      const kept = {list, at, past};
      const added = list.slice(at + 1).filter(row => row.origin);
      const rest = list.filter(row => !added.includes(row));
      const place = rest.indexOf(song);
      list = [...rest.slice(0, place + 1), ...added, ...rest.slice(place + 1)];
      engine.moveTo(place, timing.landMs, past.slice(0, again));
      before = kept;
      return answer({ok: true, outcome: 'accepted'});
    }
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
    const kept = {list, at, past}, ended = list[at];
    list = [...earlier, ...chosen, ...jumped.filter(row => row.origin), ...list.slice(index + 1)];
    engine.moveTo(earlier.length, timing.landMs, ended ? [...past, ended] : past);
    before = kept;
    return answer({ok: true, outcome: 'accepted'});
  });
  for (const [service, step] of [['media_next_track', 1], ['media_previous_track', -1]] as const) {
    fake.handle(`media_player.${service}`, async () => {
      presses += 1;
      const last = past.at(-1);
      if (step < 0 && timing.history) {
        if (last) engine.moveTo(list.indexOf(last), timing.landMs, past.slice(0, -1));
      } else engine.moveTo(at + step);
      await wait(timing.skipMs);
      return {context: {id: service}};
    });
  }
  const song = list[0];
  if (song) report(song);
  return engine;
}

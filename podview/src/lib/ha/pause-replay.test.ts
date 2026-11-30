// The pause key replayed against what HA Green really showed (30 Nov 08:08, the 2.1.77 Green check »lyd: pause«):
// media_player.kokkenalrum_homepod's recorded states, titles and times around the tap, with the attributes PodConnect
// Control publishes for that sequence (its live attributes, its position anchor, and its command revision). After a
// pause tap the key shows Afspil until the speaker produced a state after the command, whatever the wall's clock says.
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createQueryClient} from '../query/client';
import {CONTRADICT_MS, createCommandStore} from './commands';
import {createFakeHass} from './ha-fixture';
import {enginePlaying, mediaCommands, playKey, wishedPlay} from './media';
import {createHaTransport} from './transport';

const ENTITY = 'media_player.kokkenalrum';
// The entity's live attributes on Green (30 Nov, read with green.mjs; the picture left out).
const GREEN = {volume_level: 0.08, media_content_type: 'music', podconnect_source: 'spotify',
  podconnect_account: 'own', friendly_name: 'Køkkenalrum HomePod', supported_features: 16951};
const SO_EASY = {media_title: 'So Easy (To Fall In Love)', media_content_id: 'spotify:track:' + 'S'.repeat(22)};
const THE_DAY = {media_title: 'This Is the Day', media_artist: 'Mamas Gun', media_duration: 282,
  media_content_id: 'spotify:track:' + 'T'.repeat(22)};

// One report as HA showed it: when (ms from the tap, on Green's clock), the state, the track, when the engine's
// position anchor was read (ms from the tap) and Control's revision (counted from R).
interface Report {at: number; state: string; track: Record<string, unknown>; anchor: number; revision?: number}
const R = 1_764_486_000_000;
// History 07:08:12.676 playing So Easy, 07:08:16.110 This Is the Day (the queue jump), the tap, 07:08:16.669 paused.
// Between them, the read that was on its way when Speakers answered the pause lands first (Control serialises its
// refreshes: the command's own read follows it), still playing This Is the Day.
const RECORDED: Report[] = [
  {at: -3874, state: 'playing', track: SO_EASY, anchor: -3874, revision: R},
  {at: -440, state: 'playing', track: THE_DAY, anchor: -440, revision: R + 1},
  {at: 60, state: 'playing', track: THE_DAY, anchor: -440, revision: R + 1},
  {at: 119, state: 'paused', track: THE_DAY, anchor: 119, revision: R + 2},
];

function setup() {
  const client = createQueryClient();
  const transport = createHaTransport(client);
  const fake = createFakeHass({confirmMs: 100, onChange: hass => {
    transport.setHass(hass);
  }});
  transport.setHass(fake.hass);
  const store = createCommandStore(transport);
  return {fake, store, transport};
}

// The key as the player draws it (Music.tsx useControls): the standing wish, else the speaker's state.
function keyOf(store: ReturnType<typeof setup>['store'], state: string | undefined) {
  const wished = wishedPlay(store.store.getState().wishes[playKey(ENTITY)]);
  return enginePlaying(wished ?? state) ? 'Pause' : 'Afspil';
}

async function replay(reports: Report[], {skewMs = 0, revisions = true} = {}) {
  const {fake, store, transport} = setup();
  const tap = Date.now();
  // Green's clock is the wall's plus skewMs.
  const green = (ms: number) => new Date(tap + ms + skewMs).toISOString();
  const show = (report: Report) => {
    fake.patch(ENTITY, report.state, {...GREEN, ...report.track, media_position: 0,
      media_position_updated_at: green(report.anchor),
      ...(revisions && report.revision !== undefined ? {podconnect_revision: report.revision} : {})});
  };
  const before = reports.filter(report => report.at < 0);
  const after = reports.filter(report => report.at >= 0);
  for (const report of before) show(report);
  expect(keyOf(store, transport.read(ENTITY)?.state)).toBe('Pause');
  // HA answers the call; the speaker's own reports carry the effect (Control writes no state of its own).
  fake.mode = 'silent';
  mediaCommands(store).playPause(ENTITY, false);
  const shown = [keyOf(store, transport.read(ENTITY)?.state)];
  let now = 0;
  for (const report of after) {
    await vi.advanceTimersByTimeAsync(report.at - now);
    now = report.at;
    show(report);
    shown.push(keyOf(store, transport.read(ENTITY)?.state));
  }
  return {shown, store, fake, transport, advance: async (ms: number) => vi.advanceTimersByTimeAsync(ms)};
}

describe('pause key, replayed from Green', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const skewMs of [0, -10_000, 10_000]) {
    it(`shows Afspil from the tap and ends on the paused state the command produced (clocks ${String(skewMs)} ms)`,
      async () => {
        const {shown, store} = await replay(RECORDED, {skewMs});
        expect(new Set(shown)).toEqual(new Set(['Afspil']));
        // Ended by the speaker's own paused (revision R + 2), not by a timeout: the key is the speaker's now.
        expect(store.store.getState().wishes[playKey(ENTITY)]).toBeUndefined();
      });
  }

  it('a playing read produced before the command never flips the key back, even past CONTRADICT_MS', async () => {
    // The same morning, but the paused read is slow: only reads begun before Speakers answered arrive for 4 s.
    const slow: Report[] = [...RECORDED.slice(0, 2),
      {at: 60, state: 'playing', track: THE_DAY, anchor: -440, revision: R + 1},
      {at: 2060, state: 'playing', track: THE_DAY, anchor: -440, revision: R + 1},
      {at: 4060, state: 'paused', track: THE_DAY, anchor: 4060, revision: R + 2}];
    for (const skewMs of [0, 10_000]) {
      const {shown, store} = await replay(slow, {skewMs});
      expect(new Set(shown)).toEqual(new Set(['Afspil']));
      expect(store.store.getState().wishes[playKey(ENTITY)]).toBeUndefined();
    }
  });

  it('someone resuming after the pause ended (a later command) is shown as it is', async () => {
    const {store, fake, transport, advance} = await replay(RECORDED);
    expect(keyOf(store, transport.read(ENTITY)?.state)).toBe('Afspil');
    fake.patch(ENTITY, 'playing', {podconnect_revision: R + 3});
    expect(keyOf(store, transport.read(ENTITY)?.state)).toBe('Pause');
    await advance(CONTRADICT_MS);
    expect(keyOf(store, transport.read(ENTITY)?.state)).toBe('Pause');
  });

  it('an older Control without the revision still holds the wish on the anchor time', async () => {
    const {shown, store} = await replay(RECORDED, {revisions: false});
    expect(new Set(shown)).toEqual(new Set(['Afspil']));
    expect(store.store.getState().wishes[playKey(ENTITY)]).toBeUndefined();
  });
});

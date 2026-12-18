import {afterEach, assert, beforeEach, describe, expect, it, vi} from 'vitest';
import {createQueryClient} from '../query/client';
import {CONTRADICT_MS, createCommandStore} from './commands';
import {FAKE_TRACKS} from './fixtures/music';
import {createFakeHass} from './ha-fixture';
import {installLastKnown, lastKnownPlayers, mediaCommands, playKey, wishedPlay} from './media';
import {musicCommands, queueKeyOf, START_KEY, START_WAIT_MS, startMusic, useSpeakers} from './podconnect';
import {createHaTransport} from './transport';

describe('PodConnect playback confirmation', () => {
  const room = 'media_player.kokkenalrum';
  const [track] = FAKE_TRACKS;
  assert.isDefined(track);
  const uri = track.uri;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const transport = createHaTransport(createQueryClient());
    const fake = createFakeHass({onChange: hass => {
      transport.setHass(hass);
    }});
    fake.mode = 'silent';
    fake.patch(room, 'paused', {media_content_id: uri, podconnect_revision: 10});
    const commands = createCommandStore(transport);
    return {fake, commands, wish: (key: string) => commands.store.getState().wishes[key]};
  }

  it('keeps Pause available during buffering and waits for playing', async () => {
    const {fake, commands, wish} = setup();
    mediaCommands(commands).playPause(room, true);
    await vi.advanceTimersByTimeAsync(0);
    fake.patch(room, 'buffering', {podconnect_revision: 11});
    await vi.advanceTimersByTimeAsync(CONTRADICT_MS + 1);
    expect(wish(playKey(room))?.phase).toBe('awaiting');
    expect(wishedPlay(wish(playKey(room)))).toBe('playing');
    fake.patch(room, 'playing', {podconnect_revision: 11});
    expect(wish(playKey(room))).toBeUndefined();
    expect(fake.calls.map(call => call.service)).toEqual(['media_play']);
  });

  it('sends an explicit Pause during startup once and ignores the earlier play report', async () => {
    const {fake, commands, wish} = setup();
    const media = mediaCommands(commands);
    media.playPause(room, true);
    fake.patch(room, 'buffering', {podconnect_revision: 11});
    media.playPause(room, false);
    await vi.advanceTimersByTimeAsync(0);
    fake.patch(room, 'playing', {podconnect_revision: 11});
    expect(wishedPlay(wish(playKey(room)))).toBe('paused');
    fake.patch(room, 'paused', {podconnect_revision: 12});
    expect(wish(playKey(room))).toBeUndefined();
    expect(fake.calls.map(call => call.service)).toEqual(['media_play', 'media_pause']);
  });

  it('does not confirm a selected track from its old paused state or while it buffers', async () => {
    const {fake, commands, wish} = setup();
    musicCommands(commands).start(room, uri);
    await vi.advanceTimersByTimeAsync(0);
    expect(wish(START_KEY)?.phase).toBe('awaiting');
    fake.patch(room, 'buffering', {podconnect_revision: 11});
    expect(wish(START_KEY)?.phase).toBe('awaiting');
    fake.patch(room, 'playing', {podconnect_revision: 11});
    expect(wish(START_KEY)).toBeUndefined();
    expect(fake.calls.map(call => call.service)).toEqual(['play_media']);
  });

  it.each(['sending', 'awaiting'])('keeps the latest pick through a late first song and idle while %s',
    async phase => {
      const {fake, commands, wish} = setup();
      const music = musicCommands(commands);
      const [, first, second] = FAKE_TRACKS;
      assert.isDefined(first);
      assert.isDefined(second);
      startMusic(room, {...first, artwork: null, kind: 'music'}, 'quick', music);
      startMusic(room, {...second, artwork: null, kind: 'music'}, 'quick', music);
      if (phase === 'awaiting') await vi.advanceTimersByTimeAsync(0);
      fake.patch(room, 'playing', {media_content_id: first.uri, media_title: first.title, podconnect_revision: 11});
      expect(wish(START_KEY)).toMatchObject({phase, value: second.uri});
      expect(useSpeakers.getState().pending?.uri).toBe(second.uri);
      fake.patch(room, 'idle', {media_content_id: undefined, media_title: undefined, podconnect_revision: 12});
      expect(useSpeakers.getState().pending?.uri).toBe(second.uri);
      await vi.advanceTimersByTimeAsync(0);
      fake.patch(room, 'playing', {media_content_id: second.uri, media_title: second.title, podconnect_revision: 12});
      expect(wish(START_KEY)).toBeUndefined();
      expect(useSpeakers.getState().pending).toBeNull();
      expect(fake.calls.map(call => call.data.media_content_id)).toEqual([first.uri, second.uri]);
    });

  it('a third song playing on the same speaker replaces the pending pick', async () => {
    const {fake, commands, wish} = setup();
    const music = musicCommands(commands);
    music.start(room, 'spotify:track:1');
    music.start(room, 'spotify:track:2');
    await vi.advanceTimersByTimeAsync(0);
    fake.patch(room, 'playing', {media_content_id: 'spotify:track:3', podconnect_revision: 13});
    expect(wish(START_KEY)).toBeUndefined();
    expect(fake.calls).toHaveLength(2);
  });

  it('does not mask a subsequent stop while the room is between songs', async () => {
    const {fake, commands, wish} = setup();
    musicCommands(commands).start(room, 'spotify:track:1');
    await vi.advanceTimersByTimeAsync(0);
    fake.patch(room, 'idle', {podconnect_revision: 11});
    expect(wish(START_KEY)?.phase).toBe('awaiting');
    fake.patch(room, 'idle', {podconnect_revision: 12});
    expect(wish(START_KEY)).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });

  it('keeps a queued occurrence of the paused track pending until it plays', async () => {
    const {fake, commands, wish} = setup();
    musicCommands(commands).playQueueItem(room, {...track, order: 1});
    await vi.advanceTimersByTimeAsync(0);
    expect(wish(queueKeyOf(room))?.phase).toBe('awaiting');
    fake.patch(room, 'playing');
    expect(wish(queueKeyOf(room))).toBeUndefined();
    expect(fake.calls.map(call => call.service)).toEqual(['music_queue_play']);
  });

  it('keeps a playlist pending while the first new track buffers', async () => {
    const {fake, commands, wish} = setup();
    musicCommands(commands).start(room, 'spotify:playlist:1', 'playlist');
    await vi.advanceTimersByTimeAsync(0);
    fake.patch(room, 'buffering', {media_content_id: 'spotify:track:2'});
    expect(wish(START_KEY)?.phase).toBe('awaiting');
    fake.patch(room, 'playing');
    expect(wish(START_KEY)).toBeUndefined();
    expect(fake.calls.map(call => call.service)).toEqual(['play_media']);
  });

  it('reports an unchanged paused track as unknown without replaying it', async () => {
    const {fake, commands, wish} = setup();
    musicCommands(commands).start(room, uri);
    await vi.advanceTimersByTimeAsync(START_WAIT_MS);
    expect(wish(START_KEY)?.phase).toBe('unknown');
    expect(fake.calls.map(call => call.service)).toEqual(['play_media']);
    commands.dispose();
  });
});

describe('last known players', () => {
  it('are written only when the track changes, not on every update HA sends', () => {
    const transport = createHaTransport(createQueryClient());
    lastKnownPlayers.setState({models: {}});
    const stop = installLastKnown(transport);
    const fake = createFakeHass({onChange: hass => {
      transport.setHass(hass);
    }});
    let writes = 0;
    const unsubscribe = lastKnownPlayers.subscribe(() => {
      writes += 1;
    });
    transport.setHass(fake.hass);
    const first = writes;
    expect(lastKnownPlayers.getState().models['media_player.kokkenalrum']?.title).toBeTruthy();
    // The position and the volume move; the track does not.
    fake.patch('media_player.kokkenalrum', null, {media_position: 42, volume_level: 0.3});
    fake.patch('media_player.kokkenalrum', null, {media_position: 43});
    expect(writes).toBe(first);
    fake.patch('media_player.kokkenalrum', null, {media_title: 'Towers'});
    expect(writes).toBe(first + 1);
    unsubscribe();
    stop();
  });
});

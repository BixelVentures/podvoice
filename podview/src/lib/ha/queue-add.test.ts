import {QueryObserver} from '@tanstack/react-query';
import {describe, expect, it, vi} from 'vitest';
import {recordFault} from '../diagnostics/faults';
import {createQueryClient} from '../query/client';
import {createFakeHass} from './ha-fixture';
import {queueKey, trackKey} from './podconnect';
import {addToQueue, canQueue} from './queue-add';
import {createHaTransport, haKeys} from './transport';
import type {Link} from './transport';

vi.mock('../diagnostics/faults', () => ({recordFault: vi.fn()}));

const room = 'media_player.kokkenalrum';
const uri = 'spotify:track:1234567890123456789012';
const receipt = {response: {ok: true, outcome: 'confirmed'}};

function setup() {
  const client = createQueryClient();
  const source = createHaTransport(client);
  const fake = createFakeHass({onChange: source.setHass});
  source.setHass(fake.hass);
  fake.patch(room, 'playing', {podconnect_source: 'spotify', podconnect_account: 'own'});
  const generation = client.getQueryData<Link>(haKeys.link)?.generation ?? -1;
  const track = trackKey(source.read(room));
  const key = queueKey(room, track, generation);
  client.setQueryData(key, {status: 'ready'});
  const add = (song = uri) => addToQueue({client, source, room, uri: song, generation, track});
  return {client, source, fake, key, add};
}

describe('Add a track to a native queue', () => {
  it('records one unfamiliar HA transport failure with no track details or replay', async () => {
    vi.mocked(recordFault).mockClear();
    const {fake, add} = setup();
    fake.handle('podvoice.music_queue_add', () =>
      Promise.reject(Object.assign(new Error('private'), {code: 3})));
    expect(await add()).toBe('unknown');
    expect(fake.calls).toHaveLength(1);
    expect(vi.mocked(recordFault).mock.calls).toEqual([
      ['queue_add', 'unknown', expect.any(Number), undefined, {stage: 'command_send', cause: 'network'}],
    ]);
  });

  it('records queue policy and a replaced session separately from insertion failures', async () => {
    vi.mocked(recordFault).mockClear();
    const {fake, add} = setup();
    for (const reason of ['read_only', 'session_changed']) {
      fake.handle('podvoice.music_queue_add', () => ({response: {ok: false, outcome: 'rejected', reason}}));
      await add();
    }
    fake.handle('podvoice.music_queue_add', () => receipt);
    await add();
    expect(vi.mocked(recordFault).mock.calls).toEqual([
      ['queue_add', 'policy', expect.any(Number)], ['queue_add', 'conflict', expect.any(Number)],
      ['queue_add', 'ok', expect.any(Number)],
    ]);
  });

  it('sends just one targeted insert, never play, and refreshes only that queue on confirmation', async () => {
    const {fake, client, key, add} = setup();
    const other = queueKey('media_player.stue', 'song', 0);
    client.setQueryData(other, {status: 'ready'});
    fake.handle('podvoice.music_queue_add', (_data, _id, reply) => reply ? receipt : {});
    expect(await add()).toBe('confirmed');
    expect(fake.calls).toMatchObject([{domain: 'podvoice', service: 'music_queue_add', data: {entity_id: room, uri}}]);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  });

  it('refreshes a mounted queue once after confirmation, even during its first read', async () => {
    const {client, key, fake, add} = setup();
    client.removeQueries({queryKey: key});
    const pending = new Promise<string>(() => undefined);
    const read = vi.fn<() => Promise<string>>().mockReturnValueOnce(pending).mockResolvedValue('new queue');
    const observer = new QueryObserver(client, {queryKey: key, queryFn: read});
    const stop = observer.subscribe(() => undefined);
    try {
      expect(read).toHaveBeenCalledTimes(1);
      fake.handle('podvoice.music_queue_add', () => receipt);
      expect(await add()).toBe('confirmed');
      await vi.waitFor(() => { expect(client.getQueryData(key)).toBe('new queue'); });
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });

  it('requires a valid track, playing own Spotify, the same session and a current link', async () => {
    const {source, fake, add} = setup();
    expect(await add(uri.replace('track', 'album'))).toBe('not_sent');
    expect(await add(uri.slice(0, -1))).toBe('not_sent');
    fake.patch(room, 'idle');
    expect(await add()).toBe('not_sent');
    fake.patch(room, 'playing', {podconnect_source: 'radio'});
    expect(await add()).toBe('not_sent');
    fake.patch(room, 'playing', {podconnect_source: 'spotify', podconnect_account: 'other'});
    expect(await add()).toBe('not_sent');
    fake.patch(room, 'buffering', {podconnect_account: 'unknown'});
    expect(await add()).toBe('not_sent');
    fake.patch(room, 'buffering', {podconnect_account: 'own'});
    expect(await add()).toBe('not_sent');
    fake.patch(room, 'paused');
    expect(await add()).toBe('not_sent');
    fake.patch(room, 'playing');
    expect(canQueue(source.read(room), uri)).toBe(true);
    fake.setConnected(false);
    expect(await add()).toBe('not_sent');
    fake.setConnected(true);
    expect(await add()).toBe('not_sent');
    expect(fake.calls).toHaveLength(0);
  });

  it.each([
    [{ok: true, outcome: 'accepted'}, 'unknown'],
    [{ok: false, outcome: 'confirmed'}, 'unknown'],
    [{ok: false, outcome: 'rejected'}, 'rejected'],
    [{ok: false, outcome: 'unknown'}, 'unknown'],
  ] as const)('does not infer insertion or retry from %o', async (response, expected) => {
    const {fake, client, key, add} = setup();
    fake.handle('podvoice.music_queue_add', () => ({response}));
    expect(await add()).toBe(expected);
    expect(fake.calls).toHaveLength(1);
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it('orders explicit taps, without replaying an unanswered call', async () => {
    vi.useFakeTimers();
    try {
      const {fake, add} = setup();
      fake.mode = 'drop';
      const first = add();
      const second = add(uri.replace('1', 'B'));
      await vi.advanceTimersByTimeAsync(1);
      expect(fake.calls).toHaveLength(1);
      fake.mode = 'confirm';
      fake.handle('podvoice.music_queue_add', () => receipt);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await first).toBe('unknown');
      expect(await second).toBe('confirmed');
      expect(fake.calls.map(call => call.data.uri)).toEqual([uri, uri.replace('1', 'B')]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not forward a waiting tap to a replacement session', async () => {
    const {fake, add} = setup();
    let answer: () => void = () => { throw new Error('No request'); };
    fake.handle('podvoice.music_queue_add', () => new Promise(resolve => {
      answer = () => { resolve(receipt); };
    }));
    const first = add();
    const second = add();
    await vi.waitFor(() => { expect(fake.calls).toHaveLength(1); });
    fake.patch(room, 'playing', {media_content_id: 'spotify:track:aaaaaaaaaaaaaaaaaaaaaa'});
    answer();
    await first;
    expect(await second).toBe('not_sent');
    expect(fake.calls).toHaveLength(1);
  });
});

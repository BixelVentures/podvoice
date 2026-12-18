import {describe, expect, it} from 'vitest';
import {act, renderHook, waitFor} from '@testing-library/react';
import {Providers} from '../../app/Providers';
import {continueItems, distinctTracks, failureText, isCollection, useCollectionTracks} from './find-music';
import {createFakeHass} from './ha-fixture';
import {transport} from './transport';
import type {FindItem} from './find-music';

const track = (id: string, byline: string, artwork: string | null): FindItem =>
  ({kind: 'track', uri: `spotify:track:${id.padStart(22, 'x')}`, name: id, byline, artwork});
const cover = (name: string) => `https://i.scdn.co/image/${name}`;

describe('Find musik shelves', () => {
  it('»For dig« shows one card per album and artist first, then other albums; never one cover three times', () => {
    const rows = [
      track('a', 'Ramasjang, DR Big Band, Hr. Skæg', cover('ramasjang')),
      track('b', 'Dua Lipa', cover('radical')),
      track('c', 'Ramasjang, DR Big Band, Motor Mille', cover('ramasjang')),
      track('d', 'Dua Lipa', cover('radical')),
      track('e', 'Rasmus Seebach', cover('seebach')),
      track('f', 'Dua Lipa', cover('future')),
    ];
    expect(distinctTracks(rows, 12).map(row => row.name)).toEqual(['a', 'b', 'e', 'f']);
    expect(distinctTracks(rows, 2).map(row => row.name)).toEqual(['a', 'b']);
  });

  it('»Fortsæt med at lytte« shows the contexts, then the tracks played on their own, each album once', () => {
    const playlist: FindItem = {kind: 'playlist', uri: `spotify:playlist:${'p'.padStart(22, 'x')}`, name: 'Børnejul',
      byline: null, artwork: cover('jul')};
    const tracks = [track('a', 'Queen', cover('queen')), track('b', 'Queen', cover('queen')), track('c', 'Elvis', null)];
    expect(continueItems([playlist], tracks, 12).map(row => row.name)).toEqual(['Børnejul', 'a', 'c']);
  });
});

describe('Opening albums and playlists', () => {
  const playlist = 'spotify:playlist:' + 'p'.repeat(22);
  const album = 'spotify:album:' + 'a'.repeat(22);
  const song = track('song', 'Queen', null);
  const first = {ok: true, uri: playlist, offset: 0, items: [song], next_offset: 20, total: 21};

  function open(answer: (data: Record<string, unknown>) => unknown) {
    const fake = createFakeHass();
    fake.handle('podvoice.music_collection', data => ({response: answer(data)}));
    transport.setHass(fake.hass);
    const hook = renderHook(uri => useCollectionTracks(uri), {initialProps: playlist, wrapper: Providers});
    return {...hook, calls: fake.calls};
  }

  it('only opens playlists and albums, leaving single tracks and artists on their existing path', () => {
    expect(isCollection(song)).toBe(false);
    expect(isCollection({...song, kind: 'artist', uri: 'spotify:artist:' + 'a'.repeat(22)})).toBe(false);
    expect(isCollection({...song, kind: 'album', uri: album})).toBe(true);
    expect(isCollection({...song, kind: 'playlist', uri: playlist})).toBe(true);
  });

  it('follows the returned offset despite skipped rows, keeping repeats and caching by exact URI', async () => {
    const last = {...first, offset: 20, next_offset: null, stale: 'rate_limited'};
    const empty = {...first, uri: album, items: [], total: 0, next_offset: null};
    const {calls, result, rerender} = open(({uri, offset}) => uri === album ? empty : offset === 0 ? first : last);
    await waitFor(() => { expect(result.current.hasNextPage).toBe(true); });
    expect(calls).toHaveLength(1);
    await act(async () => { await result.current.fetchNextPage(); });
    expect(result.current.data?.pages).toEqual([first, last]);
    expect(result.current.hasNextPage).toBe(false);
    rerender(album);
    expect(result.current.data).toBeUndefined();
    await waitFor(() => { expect(result.current.data?.pages).toEqual([empty]); });
    rerender(playlist);
    expect(result.current.data?.pages).toEqual([first, last]);
    expect(calls.map(call => call.data)).toEqual([
      {uri: playlist, offset: 0}, {uri: playlist, offset: 20}, {uri: album, offset: 0},
    ]);
  });

  it('can fetch more when every entry on the first page was skipped', async () => {
    const {result} = open(() => ({...first, items: []}));
    await waitFor(() => { expect(result.current.hasNextPage).toBe(true); });
    expect(result.current.data?.pages[0]?.items).toEqual([]);
  });

  it('keeps the previous page when Spotify refuses the next one, without retrying', async () => {
    const {calls, result} = open(({offset}) => offset === 0 ? first : {ok: false, error: 'rate_limited', items: []});
    await waitFor(() => { expect(result.current.hasNextPage).toBe(true); });
    expect(result.current.isFetchNextPageError).toBe(false);
    await act(async () => { await result.current.fetchNextPage(); });
    expect(result.current.isFetchNextPageError).toBe(true);
    expect(failureText(result.current.error)).toContain('Spotify');
    expect(result.current.data?.pages).toEqual([first]);
    expect(calls).toHaveLength(2);
  });

  it.each([{uri: album}, {offset: 1}, {next_offset: 0}, {items: [{...song, kind: 'album', uri: album}]}])(
    'rejects a mismatched or malformed page %o',
    async patch => {
      const {result} = open(() => ({...first, ...patch}));
      await waitFor(() => { expect(result.current.error).toMatchObject({code: 'unreadable'}); });
      expect(result.current.data).toBeUndefined();
    },
  );
});

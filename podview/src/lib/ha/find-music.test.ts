import {describe, expect, it} from 'vitest';
import {continueItems, distinctTracks} from './find-music';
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

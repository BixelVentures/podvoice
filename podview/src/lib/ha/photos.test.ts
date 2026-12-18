import {renderHook} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {SIGNATURE_MARGIN_MS, URL_REUSE_MS, signedUntil, useAlbumPhotos, type PhotoAlbum} from './photos';

const HOUR = 3600_000;
const token = (expMs: number) =>
  `h.${btoa(JSON.stringify({iss: 'x', exp: Math.floor(expMs / 1000)})).replace(/=+$/, '')}.s`;
const url = (id: string, expMs: number) => `/api/podvoice/photos/${id}?v=1&authSig=${token(expMs)}`;
const album = (photos: {id: string; url: string}[]): PhotoAlbum => ({
  ok: true, configured: true, album: 'Ro', count: photos.length, last_sync: null, last_error: null,
  photos: photos.map(photo => ({...photo, width: 10, height: 10, created: null, added: null, portrait: false,
    version: 'a'})),
});

describe('signed photo URLs', () => {
  it('reads when a signature runs out, and nothing from a URL without one', () => {
    expect(signedUntil(url('A', 1_700_000_000_000))).toBe(1_700_000_000_000);
    expect(signedUntil('/api/podvoice/photos/A?authSig=1')).toBeNull();
    expect(signedUntil('/api/podvoice/photos/A')).toBeNull();
  });

  it('never hands the carousel a URL whose signature is about to run out', () => {
    const now = 10 * 24 * HOUR;
    const live = album([{id: 'L', url: url('L', now + 20 * HOUR)}, {id: 'S', url: url('S', now + HOUR)}]);
    const {result} = renderHook(() => useAlbumPhotos(live, () => now));
    expect(result.current?.map(photo => photo.id)).toEqual(['L']);
  });

  it('a list read before the wall slept shows nothing until it is read again', () => {
    const now = 20 * 24 * HOUR;
    const stale = album([{id: 'X', url: url('X', now - HOUR)}]);
    const {result} = renderHook(() => useAlbumPhotos(stale, () => now));
    expect(result.current).toBeNull();
  });

  it('a kept URL is let go once its signature is near its end, for the fresh one', () => {
    let now = 30 * 24 * HOUR;
    const first = url('K', now + 24 * HOUR);
    const {result, rerender} = renderHook(({data}) => useAlbumPhotos(data, () => now),
      {initialProps: {data: album([{id: 'K', url: first}])}});
    expect(result.current?.[0]?.src).toBe(first);
    now += URL_REUSE_MS - HOUR;
    rerender({data: album([{id: 'K', url: url('K', now + 24 * HOUR)}])});
    expect(result.current?.[0]?.src).toBe(first);
    now += 24 * HOUR - URL_REUSE_MS - SIGNATURE_MARGIN_MS + 2 * HOUR;
    const fresh = url('K', now + 24 * HOUR);
    rerender({data: album([{id: 'K', url: fresh}])});
    expect(result.current?.[0]?.src).toBe(fresh);
  });

  it('forgets signed images on revocation and rejects unsigned, foreign and mismatched paths', () => {
    const now = 40 * 24 * HOUR;
    const first = url('K', now + 24 * HOUR);
    const fresh = url('K', now + 23 * HOUR);
    const {result, rerender} = renderHook(({data}) => useAlbumPhotos(data, () => now),
      {initialProps: {data: album([{id: 'K', url: first}])}});
    expect(result.current?.[0]?.src).toBe(first);
    rerender({data: {...album([]), configured: false}});
    expect(result.current).toBeNull();
    rerender({data: album([{id: 'K', url: fresh}])});
    expect(result.current?.[0]?.src).toBe(fresh);
    for (const bad of [url('K', now - HOUR), '/api/podvoice/photos/K', 'https://other.invalid' + first,
      url('M', now + 24 * HOUR)]) {
      rerender({data: album([{id: 'K', url: bad}])});
      expect(result.current).toBeNull();
    }
  });
});

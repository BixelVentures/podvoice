import {act, fireEvent, render, renderHook, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {findKey, resetFindChoices, useFindWaiting, usePlaylists} from '../../lib/ha/find-music';
import {FAKE_OWN_PLAYLISTS, fakeRecentContexts} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {createQueryClient} from '../../lib/query/client';
import {currentScreen, resetNav, useNav} from '../nav';
import {MusicLarge} from './MusicLarge';

function mount() {
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  const client = createQueryClient();
  render(<Providers client={client}><MusicLarge /></Providers>);
  return {fake, client};
}

describe('Hjem · Musik L', () => {
  beforeEach(() => {
    resetNav();
    resetFindChoices();
  });

  it('opens Find musik even without shelves, without a read or playback command', async () => {
    const {fake} = mount();
    const tile = screen.getByRole('button', {name: /^Musik, Find musik/});
    expect(tile.id).toBe('home-music');
    expect(tile.dataset.opens).toBe('find');
    expect(tile.querySelector('img')).toBeNull();
    await userEvent.click(screen.getByText('Søg i musik'));
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(fake.calls).toEqual([]);
  });

  it('does not flash recent contexts on the way to the preferred playlists at cold start', () => {
    const {client, fake} = mount();
    const tile = screen.getByRole('button');
    const initial = tile.getAttribute('aria-label');
    act(() => {
      client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
    });
    expect(tile.getAttribute('aria-label')).toBe(initial);
    expect(screen.queryByText('Kind of Blue')).toBeNull();
    act(() => {
      client.setQueryData(findKey('playlists'), {items: FAKE_OWN_PLAYLISTS});
    });
    expect(screen.getByRole('button', {name: /^Musik, Playlister/})).toBe(tile);
    expect(fake.calls).toEqual([]);
  });

  it('falls back to recent contexts if the first playlist read fails', async () => {
    const {client} = mount();
    act(() => {
      client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
    });
    await act(async () => {
      await expect(client.query({
        queryKey: findKey('playlists'), queryFn: () => Promise.reject(new Error('read failed')),
      })).rejects.toThrow('read failed');
    });
    expect(screen.getByText('Hør igen')).toBeTruthy();
  });

  it('keeps recent contexts visible when the link returns after a failed read', async () => {
    const {fake, client} = mount();
    fake.handle('podvoice.music_playlists', () => ({response: {ok: false, error: 'rate_limited'}}));
    act(() => {
      client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
    });
    const {rerender} = renderHook((enabled: boolean) => usePlaylists(enabled), {
      initialProps: true, wrapper: ({children}) => <Providers client={client}>{children}</Providers>,
    });
    const tile = await screen.findByRole('button', {name: /^Musik, Hør igen/});
    rerender(false);
    fake.mode = 'drop';
    rerender(true);
    expect(client.isFetching()).toBe(1);
    expect(screen.getByRole('button', {name: /^Musik, Hør igen/})).toBe(tile);
  });

  it('releases a lost playlist read and ignores a late reply without retrying', async () => {
    vi.useFakeTimers();
    try {
      const {fake, client} = mount();
      const tile = screen.getByRole('button');
      fake.handle('podvoice.music_playlists', () => new Promise(resolve => {
        setTimeout(() => {
          resolve({response: {ok: true, stale: 'rate_limited', items: FAKE_OWN_PLAYLISTS}});
        }, 15_000);
      }));
      renderHook(() => usePlaylists(), {wrapper: ({children}) => <Providers client={client}>{children}</Providers>});
      act(() => {
        client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
      });
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.getByRole('button', {name: /^Musik, Find musik/})).toBe(tile);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(client.isFetching()).toBe(0);
      expect(screen.getByRole('button', {name: /^Musik, Hør igen/})).toBe(tile);
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(screen.getByRole('button', {name: /^Musik, Hør igen/})).toBe(tile);
      expect(useFindWaiting.getState().reads).toEqual({});
      expect(fake.calls.map(call => call.service)).toEqual(['music_playlists']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows warm Find musik shelves in place and opens Find musik even when pressing a cover', async () => {
    const {client, fake} = mount();
    const tile = screen.getByRole('button');
    act(() => {
      client.setQueryData(findKey('playlists'), {items: []});
      client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
    });
    expect(screen.getByText('Hør igen')).toBeTruthy();
    expect(screen.getByText('Kind of Blue')).toBeTruthy();
    act(() => {
      client.setQueryData(findKey('playlists'), {items: [...FAKE_OWN_PLAYLISTS,
        {name: 'Fjerde liste', uri: 'spotify:playlist:AAAAAAAAAAAAAAAAAAAAAA', artwork: null}]});
    });
    expect(screen.getByRole('button', {name: /^Musik, Playlister/})).toBe(tile);
    expect(screen.queryByText('Kind of Blue')).toBeNull();
    expect(screen.queryByText('Fjerde liste')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect([...tile.querySelectorAll('img')].map(img => img.src)).toEqual(FAKE_OWN_PLAYLISTS.map(row => row.artwork));
    for (const row of FAKE_OWN_PLAYLISTS) expect(screen.getByText(row.name)).toBeTruthy();
    act(() => {
      useFindWaiting.setState({reads: {playlists: true}});
    });
    expect(screen.getByText('Sidst hentet')).toBeTruthy();
    const cover = tile.querySelector('img');
    if (!cover) throw new Error('no artwork');
    fireEvent.load(cover);
    expect(cover.dataset.loaded).toBe('');
    fireEvent.error(cover);
    expect(cover.dataset.loaded).toBeUndefined();
    expect(cover.parentElement?.querySelector('svg')).toBeTruthy();
    await userEvent.click(cover);
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(fake.calls).toEqual([]);
  });
});

import {act, fireEvent, render, renderHook, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {buildCatalog} from '../../lib/ha/catalog';
import {
  dayPartOf, dayPartTitle, findKey, resetFindChoices, STALE_MS, useFindWaiting, usePicks, usePlaylists,
} from '../../lib/ha/find-music';
import {FAKE_OWN_PLAYLISTS, FAKE_PLAYLISTS, fakeRecentContexts} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {haKeys, transport} from '../../lib/ha/transport';
import {Shown} from '../../lib/motion/shown';
import {createQueryClient} from '../../lib/query/client';
import {currentScreen, resetNav, useNav} from '../nav';
import {MusicLarge} from './MusicLarge';

function mount(shown = true) {
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  const client = createQueryClient();
  const tile = (visible: boolean) => (
    <Providers client={client}><Shown value={visible}><MusicLarge /></Shown></Providers>
  );
  const {rerender} = render(tile(shown));
  const ready = () => {
    act(() => {
      client.setQueryData(haKeys.catalog, buildCatalog(fake.hass));
      client.setQueryData(haKeys.link, {connected: true, generation: 0, lostAt: null});
    });
  };
  return {fake, client, ready, show: (visible: boolean) => { rerender(tile(visible)); }};
}

describe('Hjem · Musik L', () => {
  beforeEach(() => {
    resetNav();
    resetFindChoices();
  });

  it('shows the first three moment picks and shares Find musik’s read without starting playback', async () => {
    const {fake, client, ready} = mount();
    ready();
    const tile = await screen.findByRole('button', {name: /^Musik, Forslag/});
    expect(tile.dataset.state).toBe('forslag');
    expect(screen.getByText(dayPartTitle(Date.now()))).toBeTruthy();
    for (const row of FAKE_PLAYLISTS.slice(0, 3)) expect(screen.getByText(row.name)).toBeTruthy();
    expect(screen.queryByText('Bon Iver Radio')).toBeNull();
    await userEvent.click(screen.getByText('Rainy Jazz'));
    expect(currentScreen(useNav.getState())).toBe('find');
    const {result} = renderHook(() => usePicks(true, 'weather.forecast_hjem', dayPartOf(Date.now())), {
      wrapper: ({children}) => <Providers client={client}>{children}</Providers>,
    });
    expect(result.current.data?.shelves[0]?.items[0]?.name).toBe('Rainy Jazz');
    expect(fake.calls.map(call => [call.service, call.data])).toEqual([
      ['music_picks', {weather_entity: 'weather.forecast_hjem'}],
    ]);
  });

  it('does not read while covered by Ro, behind a detail or in a background tab', async () => {
    const {fake, ready, show} = mount(false);
    ready();
    expect(fake.calls).toEqual([]);
    act(() => { useNav.getState().push('weather'); });
    show(true);
    expect(fake.calls).toEqual([]);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      fireEvent(document, new Event('visibilitychange'));
      act(() => { useNav.getState().back(); });
      expect(fake.calls).toEqual([]);
    } finally {
      hidden.mockRestore();
      fireEvent(document, new Event('visibilitychange'));
    }
    await screen.findByText('Rainy Jazz');
    expect(fake.calls.map(call => call.service)).toEqual(['music_picks']);
  });

  it('honours the local AI opt-out on a ready Home', () => {
    localStorage.setItem('podview.ai', 'off');
    try {
      const {fake, ready, client} = mount();
      ready();
      act(() => { client.setQueryData(findKey('playlists'), {items: FAKE_OWN_PLAYLISTS}); });
      expect(screen.getByText('Playlister')).toBeTruthy();
      expect(fake.calls).toEqual([]);
    } finally {
      localStorage.removeItem('podview.ai');
    }
  });

  it('keeps the playlist fallback when AI has no moment for this period', async () => {
    const {fake, client, ready} = mount();
    fake.handle('podvoice.music_picks', () => ({response: {ok: false, error: 'ai_spent_today', shelves: []}}));
    act(() => { client.setQueryData(findKey('playlists'), {items: FAKE_OWN_PLAYLISTS}); });
    ready();
    expect(await screen.findByText('Playlister')).toBeTruthy();
    expect(fake.calls.map(call => call.service)).toEqual(['music_picks']);
    expect(screen.queryByText('Forslag')).toBeNull();
  });

  it('rechecks transient failures once, then waits for a new visit before trying again', async () => {
    vi.useFakeTimers();
    try {
      const {fake, client} = mount(false);
      const original = fake.handlerOf('podvoice.music_picks');
      if (!original) throw new Error('missing picks handler');
      fake.handle('podvoice.music_picks', () => ({response: {ok: false, error: 'ai_failed'}}));
      const {result, rerender} = renderHook((shown: boolean) => usePicks(shown, 'weather.forecast_hjem', 'afternoon'), {
        initialProps: true, wrapper: ({children}) => <Providers client={client}>{children}</Providers>,
      });
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(fake.calls).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(STALE_MS));
      expect(fake.calls).toHaveLength(2);
      rerender(false);
      rerender(true);
      await act(() => vi.advanceTimersByTimeAsync(STALE_MS * 2));
      expect(fake.calls).toHaveLength(2);
      fake.handle('podvoice.music_picks', original);
      rerender(false);
      rerender(true);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(result.current.data?.shelves[0]?.items[0]?.name).toBe('Rainy Jazz');
      expect(fake.calls.map(call => call.service)).toEqual(['music_picks', 'music_picks', 'music_picks']);
    } finally {
      vi.useRealTimers();
    }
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
    const [cover, broken] = tile.querySelectorAll('img');
    if (!cover?.parentElement || !broken?.parentElement) throw new Error('no artwork');
    const fallback = broken.parentElement;
    fireEvent.load(cover);
    expect(cover.parentElement.querySelector('[data-cover="art"]')).toBeNull();
    fireEvent.error(broken);
    expect(fallback.querySelector('img')).toBeNull();
    expect(fallback.querySelector('[data-cover="art"]')).toBeTruthy();
    await userEvent.click(cover.parentElement);
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(fake.calls).toEqual([]);
  });
});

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
import {commands} from '../../lib/ha/commands';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {MusicLarge} from './MusicLarge';

// The widget's own press, beside its shortcuts'.
const widget = () => screen.getByRole('button', {name: /^Musik, /});
// The room's own read (the player shares it) is not a music read.
const reads = (fake: ReturnType<typeof createFakeHass>) => fake.calls.filter(call => call.service !== 'speaker_rooms');
const shortcuts = () => screen.getAllByRole('button', {name: /^Åbn /}).map(row => row.textContent);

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
    resetSpeakers();
    resetFindChoices();
    commands.store.setState({wishes: {}});
  });

  it('shows the first three moment picks and shares Find musik’s read without starting playback', async () => {
    const {fake, client, ready} = mount();
    ready();
    const tile = await screen.findByRole('button', {name: /^Musik, Forslag/});
    expect(tile.dataset.state).toBe('forslag');
    expect(screen.getByText(dayPartTitle(Date.now()))).toBeTruthy();
    for (const row of FAKE_PLAYLISTS.slice(0, 3)) expect(screen.getByText(row.name)).toBeTruthy();
    expect(screen.queryByText('Bon Iver Radio')).toBeNull();
    await userEvent.click(tile);
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(useNav.getState().findPages).toEqual([]);
    const {result} = renderHook(() => usePicks(true, 'weather.forecast_hjem', dayPartOf(Date.now())), {
      wrapper: ({children}) => <Providers client={client}>{children}</Providers>,
    });
    expect(result.current.data?.shelves[0]?.items[0]?.name).toBe('Rainy Jazz');
    expect(reads(fake).map(call => [call.service, call.data])).toEqual([
      ['music_picks', {weather_entity: 'weather.forecast_hjem'}],
    ]);
  });

  it('a shortcut opens exactly its playlist; its round key starts it once and stays on Hjem', async () => {
    const user = userEvent.setup();
    const {fake, ready} = mount();
    fake.mode = 'silent';
    ready();
    await screen.findByRole('button', {name: /^Musik, Forslag/});
    const starts = () => fake.calls.filter(call => call.service === 'play_media').map(call => call.data);
    const key = screen.getByRole('button', {name: 'Afspil Cozy Acoustic'});
    // Its own press, never inside another; the screen must not grow from a start.
    expect(key.parentElement?.closest('button')).toBeNull();
    expect(key.hasAttribute('data-widget-action')).toBe(true);
    await user.click(key);
    // Its state at once; a second tap on the same start adds nothing, and the key is not locked.
    expect(key.dataset.busy).toBe('true');
    await user.click(key);
    expect(starts()).toEqual([{media_content_id: FAKE_PLAYLISTS[1]?.uri, media_content_type: 'playlist'}]);
    expect(key.hasAttribute('disabled')).toBe(false);
    expect(currentScreen(useNav.getState())).toBe('home');
    // Another one replaces it: last tap wins.
    await user.click(screen.getByRole('button', {name: 'Afspil Evening Chill'}));
    expect(starts()).toHaveLength(2);
    const row = screen.getByRole('button', {name: 'Åbn Rainy Jazz'});
    expect(row.dataset.opens).toBe('find');
    await user.click(row);
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(useNav.getState().findPages).toMatchObject([{kind: 'mix', item: {uri: FAKE_PLAYLISTS[0]?.uri}}]);
    expect(starts()).toHaveLength(2);
    // Back goes through Find musik, then home.
    act(() => { useNav.getState().back(); });
    expect(currentScreen(useNav.getState())).toBe('find');
    act(() => { useNav.getState().back(); });
    expect(currentScreen(useNav.getState())).toBe('home');
  });

  it('does not read while covered by Ro, behind a detail or in a background tab', async () => {
    const {fake, ready, show} = mount(false);
    ready();
    expect(reads(fake)).toEqual([]);
    act(() => { useNav.getState().push('weather'); });
    show(true);
    expect(reads(fake)).toEqual([]);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      fireEvent(document, new Event('visibilitychange'));
      act(() => { useNav.getState().back(); });
      expect(reads(fake)).toEqual([]);
    } finally {
      hidden.mockRestore();
      fireEvent(document, new Event('visibilitychange'));
    }
    await screen.findByText('Rainy Jazz');
    expect(reads(fake).map(call => call.service)).toEqual(['music_picks']);
  });

  it('honours the local AI opt-out on a ready Home', () => {
    localStorage.setItem('podview.ai', 'off');
    try {
      const {fake, ready, client} = mount();
      ready();
      act(() => {
        client.setQueryData(findKey('playlists'), {items: FAKE_OWN_PLAYLISTS});
        client.setQueryData(findKey('recent'), {items: []});
      });
      expect(screen.getByText('Playlister')).toBeTruthy();
      expect(reads(fake)).toEqual([]);
    } finally {
      localStorage.removeItem('podview.ai');
    }
  });

  it('keeps the playlist fallback when AI has no moment for this period', async () => {
    const {fake, client, ready} = mount();
    fake.handle('podvoice.music_picks', () => ({response: {ok: false, error: 'ai_spent_today', shelves: []}}));
    act(() => {
      client.setQueryData(findKey('playlists'), {items: FAKE_OWN_PLAYLISTS});
      client.setQueryData(findKey('recent'), {items: []});
    });
    ready();
    expect(await screen.findByText('Playlister')).toBeTruthy();
    expect(reads(fake).map(call => call.service)).toEqual(['music_picks']);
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
      expect(reads(fake)).toHaveLength(1);
      await act(() => vi.advanceTimersByTimeAsync(STALE_MS));
      expect(reads(fake)).toHaveLength(2);
      rerender(false);
      rerender(true);
      await act(() => vi.advanceTimersByTimeAsync(STALE_MS * 2));
      expect(reads(fake)).toHaveLength(2);
      fake.handle('podvoice.music_picks', original);
      rerender(false);
      rerender(true);
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(result.current.data?.shelves[0]?.items[0]?.name).toBe('Rainy Jazz');
      expect(reads(fake).map(call => call.service)).toEqual(['music_picks', 'music_picks', 'music_picks']);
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
    expect(reads(fake)).toEqual([]);
  });

  it('does not flash playlists on the way to what was heard last at cold start', () => {
    const {client, fake} = mount();
    const tile = widget();
    const initial = tile.getAttribute('aria-label');
    act(() => {
      client.setQueryData(findKey('playlists'), {items: FAKE_OWN_PLAYLISTS});
    });
    expect(widget().getAttribute('aria-label')).toBe(initial);
    expect(screen.queryByText('Fredagsbar')).toBeNull();
    act(() => {
      client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
    });
    // The podcast cannot be opened as a page: an own playlist takes its place.
    // The same press all the way: a finger already on it still opens Find musik.
    expect(widget()).toBe(tile);
    expect(tile.getAttribute('aria-label')).toMatch(/^Musik, Hør igen .*Fra jeres musik$/);
    expect(shortcuts()).toEqual(['Kind of Blue', 'Søndagsmorgen', 'Fredagsbar']);
    expect(reads(fake)).toEqual([]);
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
    expect(widget()).toBe(tile);
    expect(shortcuts()).toEqual(['Kind of Blue', 'Søndagsmorgen']);
  });

  it('releases a lost playlist read and ignores a late reply without retrying', async () => {
    vi.useFakeTimers();
    try {
      const {fake, client} = mount();
      fake.handle('podvoice.music_playlists', () => new Promise(resolve => {
        setTimeout(() => {
          resolve({response: {ok: true, stale: 'rate_limited', items: FAKE_OWN_PLAYLISTS}});
        }, 15_000);
      }));
      renderHook(() => usePlaylists(), {wrapper: ({children}) => <Providers client={client}>{children}</Providers>});
      act(() => {
        client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
      });
      const tile = widget();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(screen.getByRole('button', {name: /^Musik, Find musik/})).toBe(tile);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(client.isFetching()).toBe(0);
      expect(screen.getByRole('button', {name: /^Musik, Hør igen/})).toBe(tile);
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(screen.getByRole('button', {name: /^Musik, Hør igen/})).toBe(tile);
      expect(useFindWaiting.getState().reads).toEqual({});
      expect(reads(fake).map(call => call.service)).toEqual(['music_playlists']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows covers and names from the warm reads, says when they are old, and draws a cover that fails', () => {
    const {client, fake} = mount();
    act(() => {
      client.setQueryData(findKey('recent'), {items: []});
      client.setQueryData(findKey('playlists'), {items: [...FAKE_OWN_PLAYLISTS,
        {kind: 'playlist', name: 'Fjerde liste', uri: 'spotify:playlist:AAAAAAAAAAAAAAAAAAAAAA', artwork: null}]});
    });
    expect(widget().getAttribute('aria-label')).toMatch(/^Musik, Playlister/);
    expect(shortcuts()).toEqual(FAKE_OWN_PLAYLISTS.map(row => row.name));
    const images = [...document.querySelectorAll('img')];
    expect(images.map(img => img.src)).toEqual(FAKE_OWN_PLAYLISTS.map(row => row.artwork));
    act(() => {
      useFindWaiting.setState({reads: {playlists: true}});
    });
    expect(screen.getByText('Sidst hentet')).toBeTruthy();
    const [cover, broken] = images;
    if (!cover?.parentElement || !broken?.parentElement) throw new Error('no artwork');
    const fallback = broken.parentElement;
    fireEvent.load(cover);
    expect(cover.parentElement.querySelector('[data-cover="art"]')).toBeNull();
    fireEvent.error(broken);
    expect(fallback.querySelector('img')).toBeNull();
    expect(fallback.querySelector('[data-cover="art"]')).toBeTruthy();
    expect(reads(fake)).toEqual([]);
  });
});

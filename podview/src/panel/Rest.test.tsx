import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {photoAlbum} from '../lib/ha/fixtures/photos';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {PHOTOS_REFRESH_MS} from '../lib/ha/photos';
import {transport} from '../lib/ha/transport';
import {currentScreen, resetNav, useNav} from './nav';
import {enterRest, IDLE_MS, NIGHT_WAKE_MS, OPEN_WAIT_MS, RECIPE_IDLE_MS, resetRestRound, restClock, restRound,
  useRest} from './Rest';
import {Shell} from './Shell';

function mount(finished: Record<string, unknown>[] = [], timers: Record<string, unknown>[] = []) {
  const fake = createFakeHass({confirmMs: 20});
  lastFake = fake;
  fake.handle('podvoice.timer_status', () => ({
    response: {ok: true, epoch: 'e'.repeat(32), endpoint: 'kokken', timers, finished, recent: []},
  }));
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(
    <Providers>
      <Shell />
    </Providers>,
  );
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const settle = async () => {
  for (let step = 0; step < 10; step++) await flush();
};
const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
// Ro's photo while Ro is up (built ahead or fading out, it is unseen and inert).
const photo = () => {
  const view = document.getElementById('photo-view');
  return view && !view.closest('[inert]') ? view : null;
};
// Ro opens once its first photo is decoded, or OPEN_WAIT_MS later at the latest.
const openRest = () => {
  act(() => {
    enterRest();
  });
  advance(OPEN_WAIT_MS);
};
let lastFake: ReturnType<typeof createFakeHass> | null = null;

describe('Ro on the panel', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
    resetNav();
    useRest.setState({active: false, awake: false});
    resetRestRound();
    commands.store.setState({wishes: {}});
    photoAlbum.reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rests after three minutes without a touch: the photo, the clock and the date', async () => {
    // No album link: the panel's own photo is Ro's album.
    photoAlbum.configured = false;
    mount();
    await flush();
    advance(IDLE_MS - 1000);
    expect(photo()).toBeNull();
    advance(1000 + OPEN_WAIT_MS);
    const view = photo();
    expect(view).not.toBeNull();
    const description = view?.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(description)?.textContent).toBe('Åbn dagens overblik');
    expect(screen.getByAltText('Bjerglandskab ved en sø').getAttribute('src')).toBe('ambient.webp');
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.07');
    expect(document.getElementById('photo-date')?.textContent).toBe(restClock(new Date()).date);
    expect(restClock(new Date()).date).toMatch(/^mandag .*23\. november$/);
    expect(screen.getByText('Tryk for at åbne hjemmet')).toBeTruthy();
  });

  it('on an open recipe Ro waits 30 minutes, not three (someone cooks from it)', async () => {
    mount();
    await flush();
    act(() => {
      useNav.getState().push('recipe');
    });
    fireEvent.pointerDown(document.body);
    advance(IDLE_MS + OPEN_WAIT_MS);
    expect(photo()).toBeNull();
    advance(RECIPE_IDLE_MS - IDLE_MS);
    expect(photo()).not.toBeNull();
  });

  it('any touch starts the wait again', async () => {
    mount();
    await flush();
    advance(IDLE_MS - 1000);
    fireEvent.pointerDown(document.body);
    advance(2000);
    expect(photo()).toBeNull();
    advance(IDLE_MS + OPEN_WAIT_MS);
    expect(photo()).not.toBeNull();
  });

  it('a tap wakes it to Hjem', async () => {
    mount();
    await flush();
    act(() => {
      useNav.getState().push('lights');
    });
    advance(IDLE_MS + OPEN_WAIT_MS);
    fireEvent.click(screen.getByRole('button', {name: /Tryk for at åbne hjemmet/}));
    expect(useRest.getState().active).toBe(false);
    expect(currentScreen(useNav.getState())).toBe('home');
    vi.useRealTimers();
    await waitFor(() => {
      expect(photo()).toBeNull();
    });
  });

  it('does not rest while a timer has finished or while Svar is open', async () => {
    mount([{id: 'done', name: ''}]);
    // The bridge's snapshot arrives over the websocket a moment later.
    advance(10);
    await flush();
    await flush();
    advance(IDLE_MS * 2);
    expect(photo()).toBeNull();
  });

  it('does not rest while an answer is being read', async () => {
    mount();
    await flush();
    act(() => {
      useNav.getState().push('answers');
    });
    advance(IDLE_MS * 2);
    expect(photo()).toBeNull();
  });

  it('an unreachable photo leaves the wall page’s fallback colour, the clock stays', async () => {
    photoAlbum.configured = false;
    mount();
    await flush();
    openRest();
    fireEvent.error(screen.getByAltText('Bjerglandskab ved en sø'));
    expect(screen.queryByAltText('Bjerglandskab ved en sø')).toBeNull();
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.04');
  });

  it('Ro’s music button: the room’s track with one play/pause key; a tap on the card wakes to Musik', async () => {
    mount();
    await flush();
    openRest();
    const open = screen.getByRole('button', {name: /^Åbn Musik · /});
    const player = open.closest<HTMLElement>('[data-rest-player]');
    if (!player) throw new Error('Ro has no music button');
    const card = within(player);
    expect(player.getAttribute('data-player-state')).toBe('playing');
    fireEvent.click(card.getByRole('button', {name: 'Pause'}));
    // The wish shows at once; HA's state confirms it; Ro stays.
    expect(card.getByRole('button', {name: 'Afspil'})).toBeTruthy();
    expect(lastFake?.calls.map(call => `${call.domain}.${call.service}`)).toContain('media_player.media_pause');
    expect(photo()).not.toBeNull();
    fireEvent.click(open);
    await flush();
    expect(useRest.getState().active).toBe(false);
    expect(currentScreen(useNav.getState())).toBe('music');
  });

  it('Ro’s music button is hidden at night, as on the wall page', async () => {
    vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
    mount();
    await flush();
    openRest();
    expect(screen.queryByRole('button', {name: /^Åbn Musik/})).toBeNull();
  });

  it('at night (21–07) Ro is the night screen: no photo, no cards; a tap wakes Foto-Ro, not Hjem', async () => {
    vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
    mount();
    await flush();
    openRest();
    const night = document.querySelector('[data-rest=night]');
    expect(night).not.toBeNull();
    expect(screen.queryByAltText('Bjerglandskab ved en sø')).toBeNull();
    expect(document.getElementById('photo-clock')?.textContent).toBe('22.30');
    expect(document.querySelector('[data-rest-player]')).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Vis Foto-Ro'}));
    expect(useRest.getState().active).toBe(true);
    expect(document.querySelector('[data-rest=day]')).not.toBeNull();
    expect(document.querySelector('[data-rest-player]')).not.toBeNull();
    // 30 quiet seconds later it is night again (the old wall page's rule); a touch starts the 30 s again.
    advance(NIGHT_WAKE_MS - 1000);
    fireEvent.pointerDown(document.body);
    advance(NIGHT_WAKE_MS - 1000);
    expect(document.querySelector('[data-rest=day]')).not.toBeNull();
    advance(1000);
    expect(document.querySelector('[data-rest=night]')).not.toBeNull();
  });

  it('Foto-Ro: the 168-px clock »12.04«, the date and the weather at the top right', async () => {
    mount();
    await flush();
    openRest();
    await flush();
    expect(document.getElementById('photo-clock')?.className).toContain('text-[168px]');
    const weather = document.querySelector('[data-rest-weather]');
    expect(weather?.textContent).toBe('7°Let skyet');
  });

  it('a running timer is the activity card on the left, with the arrow (no key), and opens Timer', async () => {
    mount([], [{id: 'pasta', name: 'Pasta', seconds_left: 222, state: 'active', duration_seconds: 300}]);
    advance(10);
    await flush();
    await flush();
    openRest();
    await flush();
    const card = document.querySelector<HTMLElement>('[data-rest-activity=timer]');
    if (!card) throw new Error('no activity card');
    expect(card.textContent).toContain('tæller ned');
    // Only music and radio have a key; the activity card is one press that opens its page.
    expect(within(card).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(card).getByRole('button'));
    expect(useRest.getState().active).toBe(false);
    expect(currentScreen(useNav.getState())).toBe('timers');
  });

  it('a finished timer on Ro says »Tiden er gået« once (G7 #16)', async () => {
    mount([{id: 'done', name: 'Pasta'}]);
    advance(10);
    await flush();
    await flush();
    openRest();
    await flush();
    const card = document.querySelector<HTMLElement>('[data-rest-activity=timer]');
    if (!card) throw new Error('no activity card');
    // The primary line says it; the context is the timer's name only (it doubled before).
    expect(card.textContent.match(/tiden er gået/gi)).toHaveLength(1);
  });

  it('»Vælg musik« on Ro opens Find musik (G7: every »Vælg musik« does)', async () => {
    mount();
    await flush();
    act(() => {
      lastFake?.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
      if (lastFake) transport.setHass(lastFake.hass);
      enterRest();
    });
    await flush();
    fireEvent.click(screen.getByRole('button', {name: 'Åbn Find musik · Vælg musik'}));
    await flush();
    expect(currentScreen(useNav.getState())).toBe('find');
  });

  it('dims at night (21–07 Copenhagen): only the clock', () => {
    expect(restClock(new Date('2026-11-23T20:30:00Z'))).toMatchObject({time: '21.30', night: true});
    expect(restClock(new Date('2026-11-23T05:59:00Z'))).toMatchObject({time: '06.59', night: true});
    expect(restClock(new Date('2026-11-23T06:00:00Z'))).toMatchObject({time: '07.00', night: false});
  });
  it('the shared album: the newest photo first, read when Ro opens and every 15 minutes; a new photo shows at once',
    async () => {
      // The 15-minute read is an interval.
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
      vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
      mount();
      await flush();
      openRest();
      await flush();
      const shown = () => document.querySelector('[data-photo]')?.getAttribute('data-photo');
      // With an album the stock photo never shows, not even before the album's first answer.
      expect(screen.queryByAltText('Bjerglandskab ved en sø')).toBeNull();
      await settle();
      expect(shown()).toBe('A-4');
      expect(screen.getAllByAltText('Billede fra HA podview').length).toBeGreaterThan(0);
      const reads = () => lastFake?.calls.filter(call => call.service === 'photos').length ?? 0;
      const opened = reads();
      expect(opened).toBeGreaterThan(0);
      // Ro's opening read asks the integration to poll iCloud (by day, at most every 5 minutes: photos.py).
      expect(lastFake?.calls.filter(call => call.service === 'photos' && call.data.opened === true)).toHaveLength(1);
      photoAlbum.add('A-new');
      advance(PHOTOS_REFRESH_MS);
      await settle();
      expect(reads()).toBe(opened + 1);
      // The 15-minute read brings the new photo: it shows at once, not after the photo on screen.
      expect(shown()).toBe('A-new');
      // The push: the integration's poll finds a photo (its sensor's revision changes) and Ro shows it at once,
      // without waiting for the 15-minute read or the carousel's 20 s.
      advance(5_000);
      photoAlbum.add('A-pushed');
      act(() => {
        photoAlbum.poll();
        if (lastFake) transport.setHass(lastFake.hass);
      });
      await settle();
      expect(reads()).toBe(opened + 2);
      expect(shown()).toBe('A-pushed');
      // Offline: a read that fails keeps the album, with no error on Ro.
      if (lastFake) lastFake.mode = 'refuse';
      advance(PHOTOS_REFRESH_MS);
      await settle();
      expect(shown()).toBeTruthy();
      expect(document.querySelector('[data-rest=day]')?.textContent).not.toMatch(/fejl|kunne ikke/i);
    });

  it('without an album link Ro keeps the panel\'s own photo', async () => {
    photoAlbum.configured = false;
    mount();
    await flush();
    openRest();
    await flush();
    await settle();
    expect(lastFake?.calls.some(call => call.service === 'photos')).toBe(true);
    expect(screen.getByAltText('Bjerglandskab ved en sø')).toBeTruthy();
  });

  // The lock (2.1.55): Ro must never be an invisible layer that takes taps. Every interrupted path ends with no Ro
  // that is a target unless it is the one shown.
  const restLayers = () => [...document.querySelectorAll<HTMLElement>('.group\\/rest')];
  const targets = () => restLayers().filter(node => node.style.pointerEvents !== 'none' && !node.closest('[inert]'));

  it('lock: a tap on Ro mid-fade wakes it, and from that tap Ro takes no taps until it is gone', async () => {
    mount();
    await flush();
    openRest();
    fireEvent.click(screen.getByRole('button', {name: /Tryk for at åbne hjemmet/}));
    expect(useRest.getState().active).toBe(false);
    expect(targets()).toEqual([]);
    vi.useRealTimers();
    await waitFor(() => {
      expect(restLayers()).toEqual([]);
    });
  });

  it('lock: the idle timer\'s Ro, then a tap: the same', async () => {
    mount();
    await flush();
    advance(IDLE_MS + OPEN_WAIT_MS);
    expect(targets()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', {name: /Tryk for at åbne hjemmet/}));
    expect(targets()).toEqual([]);
  });

  it('lock: Ro, Hjem, Ro again within 3 s: one Ro, the shown one, is the only target', async () => {
    mount();
    await flush();
    openRest();
    fireEvent.click(screen.getByRole('button', {name: /Tryk for at åbne hjemmet/}));
    advance(300);
    openRest();
    expect(useRest.getState().active).toBe(true);
    expect(targets()).toHaveLength(1);
    expect(targets()[0]?.dataset.place).toBe('center');
    fireEvent.click(screen.getByRole('button', {name: /Tryk for at åbne hjemmet/}));
    expect(targets()).toEqual([]);
  });

  it('lock: a wake before Ro\'s photo is decoded means Ro never opens', async () => {
    mount();
    await flush();
    act(() => {
      enterRest();
      useRest.getState().wake();
    });
    advance(OPEN_WAIT_MS * 2);
    expect(useRest.getState().active).toBe(false);
    expect(restLayers()).toEqual([]);
  });

  it('lock: a sheet opened while Ro opens leaves no target behind it', async () => {
    mount();
    await flush();
    act(() => {
      enterRest();
      useNav.getState().push('lights');
    });
    advance(OPEN_WAIT_MS);
    fireEvent.click(screen.getByRole('button', {name: /Tryk for at åbne hjemmet/}));
    expect(targets()).toEqual([]);
    expect(currentScreen(useNav.getState())).toBe('home');
  });

  it('the clock runs every minute, aligned to the minute, for as long as Ro is shown', async () => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:30Z'));
    mount();
    await flush();
    openRest();
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.04');
    advance(30_000);
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.05');
    advance(17 * 60_000);
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.22');
  });

  it('Ro resumes on the photo it showed, for a full 20 s, then goes on with the same round', async () => {
    mount();
    await flush();
    openRest();
    await settle();
    const shown = () => document.querySelector('[data-photo]')?.getAttribute('data-photo');
    const key = (photo: {id?: string; src: string} | undefined) => photo?.id ?? photo?.src;
    advance(20_000);
    const b = shown();
    const round = restRound();
    expect(round && key(round.order[round.at])).toBe(b);
    const c = round ? key(round.order[round.at + 1]) : undefined;
    expect(c).toBeTruthy();
    advance(5_000);
    // B is on screen; a tap (by accident) wakes to Hjem.
    fireEvent.click(screen.getByRole('button', {name: /Tryk for at åbne hjemmet/}));
    vi.useRealTimers();
    await waitFor(() => {
      expect(restLayers()).toEqual([]);
    });
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    openRest();
    // B again at once, for a full 20 s from the reopening (not the 15 s left of its old turn), then C.
    expect(shown()).toBe(b);
    advance(19_000);
    expect(shown()).toBe(b);
    advance(1_000);
    expect(shown()).toBe(c);
  });
});

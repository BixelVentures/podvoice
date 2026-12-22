import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {currentScreen, useNav, resetNav, routeArea} from './nav';
import {AUTO_RETURN_MS} from './svar-present';
import {HOLD_MS} from '../ui/Topbar';
import {PREVIOUS_KEEP_MS, Shell, OFFLINE_TEXT, WARM_KEEP_MS} from './Shell';
import {FAILURE, resetWallTalk, useWallTalk} from './wall-talk';

let fake: FakeHass;

function mount(config: Record<string, unknown> = {}) {
  // Only this test's fake feeds the transport (an earlier test's fake may still publish late effects).
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  transport.setPanel({...FAKE_PANEL, config: {...FAKE_PANEL.config, ...config}});
  transport.setHass(fake.hass);
  // Each test starts from an empty cache (test/setup.ts): write everything, as a page that wakes up does.
  transport.resync();
  return render(
    <Providers>
      <Shell />
    </Providers>,
  );
}

const home = () => screen.getByRole('heading', {level: 1, name: 'Køkkenalrum'});

describe('PodView HA panel', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
  });

  it('shows the room from HA areas with its tiles, all from HA data', async () => {
    mount();
    expect(home()).toBeTruthy();
    // The top of the player names where the music plays (»Køkkenalrum ⌄«) and opens »Afspil på«.
    expect(screen.getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'})).toBeTruthy();
    // The player owns the room's track. Musik opens Find musik regardless of how far its catalogue has loaded.
    expect(screen.getByRole('button', {name: /^Vis kø · Holocene af Bon Iver/})).toBeTruthy();
    const music = await screen.findByRole('button', {name: /^Musik, (Forslag|Find musik|Playlister|Hør igen)/});
    expect(music.getAttribute('data-opens')).toBe('find');
    expect(screen.getByRole('button', {name: /^Lys, Tændt.*Natlys/})).toBeTruthy();
    expect(await screen.findByRole('button', {name: /Timer.*Start en timer/})).toBeTruthy();
    // The aside shows the room's own speaker with its HA state.
    expect(screen.getByRole('article', {name: 'Køkkenalrum: Spiller'})).toBeTruthy();
  });

  it('shows the wall’s own room (its URL) and that room’s speaker; »Afspil på« chooses no room', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'}));
    const sheet = await screen.findByRole('dialog', {name: 'Afspil på'});
    expect(within(sheet).queryAllByRole('radio')).toHaveLength(0);
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    act(() => {
      useNav.getState().setRouteRoom('stue');
    });
    expect(screen.getByRole('heading', {level: 1, name: 'Stue'})).toBeTruthy();
    expect(screen.getByRole('article', {name: 'Stue: På pause'})).toBeTruthy();
  });

  it('Lys: a tap shows the wish at once, HA confirms it, and nothing is ever inert', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', {name: /Lys/}));
    await user.click(await screen.findByRole('button', {name: /^Lamper/}));
    const lamp = await screen.findByRole('switch', {name: 'Tænd Køkkenø'});
    await user.click(lamp);
    expect(screen.getByRole<HTMLInputElement>('switch', {name: 'Sluk Køkkenø'}).checked).toBe(true);
    expect(fake.calls.at(-1)).toMatchObject({domain: 'light', service: 'turn_on', entityId: 'light.kokken_o'});
    await waitFor(() => {
      expect(fake.hass.states['light.kokken_o']?.state).toBe('on');
    });
    await waitFor(() => {
      expect(commands.store.getState().wishes['light.kokken_o:power']).toBeUndefined();
    });
    // The answer card's hidden parts are inert by the wall page's design (AnswerCard.tsx), and so are the stack's
    // screens that are not shown (G7 #19); the shown screen and everything else never are.
    expect([...document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center]))')]).toEqual([]);
    expect(document.querySelector('[data-place=center]')?.hasAttribute('inert')).toBe(false);
    expect(document.querySelector('[data-screen=home]')?.hasAttribute('inert')).toBe(true);
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it('Musik: pause shows at once; the next tap is never blocked', async () => {
    const user = userEvent.setup();
    mount();
    const aside = screen.getByRole('complementary', {name: 'Rummets musik'});
    await user.click(within(aside).getByRole('button', {name: 'Pause'}));
    expect(within(aside).getByRole('button', {name: 'Afspil'})).toBeTruthy();
    await user.click(within(aside).getByRole('button', {name: 'Afspil'}));
    expect(fake.calls.filter(call => call.domain === 'media_player').map(call => call.service)).toEqual([
      'media_pause', 'media_play']);
    await user.click(within(aside).getByRole('button', {name: 'Næste'}));
    await waitFor(() => {
      expect(within(aside).getByText('Re: Stacks')).toBeTruthy();
    });
  });

  it('Musik: an unconfirmed tap ends as an honest unknown, never resent', async () => {
    const user = userEvent.setup();
    mount();
    fake.mode = 'refuse';
    const aside = screen.getByRole('complementary', {name: 'Rummets musik'});
    await user.click(within(aside).getByRole('button', {name: 'Pause'}));
    expect(await within(aside).findByText('Blev afvist · Home Assistant tillader ikke handlingen')).toBeTruthy();
    expect(fake.calls.filter(call => call.domain === 'media_player')).toHaveLength(1);
  });

  it('Vejr: the weather entity and its pushed forecasts through the existing weather screen', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', {name: /^Vejr, Let skyet/}));
    expect(await screen.findByText('De næste dage')).toBeTruthy();
    expect(screen.getByRole('heading', {level: 1, name: 'Vejr'})).toBeTruthy();
    // One subscription per forecast type (Hjem's tile and Vejr share it); no service call is ever made for them.
    const subscribed = fake.ws.filter(message => message.type === 'weather/subscribe_forecast');
    expect(subscribed.map(message => message.forecast_type).sort()).toEqual(['daily', 'hourly']);
    expect(fake.calls.filter(call => call.service === 'get_forecasts')).toEqual([]);
    // A state update of the entity does not fetch again.
    act(() => {
      fake.patch('weather.forecast_hjem', null, {temperature: 8.1});
    });
    expect(fake.ws.filter(message => message.type === 'weather/subscribe_forecast')).toHaveLength(2);
  });

  it('Timer: starts on the bridge and shows the bridge’s timer', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', {name: /Timer/}));
    // A preset fills the draft (old wall »Ny timer«); »Start timer« starts it.
    await user.click(await screen.findByRole('button', {name: '3 min'}));
    expect(screen.getByRole('status', {name: 'Valgt tid'}).textContent).toBe('3:00');
    expect(fake.calls.filter(call => call.service === 'timer_command_v2')).toEqual([]);
    await user.click(screen.getByRole('button', {name: 'Start timer'}));
    expect(fake.calls.find(call => call.service === 'timer_command_v2')?.data).toMatchObject({
      endpoint: 'kokken', action: 'start', seconds: 180, epoch: 'e'.repeat(32)});
    expect(await screen.findByRole('article', {name: /^Timer · /})).toBeTruthy();
  });

  it('Back returns to Hjem', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', {name: /Lys/}));
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    await waitFor(() => {
      expect(screen.queryByRole('button', {name: 'Tilbage'})).toBeNull();
    });
    expect(home()).toBeTruthy();
  });

  it('holding Tilbage goes to Hjem from any depth; a tap goes one back (the owner, 6 Dec)', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      useNav.getState().push('music');
      useNav.getState().push('answers');
    });
    const key = await screen.findByRole('button', {name: 'Tilbage'});
    await user.pointer({keys: '[MouseLeft>]', target: key});
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, HOLD_MS + 100));
    });
    await user.pointer({keys: '[/MouseLeft]', target: key});
    await waitFor(() => {
      expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home']);
    });
    act(() => {
      useNav.getState().push('music');
      useNav.getState().push('answers');
    });
    await user.click(await screen.findByRole('button', {name: 'Tilbage'}));
    expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home', 'find']);
  });

  it('keeps the current screen during start and follows engine phases without reopening Svar', () => {
    const {container} = mount();
    for (const [phase, label] of [['starting', 'Starter …'], ['listening', 'Tal nu'],
      ['thinking', 'Jeg tænker'], ['speaking', 'Jeg svarer'], ['followup', 'Jeg lytter igen']] as const) {
      act(() => { useWallTalk.setState({phase, failure: null}); });
      expect(currentScreen(useNav.getState())).toBe('home');
      expect(container.querySelector('#chad-panel-action')?.textContent).toContain(label);
      expect(container.querySelector('#open-talk')).toBeNull();
      expect(container.querySelector('#panel-mini-player')).toBeTruthy();
    }
    act(() => { resetWallTalk(); });
    expect(container.querySelector('#open-talk')).toBeTruthy();
  });

  it('a reason that stands leaves the screen when the user goes to another one', () => {
    const {container} = mount();
    act(() => { useWallTalk.setState({phase: 'failed', failure: FAILURE.noCredit}); });
    const chad = () => container.querySelector('#chad-panel-action')?.textContent ?? '';
    expect(chad()).toContain('Saldoen hos OpenAI er brugt.');
    expect(chad()).toContain('Prøv igen');
    act(() => { useNav.getState().push('recipes'); });
    expect(useWallTalk.getState()).toEqual({phase: 'idle', failure: null});
    expect(chad()).not.toContain('Saldoen');
  });

  it.each([
    {secure: true, failure: FAILURE.micUnavailable},
    {secure: false, failure: FAILURE.micHttps},
  ])('one tap on Chad explains blocked capture in place (secure context $secure)', async ({secure, failure}) => {
    vi.stubGlobal('isSecureContext', secure);
    try {
      const user = userEvent.setup();
      mount();
      await user.click(screen.getByRole('button', {name: 'Tal med Chad'}));
      expect(await screen.findByText(failure)).toBeTruthy();
      if (!secure) {
        expect(screen.getByText(/Åbn Home Assistant via HTTPS/)).toBeTruthy();
        await user.click(screen.getByRole('button', {name: 'Luk beskeden'}));
        expect(useWallTalk.getState().phase).toBe('idle');
      }
      expect(screen.queryByText('Tal nu')).toBeNull();
      expect(currentScreen(useNav.getState())).toBe('home');
      act(() => { resetWallTalk(); });
      await user.click(screen.getByRole('button', {name: /^Se tidligere svar/}));
      expect(currentScreen(useNav.getState())).toBe('answers');
      expect(useWallTalk.getState().phase).toBe('idle');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps only Hjem, the current and the previous screen mounted; others are built on a visit', async () => {
    const user = userEvent.setup();
    mount();
    const mounted = () =>
      [...document.querySelectorAll<HTMLElement>('[data-screen]')].map(node => node.dataset.screen);
    expect(mounted()).toEqual(['home']);
    await user.click(screen.getByRole('button', {name: /^Lys/}));
    expect(mounted()).toEqual(['home', 'lights']);
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    await user.click(screen.getByRole('button', {name: /^Vis kø/}));
    // Lys is no longer current or previous: let go at once; Hjem is the previous screen.
    expect(mounted()).toEqual(['home', 'find']);
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(mounted()).toEqual(['home', 'find']);
    // The previous screen is let go after a while without a visit.
    act(() => {
      useNav.getState().forget('find');
    });
    expect(mounted()).toEqual(['home']);
    expect(PREVIOUS_KEEP_MS).toBeGreaterThanOrEqual(30_000);
    expect(document.querySelector('[inert]:not([data-screen]:not([data-place=center]))')).toBeNull();
  });

  it('a finger on a tile builds its screen before the release; a tile left alone lets it go', () => {
    vi.useFakeTimers();
    try {
      mount();
      const tile = screen.getByRole('button', {name: /^Lys/});
      act(() => {
        tile.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}));
      });
      const lights = document.querySelector('[data-screen="lights"]');
      expect(lights?.getAttribute('data-place')).toBe('after');
      expect(lights?.getAttribute('aria-hidden')).toBe('true');
      act(() => {
        vi.advanceTimersByTime(WARM_KEEP_MS + 10);
      });
      expect(document.querySelector('[data-screen="lights"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns to Hjem in the URL\'s room after the configured idle time', () => {
    vi.useFakeTimers();
    try {
      mount({idle_home_seconds: 30});
      act(() => {
        useNav.getState().setRouteRoom('kokken');
        useNav.getState().setRoom('stue');
        useNav.getState().push('lights');
      });
      act(() => {
        vi.advanceTimersByTime(29_000);
      });
      expect(useNav.getState().stack).toHaveLength(2);
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(useNav.getState().stack).toHaveLength(1);
      expect(screen.getByRole('heading', {level: 1, name: 'Køkkenalrum'})).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('an open recipe and Find musik stay where they are when the idle time runs out; Svar goes back by itself', () => {
    vi.useFakeTimers();
    try {
      mount({idle_home_seconds: 30});
      // Svar is not held by the idle time: it always goes back to the screen under it 20 s after the last touch
      // (svar-present.tsx, owner 2 Dec »Ja, altid 20 s«).
      act(() => {
        useNav.getState().push('weather');
        useNav.getState().push('answers');
      });
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
      act(() => {
        vi.advanceTimersByTime(AUTO_RETURN_MS + 100);
      });
      expect(currentScreen(useNav.getState())).toBe('weather');
      for (const kept of ['recipe', 'find'] as const) {
        act(() => {
          useNav.getState().home();
          useNav.getState().push(kept);
        });
        fireEvent.pointerDown(document.body);
        fireEvent.pointerUp(document.body);
        act(() => {
          vi.advanceTimersByTime(31_000);
        });
        expect(currentScreen(useNav.getState())).toBe(kept);
      }
      // Any other screen goes back to Hjem.
      act(() => {
        useNav.getState().home();
        useNav.getState().push('weather');
      });
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
      act(() => {
        vi.advanceTimersByTime(31_000);
      });
      expect(currentScreen(useNav.getState())).toBe('home');
    } finally {
      vi.useRealTimers();
    }
  });

  it('the idle time never closes an open sheet or a command on its way; Hjem comes once they are done', async () => {
    const user = userEvent.setup();
    const wait = (ms: number) => act(() => new Promise(resolve => setTimeout(resolve, ms)));
    mount({idle_home_seconds: 1});
    act(() => {
      useNav.getState().push('weather');
    });
    await user.click(screen.getByRole('button', {name: /Skærm og enhed$/}));
    const sheet = await screen.findByRole('dialog', {name: 'Skærm og enhed'});
    await wait(1500);
    expect(currentScreen(useNav.getState())).toBe('weather');
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', {name: 'Skærm og enhed'})).toBeNull();
    });
    // A command on its way (sent, HA has not shown its effect yet): it waits for it too.
    act(() => {
      commands.store.setState({wishes: {'light.kokken_loft:power': {key: 'light.kokken_loft:power',
        entityId: 'light.kokken_loft', value: true, phase: 'awaiting', seq: 1, reason: '', answeredAt: 1,
        sentAt: 1}}});
    });
    await wait(1500);
    expect(currentScreen(useNav.getState())).toBe('weather');
    act(() => {
      commands.store.setState({wishes: {}});
    });
    await waitFor(() => {
      expect(currentScreen(useNav.getState())).toBe('home');
    }, {timeout: 4000});
  }, 20_000);

  it('takes the room from the panel URL, else the integration\'s default area, else the main room', () => {
    expect(routeArea({prefix: '/podview', path: '/stue'})).toBe('stue');
    expect(routeArea({prefix: '/podview', path: ''})).toBeNull();
    expect(routeArea({prefix: '/podview', path: '/../x y'})).toBeNull();
    mount({default_area: 'stue'});
    expect(screen.getByRole('heading', {level: 1, name: 'Stue'})).toBeTruthy();
    act(() => {
      useNav.getState().setRouteRoom('kokken');
    });
    expect(screen.getByRole('heading', {level: 1, name: 'Køkkenalrum'})).toBeTruthy();
    act(() => {
      useNav.getState().setRouteRoom('gone');
    });
    expect(screen.getByRole('heading', {level: 1, name: 'Stue'})).toBeTruthy();
  });

  it('uses the weather entity the integration\'s options name', () => {
    mount({weather_entity: 'weather.not_in_ha'});
    // Unknown to HA: the first weather entity HA has.
    expect(screen.getByRole('button', {name: /^Vejr, Let skyet/})).toBeTruthy();
  });

  it('without a link: the topbar says so, no row is added, and a tap says it was not sent', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', {name: /^Lys/}));
    await user.click(await screen.findByRole('button', {name: /^Lamper/}));
    act(() => {
      fake.setConnected(false);
    });
    // G7 #1: offline never adds a row above the grid; the topbar's Svar key is the signal.
    expect(screen.getAllByText(OFFLINE_TEXT)).toHaveLength(1);
    expect(screen.queryByText(/Sidst kendt/)).toBeNull();
    expect(document.querySelector('[data-link]')?.getAttribute('data-link')).toBe('offline');
    await user.click(screen.getByRole('switch', {name: /Køkkenø/}));
    expect(await screen.findByText('Ikke sendt – ingen forbindelse')).toBeTruthy();
    expect(screen.queryByText(/Ikke bekræftet/)).toBeNull();
    expect(fake.calls.filter(call => call.domain === 'light')).toHaveLength(0);
    act(() => {
      fake.setConnected(true);
    });
    await waitFor(() => {
      expect(screen.queryByText(OFFLINE_TEXT)).toBeNull();
    });
  });

  it('Timer: pushed by the bridge, never polled; a tap on one timer never shows on another', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', {name: /^Timer/}));
    await user.click(await screen.findByRole('button', {name: '3 min'}));
    await user.click(screen.getByRole('button', {name: 'Start timer'}));
    // A second timer, started by voice: the bridge pushes it.
    await act(async () => {
      await fake.hass.callService('podvoice', 'timer_command_v2', {endpoint: 'kokken', epoch: 'e'.repeat(32),
        request_id: 'voice', action: 'start', seconds: 300, name: 'Pasta'}, undefined, false, true);
    });
    // The bridge pushes its snapshot to the subscription (as the integration's timer bridge does on a native event).
    const status = await fake.hass.callWS({type: 'podvoice/timer_read', endpoint: 'kokken'});
    act(() => {
      for (const {message, push} of fake.subscriptions.values())
        if (message.type === 'podvoice/timer_subscribe') push(status);
    });
    await waitFor(() => {
      expect([...document.querySelectorAll('[data-timer-id]')].length).toBe(2);
    });
    // +1 min on one timer shows only on that one.
    const [first, second] = screen.getAllByRole('article', {name: /^Timer · /});
    if (first && second) {
      await user.click(within(first).getByRole('button', {name: '1 minut mere'}));
      expect(second.getAttribute('aria-busy')).not.toBe('true');
    }
    expect(fake.calls.filter(call => call.service === 'timer_status')).toEqual([]);
    const subscriptions = fake.ws.filter(message => message.type === 'podvoice/timer_subscribe');
    expect(subscriptions).toHaveLength(1);
    await waitFor(() => {
      expect(Object.keys(commands.store.getState().wishes)).toEqual([]);
    });
  });
});

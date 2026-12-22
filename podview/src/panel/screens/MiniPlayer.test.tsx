import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {FAKE_STATIONS} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {lastKnownPlayers, playKey} from '../../lib/ha/media';
import {resetSpeakers, useSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {Topbar} from '../../ui';
import {currentScreen, resetNav, useNav} from '../nav';
import {MiniPlayer} from './MiniPlayer';
import {resetLastStation} from './radio-now';

const speaker = 'media_player.kokkenalrum';

function mount(state = 'playing', attributes: Record<string, unknown> = {}, station = false) {
  const fake = createFakeHass({confirmMs: 50});
  fake.patch(speaker, state, attributes);
  if (station) {
    fake.subscribers.set('podvoice/radio_subscribe', () => ({
      ok: true, available: true, enabled: true, blocked: [], state: 'playing', station_id: 'p3', target_id: 'kitchen',
      source_kind: 'radio', volume_percent: null, actions: ['stop'], stations: FAKE_STATIONS,
      targets: [{id: 'kitchen', name: 'Køkkenalrum', available: true, selectable: true, default: true,
        entity_id: speaker}],
    }));
  }
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><MiniPlayer /></Providers>);
  // The HA room registry is a read, independent of any tap.
  return () => fake.calls.filter(call => call.service !== 'speaker_rooms');
}

describe('Topbar mini player', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    resetLastStation();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
  });

  it('leaves room for weather when reading an answer and follows active playback without changing the controls', () => {
    const fake = createFakeHass();
    fake.patch(speaker, 'idle', {media_title: 'Old title'});
    transport.setPanel(FAKE_PANEL);
    transport.setHass(fake.hass);
    transport.resync();
    render(<Providers>
      <Topbar heading="Vejr" onRest={() => undefined} clock="18.34" date="Fre. 18. dec."
        chad={{phase: 'ready', inPanel: false, onPress: () => undefined}}
        svar={{current: false, onPress: () => undefined}}
        timer={{count: '3:42', name: 'Pasta', left: 0.5, onPress: () => undefined}}
        weather={{temperature: '7°', condition: 'Let skyet', glyph: 'cloud'}} onWeather={() => undefined}
        mini={weather => <MiniPlayer activeOnly>{weather}</MiniPlayer>} />
    </Providers>);
    const mini = () => document.querySelector('#mini-player');
    const weather = () => screen.queryByRole('button', {name: /^Vejr:/});
    const timer = screen.getByRole('button', {name: /^Timer /});
    const chad = screen.getByRole('button', {name: 'Tal med Chad'});
    const update = (state: string, title?: string) => {
      act(() => {
        fake.patch(speaker, state, {media_title: title, media_content_id: undefined});
        transport.setHass(fake.hass);
      });
    };
    expect(mini()).toBeNull();
    expect(weather()).toBeTruthy();
    for (const phase of ['buffering', 'playing', 'paused']) {
      update(phase, 'Holocene');
      expect(mini()?.textContent).toContain('Holocene');
      expect(weather()).toBeNull();
      expect(screen.getByRole('button', {name: /^Timer /})).toBe(timer);
      expect(screen.getByRole('button', {name: 'Tal med Chad'})).toBe(chad);
    }
    update('buffering');
    expect(mini()).toBeTruthy();
    expect(screen.queryByText('Vælg musik')).toBeNull();
    update('paused');
    expect(mini()).toBeNull();
    expect(weather()).toBeTruthy();
    // The running timer is written like a clock too; the time of day stands beside it.
    expect([...document.querySelectorAll('[data-clock-time]')].map(time => time.textContent)).toContain('18.34');
    expect(fake.calls.filter(call => call.service !== 'speaker_rooms')).toHaveLength(0);
  });

  it('keeps track, room and low volume together and separates each transport tap from navigation', async () => {
    const user = userEvent.setup();
    const actions = mount('playing', {volume_level: 0.08});
    expect(document.querySelector('#mini-player')?.classList.contains('h-12')).toBe(true);
    expect(screen.getByText('8 % · Køkkenalrum')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Pause'}));
    expect(screen.getByText('Venter… · Køkkenalrum')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Afspil'}));
    expect(actions().map(call => [call.entityId, call.service])).toEqual([
      [speaker, 'media_pause'], [speaker, 'media_play'],
    ]);
    expect(currentScreen(useNav.getState())).toBe('home');
    await user.click(screen.getByRole('button', {name: /^Åbn afspiller · Holocene/}));
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
    expect(actions()).toHaveLength(2);
  });

  it('offers only the music shortcut while there is no destination', async () => {
    const fake = createFakeHass();
    fake.removeEntities([speaker, 'media_player.stue']);
    transport.setPanel(FAKE_PANEL);
    transport.setHass(fake.hass);
    transport.resync();
    render(<Providers><MiniPlayer /></Providers>);
    expect(screen.queryByText('Ingen højttaler')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', {name: 'Vælg musik'}));
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(fake.calls.filter(call => call.service !== 'speaker_rooms')).toHaveLength(0);
  });

  it('opens Find musik without starting the idle speaker', async () => {
    const actions = mount('idle', {media_title: undefined, media_content_id: undefined});
    expect(screen.getByText('Køkkenalrum')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: 'Vælg musik'}));
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(actions()).toHaveLength(0);
  });

  it('shows the selected track during a start without adding a second action on the old track', async () => {
    useSpeakers.setState({pending: {to: speaker, key: 'start', seq: 1, source: 'find', title: 'Skinny Love',
      artist: 'Bon Iver', uri: 'spotify:track:1', artwork: null, kind: 'music'}});
    const actions = mount();
    expect(screen.getByText('Starter… · Køkkenalrum')).toBeTruthy();
    expect(screen.getByText('Skinny Love')).toBeTruthy();
    await userEvent.click(screen.getByRole('button'));
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
    expect(actions()).toHaveLength(0);
  });

  it('never retries a play request with unknown outcome when opening the full player', async () => {
    const actions = mount('paused');
    const key = playKey(speaker);
    act(() => {
      commands.store.setState({wishes: {[key]: {key, entityId: speaker, value: 'playing', phase: 'unknown',
        seq: 1, reason: '', answeredAt: 0, sentAt: Date.now()}}});
    });
    expect(screen.getByText('Ikke bekræftet · Køkkenalrum')).toBeTruthy();
    await userEvent.click(screen.getByRole('button'));
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
    expect(actions()).toHaveLength(0);
  });

  it('stops the confirmed station through Radio without sending a speaker pause', async () => {
    const actions = mount('playing', {podconnect_source: 'radio'}, true);
    await userEvent.click(await screen.findByRole('button', {name: 'Stop radio'}));
    expect(actions()).toMatchObject([{domain: 'podvoice', service: 'radio_command', data: {action: 'stop'}}]);
    expect(currentScreen(useNav.getState())).toBe('home');
  });

  it.each([
    ['unavailable', {}, 'Offline', 'find'],
    ['playing', {podconnect_account: 'other'}, 'Anden konto', 'find'],
    ['playing', {podconnect_source: 'radio'}, 'Radio uafklaret', 'radio'],
    ['paused', {supported_features: 0, volume_level: 0}, 'Lydløs', 'find'],
  ] as const)('keeps navigation without transport when %s and %s', async (state, attrs, status, route) => {
    const actions = mount(state, attrs);
    expect(screen.getByText(status + ' · Køkkenalrum')).toBeTruthy();
    await userEvent.click(screen.getByRole('button'));
    expect(currentScreen(useNav.getState())).toBe(route);
    expect(actions()).toHaveLength(0);
  });
});

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {lastKnownPlayers} from '../../lib/ha/media';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {currentScreen, resetNav, useNav} from '../nav';
import {stopWallTalk} from '../wall-talk';
import {MiniPlayer} from './MiniPlayer';

vi.mock('../wall-talk', () => ({stopWallTalk: vi.fn()}));

beforeEach(() => {
  vi.clearAllMocks();
  resetNav();
  resetSpeakers();
  commands.store.setState({wishes: {}});
  lastKnownPlayers.setState({models: {}});
});

function mount(empty = false) {
  const fake = createFakeHass({confirmMs: 50});
  fake.patch('media_player.kokkenalrum', empty ? 'idle' : 'playing',
    empty ? {media_title: undefined, media_content_id: undefined} : {volume_level: 0.3});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><MiniPlayer inPanel /></Providers>);
  return () => fake.calls.filter(call => call.service !== 'speaker_rooms').map(call => call.service);
}

it('keeps the conversation during pause and play, ending it only when the title opens the player', async () => {
  const actions = mount();
  expect(document.querySelector('#mini-player')).toBeNull();
  expect(document.querySelector('#panel-mini-player')?.classList.contains('h-[72px]')).toBe(true);
  expect(screen.getByText('Bon Iver')).toBeTruthy();
  expect(document.querySelector('[data-music-chevron]')).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', {name: 'Pause'}));
  await user.click(screen.getByRole('button', {name: 'Afspil'}));
  expect(currentScreen(useNav.getState())).toBe('home');
  expect(stopWallTalk).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', {name: /^Åbn afspiller · Holocene/}));
  expect(stopWallTalk).toHaveBeenCalledOnce();
  expect(currentScreen(useNav.getState())).toBe('find');
  expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
  expect(actions()).toEqual(['media_pause', 'media_play']);
});

it('offers only Vælg musik on an empty speaker and goes straight to Lyt nu without playback', async () => {
  const actions = mount(true);
  const shortcut = screen.getByRole('button');
  expect(shortcut.textContent).toBe('Vælg musik');
  expect(shortcut.querySelector('[data-music-chevron]')).toBeTruthy();
  await userEvent.click(shortcut);
  expect(stopWallTalk).toHaveBeenCalledOnce();
  expect(currentScreen(useNav.getState())).toBe('find');
  expect(useNav.getState().findPages).toEqual([]);
  expect(actions()).toEqual([]);
});

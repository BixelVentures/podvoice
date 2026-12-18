import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {resetFindChoices} from '../../lib/ha/find-music';
import {FAKE_OWN_PLAYLISTS, FAKE_TRACKS} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';

beforeEach(() => {
  resetNav();
  resetSpeakers();
  resetFindChoices();
  commands.store.setState({wishes: {}});
});

function open() {
  const fake = createFakeHass({confirmMs: 50});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => { useNav.getState().push('find'); });
  const starts = () => fake.calls.filter(call => call.service === 'play_media');
  return {fake, starts, user: userEvent.setup()};
}

it('opens a playlist without sending a command, then starts the chosen track just once', async () => {
  const {fake, starts, user} = open();
  const shortcuts = await screen.findByRole('region', {name: 'Genveje'});
  expect(fake.calls.some(call => call.service === 'music_collection')).toBe(false);
  await user.click(within(shortcuts).getByRole('button', {name: /^Åbn Fredagsbar/}));
  const songs = await screen.findByRole('group', {name: 'Sange'});
  expect(starts()).toHaveLength(0);
  expect(fake.calls.filter(call => call.service === 'music_collection').map(c => c.data))
    .toEqual([{uri: FAKE_OWN_PLAYLISTS[0]?.uri, offset: 0}]);
  await user.click(within(songs).getByRole('button', {name: 'Afspil Flume · Bon Iver'}));
  expect(starts().map(c => c.data.media_content_id)).toEqual([FAKE_TRACKS[2]?.uri]);
  await user.click(screen.getByRole('button', {name: 'Tilbage'}));
  expect(screen.getByRole('region', {name: 'Genveje'})).toBeTruthy();
});

it('keeps whole-playlist playback available when the provider withholds the songs', async () => {
  const {fake, starts, user} = open();
  fake.handle('podvoice.music_collection', () => ({response: {ok: false, error: 'unavailable'}}));
  const shortcuts = await screen.findByRole('region', {name: 'Genveje'});
  await user.click(within(shortcuts).getByRole('button', {name: /^Åbn Fredagsbar/}));
  expect(await screen.findByText(/Sangene kan ikke vises/)).toBeTruthy();
  expect(starts()).toHaveLength(0);
  await user.click(screen.getByRole('button', {name: 'Afspil alle'}));
  expect(starts().map(c => c.data.media_content_id)).toEqual([FAKE_OWN_PLAYLISTS[0]?.uri]);
});

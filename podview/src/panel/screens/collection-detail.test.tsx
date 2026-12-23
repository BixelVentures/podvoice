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
  const own = await screen.findByRole('group', {name: 'Playlister'});
  expect(fake.calls.some(call => call.service === 'music_collection')).toBe(false);
  await user.click(await within(own).findByRole('button', {name: /^Åbn Fredagsbar/}));
  const songs = await screen.findByRole('group', {name: 'Sange'});
  expect(starts()).toHaveLength(0);
  expect(fake.calls.filter(call => call.service === 'music_collection').map(c => c.data))
    .toEqual([{uri: FAKE_OWN_PLAYLISTS[0]?.uri, offset: 0}]);
  await user.click(within(songs).getByRole('button', {name: 'Afspil Flume · Bon Iver'}));
  // The song starts in its playlist, so the music goes on through it.
  expect(starts().map(c => c.data)).toEqual([{media_content_id: FAKE_TRACKS[2]?.uri, media_content_type: 'music',
    extra: {context_uri: FAKE_OWN_PLAYLISTS[0]?.uri}}]);
  await user.click(screen.getByRole('button', {name: 'Tilbage'}));
  expect(screen.getByRole('group', {name: 'Playlister'})).toBeTruthy();
});

it('keeps whole-playlist playback available when the provider withholds the songs', async () => {
  const {fake, starts, user} = open();
  fake.handle('podvoice.music_collection', () => ({response: {ok: false, error: 'unavailable'}}));
  const own = await screen.findByRole('group', {name: 'Playlister'});
  await user.click(await within(own).findByRole('button', {name: /^Åbn Fredagsbar/}));
  expect(await screen.findByText(/Sangene kan ikke vises/)).toBeTruthy();
  expect(starts()).toHaveLength(0);
  await user.click(screen.getByRole('button', {name: 'Afspil alle'}));
  expect(starts().map(c => c.data.media_content_id)).toEqual([FAKE_OWN_PLAYLISTS[0]?.uri]);
});

it('shows the songs as one numbered list, not as cards of their own', async () => {
  const {user} = open();
  const own = await screen.findByRole('group', {name: 'Playlister'});
  await user.click(await within(own).findByRole('button', {name: /^Åbn Fredagsbar/}));
  const songs = await screen.findByRole('group', {name: 'Sange'});
  expect(songs.className).toContain('bg-pv-surface');
  const rows = within(songs).getAllByRole('button', {name: /^Afspil /});
  expect(rows.map(row => row.firstElementChild?.textContent)).toEqual(rows.map((_, index) => String(index + 1)));
  for (const row of rows) expect(row.className).not.toMatch(/(^|\s)bg-pv-surface(\s|$)/);
});

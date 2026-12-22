// Whose Spotify, as the family sees it on the wall: the mark in the search field, its sheet, and the players' line.
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {resetFindChoices} from '../../lib/ha/find-music';
import {FAKE_PROFILES, FAKE_TRACKS, fakeFindMusic, fakeProfiles, fakeSpeakerRooms} from '../../lib/ha/fixtures/music';
import type {FakeProfile} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {lastKnownPlayers} from '../../lib/ha/media';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';

const KITCHEN = 'media_player.kokkenalrum';
const track = FAKE_TRACKS[4];
const PLAYING = {media_title: track?.title, media_artist: track?.artist, media_content_id: track?.uri,
  podconnect_source: 'spotify'};
let fake: FakeHass;

function mount(setup?: (own: FakeHass) => void) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => { transport.setHass(hass); });
  }});
  fake = own;
  setup?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
}
function openFind() {
  act(() => { useNav.getState().push('find'); });
  const view = document.querySelector<HTMLElement>('#find-view');
  if (!view) throw new Error('#find-view is not mounted');
  return within(view);
}
const with_ = (more: Record<string, unknown> = {}) => (own: FakeHass) => { fakeProfiles.install(own, more); };
const people = (...states: FakeProfile['state'][]) =>
  FAKE_PROFILES.map((row, index) => ({...row, state: states[index] ?? 'ready'}));
const called = (service: string) => fake.calls.filter(call => call.service === service);
const mark = (find: ReturnType<typeof openFind>) => find.getByRole('button', {name: /Skift profil/});
const openSheet = async (find: ReturnType<typeof openFind>) => {
  await userEvent.click(mark(find));
  return within(await screen.findByRole('dialog', {name: 'Hvis Spotify?'}));
};
const player = () => screen.getAllByRole('article').map(row => row.textContent).join(' ');

beforeEach(() => {
  resetNav();
  resetSpeakers();
  resetFindChoices();
  queryClient.clear();
  commands.store.setState({wishes: {}, outcomes: {}});
  lastKnownPlayers.setState({models: {}});
  fakeSpeakerRooms.speakers = [];
  fakeFindMusic.addon = 'up';
});

describe('a home with one account', () => {
  it('has no mark, no name and no question to PodConnect', async () => {
    mount(own => { own.patch(KITCHEN, 'playing', PLAYING); });
    const find = openFind();
    await find.findAllByText('Fredagsbar');
    expect(find.queryByRole('button', {name: /Skift profil/})).toBeNull();
    expect(document.body.textContent).not.toContain('Spotify ·');
    expect(called('music_choose_profile')).toEqual([]);
    expect(called('music_playlists')).toHaveLength(1);
  });

  it('is unchanged where the speaker cannot change login yet', async () => {
    mount(with_({profiles: people('ready', 'needs_update', 'needs_update')}));
    const find = openFind();
    await find.findAllByText('Fredagsbar');
    expect(find.queryByRole('button', {name: /Skift profil/})).toBeNull();
  });
});

describe('choosing', () => {
  it('shows a house for the household, and Nora at once when she is pressed', async () => {
    mount(with_());
    const find = openFind();
    expect(mark(find).getAttribute('aria-label')).toBe('Husets Spotify · Skift profil');
    const sheet = await openSheet(find);
    expect(sheet.getByText('Gælder, næste gang I vælger musik.')).toBeTruthy();
    expect(sheet.queryByText('Familien')).toBeNull();
    fakeProfiles.delayMs = 1500;
    await userEvent.click(sheet.getByRole('button', {name: /^Nora/}));
    expect(sheet.getByRole('button', {name: 'Nora · Skifter…'}).getAttribute('aria-pressed')).toBe('true');
    expect(called('music_choose_profile').map(call => call.data)).toEqual([{profile_id: 'p-nora'}]);
    expect(await sheet.findByRole('button', {name: 'Nora · Valgt'}, {timeout: 5000})).toBeTruthy();
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); }, {timeout: 3000});
    expect(mark(find).getAttribute('aria-label')).toBe('Noras Spotify · Skift profil');
    expect(called('play_media')).toEqual([]);
  });

  it('shows Nora\'s lists for Nora, and the household\'s own again without reading them twice', async () => {
    mount(with_());
    const find = openFind();
    await find.findAllByText('Fredagsbar');
    const reads = called('music_playlists').length;
    act(() => { fakeProfiles.put(fake, {chosen: 'p-nora'}); });
    await find.findAllByText('Nora liste 1');
    expect(find.queryByText('Fredagsbar')).toBeNull();
    act(() => { fakeProfiles.put(fake, {chosen: 'p-home'}); });
    await find.findAllByText('Fredagsbar');
    expect(find.queryByText('Nora liste 1')).toBeNull();
    expect(called('music_playlists')).toHaveLength(reads + 1);
  });

  it('keeps Nora through a restart of PodConnect, also while another player answers', async () => {
    mount(with_({chosen: 'p-nora'}));
    const find = openFind();
    await find.findAllByText('Nora liste 1');
    const reads = called('music_playlists').length;
    act(() => {
      for (const id of [KITCHEN, 'media_player.stue']) {
        fake.patch(id, 'unavailable', {podconnect_profiles: undefined, podconnect_source: undefined});
      }
      fake.addEntities([{entity_id: 'media_player.tv', state: 'playing', attributes: {friendly_name: 'TV'}}] as never,
        {'media_player.tv': {entity_id: 'media_player.tv', area_id: 'kokken', platform: 'podconnect'}});
    });
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(mark(find).getAttribute('aria-label')).toBe('Noras Spotify · Skift profil');
    expect(called('music_playlists')).toHaveLength(reads);
  });

  it('never shows a list that was read for another profile', async () => {
    mount(own => {
      fakeProfiles.install(own, {chosen: 'p-nora'});
      const lists = own.handlerOf('podvoice.music_playlists');
      own.handle('podvoice.music_playlists', async (...args) => {
        const {response} = await lists?.(...args) as {response: Record<string, unknown>};
        return {response: {...response, account: 'p-emil'}};
      });
    });
    const find = openFind();
    await waitFor(() => { expect(called('music_playlists').length).toBeGreaterThan(0); });
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(find.queryByText('Nora liste 1')).toBeNull();
    expect(called('music_playlists').length).toBeLessThanOrEqual(3);
  });

  it('keeps Nora and says so when Emil could not be reached', async () => {
    mount(with_({chosen: 'p-nora'}));
    const sheet = await openSheet(openFind());
    fakeProfiles.refuse = 'timeout';
    await userEvent.click(sheet.getByRole('button', {name: /^Emil/}));
    expect(await sheet.findByText('Kunne ikke skifte til Emil')).toBeTruthy();
    expect(sheet.getByText('Nora er stadig valgt. Prøv igen om lidt.')).toBeTruthy();
    expect(sheet.getByRole('button', {name: 'Nora · Valgt'})).toBeTruthy();
    expect(called('music_choose_profile')).toHaveLength(1);
  });

  it('lets the newest press win and says nothing about the one it replaced', async () => {
    mount(with_());
    const sheet = await openSheet(openFind());
    fakeProfiles.delayMs = 150;
    await userEvent.click(sheet.getByRole('button', {name: /^Nora/}));
    await userEvent.click(sheet.getByRole('button', {name: /^Emil/}));
    expect(await sheet.findByRole('button', {name: 'Emil · Valgt'})).toBeTruthy();
    expect(sheet.queryByText(/Kunne ikke/)).toBeNull();
    expect(called('music_choose_profile').map(call => call.data.profile_id)).toEqual(['p-nora', 'p-emil']);
  });

  it('says what is missing for a profile that is not connected, and sends nothing', async () => {
    mount(with_({profiles: people('ready', 'needs_phone', 'needs_login')}));
    const sheet = await openSheet(openFind());
    await userEvent.click(sheet.getByRole('button', {name: /^Nora/}));
    expect(await sheet.findByText('Åbn Spotify på Noras telefon, og vælg højttaleren der én gang.')).toBeTruthy();
    await userEvent.click(sheet.getByRole('button', {name: /^Emil/}));
    expect(await sheet.findByText('Emil skal kobles til igen')).toBeTruthy();
    expect(called('music_choose_profile')).toEqual([]);
  });
});

describe('the players', () => {
  it('say whose Spotify plays, after the artist', async () => {
    mount(own => {
      own.patch(KITCHEN, 'playing', PLAYING);
      fakeProfiles.install(own, {chosen: 'p-nora', playing: 'p-nora'});
    });
    const find = openFind();
    await waitFor(() => { expect(player()).toContain('Bon Iver · Noras Spotify'); });
    const sheet = await openSheet(find);
    expect(sheet.getByText('Spiller i Køkkenalrum')).toBeTruthy();
  });

  it.each([['the household', 'p-home'], ['a guest', 'guest'], ['nobody known', null]])('say nothing for %s',
    async (_who, playing) => {
      mount(own => {
        own.patch(KITCHEN, 'playing', PLAYING);
        fakeProfiles.install(own, {chosen: 'p-nora', playing});
      });
      openFind();
      await waitFor(() => { expect(player()).toContain('Bon Iver'); });
      expect(player()).not.toMatch(/Spotify/);
    });

  it('say nothing on the radio, which belongs to no profile', async () => {
    mount(own => {
      own.patch(KITCHEN, 'playing', {...PLAYING, podconnect_source: 'radio'});
      fakeProfiles.install(own, {chosen: 'p-nora', playing: 'p-nora'});
    });
    openFind();
    await screen.findAllByRole('article');
    expect(player()).not.toContain('Noras Spotify');
  });
});

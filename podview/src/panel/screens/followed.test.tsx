// Somebody took the music along: the empty player offers to go on with it here, on the household's own Spotify.
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {FAKE_PROFILES, fakeFindMusic, fakeProfiles, fakeSpeakerRooms} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {lastKnownPlayers} from '../../lib/ha/media';
import {resetSpeakers, START_WAIT_MS, useSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';

const KITCHEN = 'media_player.kokkenalrum';
const LINE = 'Anna hører musik et andet sted';
const ROW = 'Fortsæt Midnight City her';
const SONG = `spotify:track:${'7'.padStart(22, '0')}`;
const followed = (more: Record<string, unknown> = {}) => ({id: 'c'.repeat(32), name: 'Anna', uri: SONG,
  title: 'Midnight City', artists: ['M83'], duration_ms: 243_000, artwork_url: 'https://i.scdn.co/image/midnight',
  position_ms: 151_000, position_at: new Date().toISOString(), ...more});
let fake: FakeHass;

const patch = (state: string, attributes: Record<string, unknown>) => {
  act(() => { fake.patch(KITCHEN, state, attributes); });
};
const offer = (value: unknown) => { patch('idle', {podconnect_followed: value}); };
const aside = () => within(screen.getByRole('complementary', {name: 'Rummets musik'}));
const starts = () => fake.calls.filter(call => call.service === 'play_media');
const row = () => aside().findByRole('button', {name: ROW});
const gone = () => waitFor(() => { expect(aside().queryByText(LINE)).toBeNull(); });

async function show(value: Record<string, unknown> | null = followed(),
  profiles: Record<string, unknown> = {playing: 'p-home'}) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (own && fake === own) act(() => { transport.setHass(hass); });
  }});
  fake = own;
  own.patch(KITCHEN, 'idle', {media_title: undefined, media_content_id: undefined, media_artist: undefined,
    podconnect_source: null, podconnect_account: 'unknown', podconnect_followed: value ?? undefined});
  own.patch('media_player.stue', 'idle', {});
  fakeProfiles.install(own, profiles);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => { useNav.getState().push('find'); });
  fireEvent.click(await screen.findByRole('button', {name: 'Åbn afspiller'}));
  await waitFor(() => { expect(aside().getByText('Vælg musik')).toBeTruthy(); });
  await aside().findByRole('group', {name: 'Hør igen'});
}

beforeEach(() => {
  resetNav();
  resetSpeakers();
  queryClient.clear();
  commands.store.setState({wishes: {}, outcomes: {}});
  lastKnownPlayers.setState({models: {}});
  fakeSpeakerRooms.speakers = [];
  fakeFindMusic.addon = 'up';
});

describe('the offer', () => {
  it('is one row under »Vælg musik«, with »Hør igen« below it as always, and nothing starts by itself', async () => {
    await show();
    const group = await aside().findByRole('group', {name: LINE});
    const button = within(group).getByRole('button', {name: ROW});
    expect(button.textContent).toContain('Midnight City');
    expect(button.textContent).toMatch(/Fortsæt her · fra 2:3[1-4]/);
    expect(button.querySelector('img')?.getAttribute('src')).toBe('https://i.scdn.co/image/midnight');
    expect(aside().getAllByRole('group').map(item => item.getAttribute('aria-label'))
      .filter(name => name === LINE || name === 'Hør igen')).toEqual([LINE, 'Hør igen']);
    expect(aside().queryByRole('button', {name: 'Afspil'})).toBeNull();
    expect(starts()).toEqual([]);
  });

  it('counts with the song, from when Spotify said where it was, and never past its end', async () => {
    await show(followed({position_at: new Date(Date.now() - 20_000).toISOString()}));
    const button = await row();
    expect(button.textContent).toMatch(/fra 2:5[1-4]/);
    const before = button.textContent;
    await waitFor(() => { expect(button.textContent).not.toBe(before); }, {timeout: 2500});
    expect(button.isConnected).toBe(true); // The same key: only the time changed.
    offer(followed({position_at: new Date(Date.now() - 500_000).toISOString()}));
    await waitFor(() => { expect(button.textContent).toContain('fra 4:03'); });
  });

  it('is not there without one: an older PodConnect, or nobody who took music along', async () => {
    await show(null);
    expect(aside().queryByText(/et andet sted/)).toBeNull();
    expect(aside().queryByText(/Fortsæt her/)).toBeNull();
  });

  it('goes when it is no longer true', async () => {
    await show();
    await row();
    offer(undefined); // They stopped, it is too old, or the profile left the home.
    await gone();
    offer(followed());
    await row();
    act(() => { fake.setConnected(false); });
    await gone();
    act(() => { fake.setConnected(true); });
    await row();
    patch('playing', {media_title: 'Holocene', media_content_id: `spotify:track:${'5'.padStart(22, '0')}`,
      podconnect_source: 'spotify', podconnect_account: 'own'}); // Somebody plays something here.
    await gone();
  });

  it('never shows what it cannot read', async () => {
    await show();
    await row();
    for (const bad of [{id: 'x'}, {name: ''}, {uri: 'spotify:episode:1'}, {position_ms: -1}, {position_at: 'now'},
      {position_ms: 243_000}]) {
      offer(followed(bad));
      await gone();
      offer(followed());
      await row();
    }
  });

  it('is the newest of two, and says nothing about anybody without music', async () => {
    await show();
    await row();
    offer(followed({id: 'd'.repeat(32), name: 'Emil', title: 'Riverside',
      uri: `spotify:track:${'8'.padStart(22, '0')}`}));
    expect(await aside().findByText('Emil hører musik et andet sted')).toBeTruthy();
    await gone();
    expect(document.body.textContent).not.toMatch(/Nora hører/);
  });
});

describe('one tap', () => {
  const tap = async (times = 1) => {
    const button = await row();
    act(() => { for (let n = 0; n < times; n += 1) button.click(); });
  };

  it('is one start of that offer, however fast it is tapped, on the household\'s Spotify', async () => {
    // The speaker is not back on »Huset« yet: the song is still never shown as somebody else's.
    await show(followed(), {chosen: 'p-nora', playing: 'p-nora'});
    fake.handle('media_player.play_media', () => new Promise(() => undefined));
    await tap(2);
    await waitFor(() => { expect(starts()).toHaveLength(1); });
    expect(starts()[0]).toMatchObject({domain: 'media_player', entityId: KITCHEN,
      data: {media_content_type: 'music', media_content_id: `podconnect:followed:${'c'.repeat(32)}`}});
    expect(useSpeakers.getState().pending).toMatchObject({title: 'Midnight City', profile: 'p-home'});
    const player = aside().getByRole('article');
    expect(player.getAttribute('data-player-state')).toBe('starting');
    expect(player.textContent).toContain('Midnight City');
    expect(player.textContent).not.toContain('Spotify');
    act(() => { fakeProfiles.put(fake, {chosen: 'p-home', playing: 'p-home', profiles: FAKE_PROFILES}); });
    expect(useSpeakers.getState().pending).not.toBeNull(); // Back on »Huset« is part of the start.
    patch('playing', {media_title: 'Midnight City', media_artist: 'M83', media_content_id: SONG,
      podconnect_source: 'spotify', podconnect_account: 'own', podconnect_followed: undefined});
    await waitFor(() => { expect(useSpeakers.getState().pending).toBeNull(); });
    expect(await aside().findByRole('button', {name: 'Pause'})).toBeTruthy();
    expect(useSpeakers.getState().failed).toBeNull();
    expect(starts()).toHaveLength(1);
  });

  it('that never sounds says so, is not sent again, and the offer is there for a new tap', async () => {
    await show();
    fake.handle('media_player.play_media', () => new Promise(() => undefined));
    await row();
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      await tap();
      await act(async () => { await vi.advanceTimersByTimeAsync(START_WAIT_MS + 1); });
      expect(useSpeakers.getState().failed?.outcome).toBe('unknown');
      expect(aside().getAllByRole('status').map(item => item.textContent).join()).toContain('ekræftet');
      expect(starts()).toHaveLength(1);
      offer(followed());
      await row();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['home_cannot_play', {}, 'Husets Spotify kan ikke spille den musik'],
    ['profile_plays_elsewhere', {name: 'Huset'}, 'Husets Spotify spiller et andet sted'],
    ['spotify_unreachable', {}, 'Spotify svarer ikke lige nu'],
    ['spotify_paused', {}, 'Spotify holder en pause'],
  ])('that is refused says why: %s', async (key, more, text) => {
    await show();
    fake.handle('media_player.play_media', () => Promise.reject(Object.assign(new Error('refused'), {
      code: 'home_assistant_error', translation_domain: 'podconnect', translation_key: key,
      translation_placeholders: {outcome: 'nothing_happened', ...more}})));
    await tap();
    expect(await aside().findByText(new RegExp(text))).toBeTruthy();
    await row();
    expect(starts()).toHaveLength(1);
  });

  it.each([
    ['is another song', 'idle', {podconnect_followed: followed({id: 'd'.repeat(32), title: 'Riverside'})}],
    ['is not true, as something plays here', 'playing', {podconnect_source: 'spotify', media_title: 'Holocene'}],
  ])('on a row that in that moment %s starts nothing', async (_name, state, attributes) => {
    await show();
    const button = await row();
    act(() => {
      fake.patch(KITCHEN, state, attributes);
      button.click();
    });
    expect(starts()).toEqual([]);
  });
});

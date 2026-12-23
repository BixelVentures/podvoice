import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands, CONTRADICT_MS} from '../../lib/ha/commands';
import {FAKE_PLAYLISTS, fakeFindMusic, fakeSpeakerRooms, fakeSpeakers} from '../../lib/ha/fixtures/music';
import {discoveryPeriodLabel} from '../../lib/format/discovery';
import {resetFindChoices} from '../../lib/ha/find-music';
import {queryClient} from '../../lib/query/client';
import {createFakeHass, entity, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {lastKnownPlayers, MUTED_LEVELS_KEY, playerModel} from '../../lib/ha/media';
import {consumeDestination, SELECTED_IDLE_MS, SELECTED_KEY, ownMusic, QUEUED_MS, resetSpeakers, speakerPicker,
  START_KEY, START_WAIT_MS, QUEUE_REFRESH_MS, startMusic, storedSelection, useSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {resetNav, useNav} from '../nav';
import {useRest} from '../Rest';
import {Shell} from '../Shell';
import {AFSPIL_DONE_MS} from './music-speakers';
import {mixTone} from '../../ui/Player';
import {HANDOVER, NEUTRAL_TONE, nextAnchor, nextSecondIn, positionAt} from './Music';
import {QUEUE_FAILED_TEXT, QUEUE_LATER_TEXT, QUEUE_NONE_TEXT, resetQueueNames} from './music-queue';
import {resetLastStation} from './radio-now';

let fake: FakeHass;

function mount(before?: (fake: FakeHass) => void) {
  // Only this test's fake feeds the transport: an earlier test's fake still has delayed effects in flight, and its
  // late `hass` must not replace this one (the calls would land on the old fake).
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    // While it is built (own still null) the fake publishes its own entities; mount() hands over the final hass.
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  before?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(
    <Providers>
      <Shell />
    </Providers>,
  );
}

// The full idle player is an explicit choice on music surfaces.
async function showRoomPlayer() {
  act(() => { useNav.getState().push('radio'); });
  fireEvent.click(await screen.findByRole('button', {name: 'Åbn afspiller'}));
}

const mounted = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`${selector} is not mounted`);
  return element;
};
const musicView = () => mounted('#find-view');
const called = (service: string) => fake.calls.filter(call => call.service === service);

// »Afspil på« is the room key's sheet: one list of speakers (the room key on the player, docs/PODVIEW-PARITY.md
// decision 1; owner 27 Nov: no rooms in it).
const ROOM_KEY = /^(Højttaler: .*|Spiller i .*) · Vælg højttaler$/;
async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', {name: ROOM_KEY}));
  const sheet = await screen.findByRole('dialog', {name: 'Afspil på'});
  return {sheet, speakers: within(within(sheet).getByRole('group', {name: 'Højttalere'}))};
}

async function openMusic(user: ReturnType<typeof userEvent.setup>) {
  // The player's cover opens Musik.
  await user.click(screen.queryByRole('button', {name: /^Vis kø/}) ?? screen.getByRole('button', {name: /^Musik/}));
  return within(musicView());
}

describe('Musik on the HA panel', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    resetLastStation();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
    fakeSpeakerRooms.speakers = [];
  });

  it('puts speakers HA has no area for in the room PodConnect’s room rules give them', async () => {
    const user = userEvent.setup();
    fakeSpeakerRooms.speakers = [
      {entity_id: 'media_player.viggos_homepod_2', area_id: 'viggo', area_name: 'Viggos værelse'},
      {entity_id: 'media_player.kokkenalrum_homepod', area_id: 'kokken', area_name: 'Køkkenalrum'},
    ];
    mount();
    act(() => {
      fake.addEntities(
        [
          entity('media_player.viggos_homepod_2', 'paused', {friendly_name: 'Viggo’s HomePod', volume_level: 0.1,
            supported_features: 1 | 4 | 16384}, Date.now()),
          entity('media_player.kokkenalrum_homepod', 'idle', {friendly_name: 'Køkkenalrum HomePod',
            supported_features: 1 | 4 | 16384}, Date.now()),
        ],
        {
          'media_player.viggos_homepod_2': {entity_id: 'media_player.viggos_homepod_2', platform: 'podconnect'},
          'media_player.kokkenalrum_homepod': {entity_id: 'media_player.kokkenalrum_homepod', platform: 'podconnect'},
        },
      );
    });
    // A room PodConnect gives the speaker appears even though HA's area has no lights or players; »Afspil på« names
    // the speaker by that room, with the HomePod's name under it.
    const {sheet, speakers} = await openSheet(user);
    expect(speakers.getByRole('button', {name: 'Viggos værelse'}).textContent).toContain('Viggo’s HomePod');
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    // The screen's room is the wall's own (its URL), never chosen in the sheet.
    act(() => {
      useNav.getState().setRouteRoom('viggo');
    });
    expect(screen.getByRole('heading', {level: 1, name: 'Viggos værelse'})).toBeTruthy();
    expect(screen.getByRole('article', {name: 'Viggo’s HomePod: På pause'})).toBeTruthy();
    expect(called('speaker_rooms').length).toBeGreaterThan(0);
    // Neither speaker is left »Uden område«.
    act(() => {
      useNav.getState().push('music');
    });
    expect(within(musicView()).queryByRole('region', {name: 'Uden område'})).toBeNull();
  });

  it('shows the room’s queue beside the player and plays a row once; the list moves only after the speaker confirms',
    async () => {
    const user = userEvent.setup();
    mount();
    const view = await openMusic(user);
    expect(await view.findByRole('button', {name: /Afspil 3 · Skinny Love · Bon Iver/})).toBeTruthy();
    // The heading has no »5 numre · Køkkenalrum« line (owner, 30 Nov): it says only why rows are missing.
    expect(document.querySelector('#queue-meta')?.textContent).toBe('');
    // Row 1 is the current song: bold dark ink and the three bars (no coral), not a separate card.
    const current = view.getByRole('button', {name: /Spiller nu: Holocene · Bon Iver · Sæt på pause/});
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(current.querySelector('[data-bars]')).toBeTruthy();
    expect(musicView().innerHTML).not.toMatch(/timer-accent|#B4532A|#FF7A5C/i);
    // No drag sorting: no handle, nothing draggable.
    expect(musicView().querySelector('[draggable="true"], [data-handle]')).toBeNull();
    // The speaker does not confirm yet: the tapped row shows the pending mark in its number's place and keeps its
    // words (owner, 30 Nov: no »Starter…« flash), and nothing moves under the finger.
    fake.mode = 'silent';
    await user.click(view.getByRole('button', {name: /Afspil 3 · Skinny Love/}));
    // Its label too: one change per action, from »Afspil« straight to »Spiller nu« (owner, 1 Dec; green-check K3).
    const starting = view.getByRole('button', {name: /^Afspil 3 · Skinny Love/});
    expect(starting.getAttribute('data-mark')).toBe('starting');
    expect(starting.textContent).not.toContain('Starter…');
    expect(starting.textContent).toContain('Bon Iver');
    expect(view.getByRole('button', {name: /^Afspil 2 · Re: Stacks/})).toBeTruthy();
    // Row 1 keeps its mark until the speaker confirms (G7 #4: no »1« blinking in while the tapped row starts).
    expect(view.getByRole('button', {name: /Spiller nu: Holocene/}).querySelector('[data-bars]')).toBeTruthy();
    fake.mode = 'confirm';
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Skinny Love',
        media_content_id: `spotify:track:${'2'.padStart(22, '0')}`});
    });
    // Confirmed: the chosen song is row 1, the same row in place (never mounted again), and the rows above it have
    // left the queue.
    await waitFor(() => {
      expect(view.getByRole('button', {name: /Spiller nu: Skinny Love/})).toBe(starting);
    });
    await waitFor(() => {
      expect(view.queryByRole('button', {name: /Re: Stacks/})).toBeNull();
    });
    // The rows that stay keep their numbers while the rows above leave, then take their new place's number.
    expect(await view.findByRole('button', {name: /^Afspil 2 · Flume/})).toBeTruthy();
    expect(called('music_queue_play')).toHaveLength(1);
  });

  it('a queue row plays once and the speaker confirms it', async () => {
    const user = userEvent.setup();
    mount();
    const view = await openMusic(user);
    await user.click(await view.findByRole('button', {name: /Afspil 3 · Skinny Love/}));
    expect(called('music_queue_play').map(call => call.data)).toEqual([{entity_id: 'media_player.kokkenalrum',
      option_id: `${'a'.repeat(22)}02`, uri: `spotify:track:${'2'.padStart(22, '0')}`}]);
    await waitFor(() => {
      expect(view.getByRole('button', {name: /Spiller nu: Skinny Love/})).toBeTruthy();
    });
    // A new track is a new read of what comes next (PodConnect's: the rows after the chosen one).
    await waitFor(() => {
      expect(view.getByRole('button', {name: /^Afspil 2 · Flume/})).toBeTruthy();
    });
    expect(called('music_queue_play')).toHaveLength(1);
  });

  it('H6: the player opens with its queue already read, never placeholders; a new track is read before it opens',
    async () => {
      const user = userEvent.setup();
      mount();
      // On Hjem the page reads the room's queue by itself (no screen asks for it yet).
      await waitFor(() => {
        expect(called('music_queue')).toHaveLength(1);
      });
      // A new track is pushed while the player is closed: its queue is read before the player opens.
      act(() => {
        fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Skinny Love',
          media_content_id: `spotify:track:${'2'.padStart(22, '0')}`});
      });
      await waitFor(() => {
        expect(called('music_queue')).toHaveLength(2);
      });
      await new Promise(resolve => setTimeout(resolve, 100));
      const view = await openMusic(user);
      // The first frame of the player: rows, no placeholder, not loading.
      expect(musicView().querySelector('#queue [data-placeholder="true"]')).toBeNull();
      expect(musicView().querySelector('#queue')?.getAttribute('data-status')).toBe('ready');
      expect(view.getAllByRole('button', {name: /^Afspil \d/}).length).toBeGreaterThan(0);
      // Opening Afspiller reads the queue once more and refreshes it in place.
      await waitFor(() => {
        expect(called('music_queue')).toHaveLength(3);
      });
    });

  it('Afspil på: a speaker tap moves the music there at once; HA’s rooms confirm it; nothing is inert after',
    async () => {
    const user = userEvent.setup();
    mount();
    await openMusic(user);
    const {sheet, speakers} = await openSheet(user);
    // One list (owner, 27 Nov): only speakers, each named by its room; no rooms to choose, no second heading.
    expect(within(sheet).queryByRole('heading', {name: 'Rum på denne skærm'})).toBeNull();
    expect(within(sheet).queryAllByRole('radio')).toHaveLength(0);
    expect(within(sheet).getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Afspil på']);
    expect(within(sheet).getAllByRole('group')).toHaveLength(1);
    expect(speakers.getByRole('button', {name: 'Køkkenalrum · Spiller nu'}).textContent).toContain('Spiller · Holocene');
    expect(within(sheet).queryByText('Aktuelt output')).toBeNull();
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    // The row answers on itself: »Flytter…« with its dots until Stue plays it, then ✓, then the sheet closes.
    // On a loaded machine the fake may confirm before the first look: then the row already says »Flyttet«.
    const moving = await speakers.findByRole('button', {name: /^Stue · (Flytter…|Flyttet)$/});
    expect(moving.getAttribute('aria-pressed')).toBe('true');
    if (moving.textContent.includes('Flytter')) expect(moving.querySelector('[data-row-pending]')).toBeTruthy();
    expect(called('music_move').map(call => call.data)).toEqual([{entity_id: 'media_player.kokkenalrum',
      target_entity_id: 'media_player.stue'}]);
    await waitFor(() => {
      expect(fake.hass.states['media_player.stue']?.attributes.media_title).toBe('Holocene');
    });
    await waitFor(() => {
      expect(commands.store.getState().wishes['music:move']).toBeUndefined();
    });
    expect((await speakers.findByRole('button', {name: 'Stue · Flyttet'})).querySelector('[data-row-done]'))
      .toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', {name: 'Afspil på'})).toBeNull();
    }, {timeout: AFSPIL_DONE_MS + 1500});
    // Nothing is inert but the stack's screens that are not shown (G7 #19).
    expect([...document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center]))')]).toEqual([]);
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  // What the fake room plays (ha-fixture.ts).
  const HOLOCENE = 'spotify:track:0';
  // A move that is on its way until `answer` is called.
  const heldMove = () => {
    let answer: (outcome: string) => void = () => undefined;
    fake.handle('podvoice.music_move', () => new Promise(resolve => {
      answer = outcome => { resolve({response: {ok: outcome === 'accepted', outcome}}); };
    }));
    return (outcome: string) => { answer(outcome); };
  };
  const roomKey = (name: string | RegExp) => within(screen.getByRole('complementary', {name: 'Rummets musik'}))
    .getByRole('button', {name});

  it('while the music moves the player keeps the song and its keys, and says where it is going', async () => {
    const user = userEvent.setup();
    mount();
    const answer = heldMove();
    const {speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    const aside = within(screen.getByRole('complementary', {name: 'Rummets musik', hidden: true}));
    expect(aside.getByRole('button', {name: /^Højttaler: Flytter til Stue …/, hidden: true})).toBeTruthy();
    expect(aside.getAllByText('Holocene').length).toBeGreaterThan(0);
    expect(aside.getByRole('button', {name: 'Pause', hidden: true})).toBeTruthy();
    expect(aside.queryByText('Vælg musik')).toBeNull();
    answer('accepted');
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_content_id: undefined});
      fake.patch('media_player.stue', 'playing', {media_title: 'Holocene', podconnect_account: 'own',
        podconnect_source: 'spotify', media_content_id: HOLOCENE});
    });
    await waitFor(() => { expect(useSpeakers.getState().nextDestination).toBe('media_player.stue'); });
    await waitFor(() => { expect(roomKey(/^Højttaler: Stue/)).toBeTruthy(); }, {timeout: AFSPIL_DONE_MS + 1500});
  });

  it.each(['old', 'new'])('the song ends while the music moves: the player still follows it (%s room first)', async order => {
    const user = userEvent.setup();
    mount();
    const answer = heldMove();
    const {speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    answer('accepted');
    act(() => {
      const quiet = () => { fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_content_id: undefined}); };
      if (order === 'old') quiet();
      fake.patch('media_player.stue', 'playing', {media_title: 'Flume', podconnect_account: 'own',
        podconnect_source: 'spotify', media_content_id: 'spotify:track:next'});
      if (order === 'new') quiet();
    });
    await new Promise(resolve => setTimeout(resolve, 16_000));
    const row = speakers.queryByRole('button', {name: /^Stue/})?.textContent ?? '';
    expect({shown: useSpeakers.getState().nextDestination, told: row.includes('Ikke bekræftet')})
      .toEqual({shown: 'media_player.stue', told: false});
  }, 30_000);

  it('after acceptance, the destination can report a new song before the source goes quiet', async () => {
    const user = userEvent.setup();
    mount();
    const answer = heldMove();
    const {speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    answer('accepted');
    await waitFor(() => { expect(commands.store.getState().wishes['music:move']?.phase).toBe('awaiting'); });
    act(() => {
      fake.patch('media_player.stue', 'playing', {media_title: 'Flume', podconnect_account: 'own',
        podconnect_source: 'spotify', media_content_id: 'spotify:track:next'});
    });
    expect(useSpeakers.getState().nextDestination).not.toBe('media_player.stue');
    act(() => { fake.patch('media_player.kokkenalrum', 'unavailable'); });
    expect(useSpeakers.getState().nextDestination).not.toBe('media_player.stue');
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_content_id: undefined});
    });
    expect(useSpeakers.getState().nextDestination).toBe('media_player.stue');
    expect(called('music_move')).toHaveLength(1);
  });

  it('a rejected move stays rejected when the source later goes idle', async () => {
    const user = userEvent.setup();
    mount();
    const answer = heldMove();
    const {speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    answer('rejected');
    await waitFor(() => { expect(commands.store.getState().outcomes['music:move']?.as).toBe('rejected'); });
    act(() => {
      fake.patch('media_player.stue', 'playing', {media_title: 'Flume', podconnect_account: 'own',
        podconnect_source: 'spotify', media_content_id: 'spotify:track:next'});
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_content_id: undefined});
    });
    expect(commands.store.getState().outcomes['music:move']?.as).toBe('rejected');
    expect(useSpeakers.getState().nextDestination).toBeNull();
    expect(called('music_move')).toHaveLength(1);
  });

  it('missing track IDs do not turn an unrelated paused song into a completed move', async () => {
    const user = userEvent.setup();
    mount();
    act(() => { fake.patch('media_player.kokkenalrum', 'playing', {media_content_id: undefined}); });
    const answer = heldMove();
    const {speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    act(() => {
      fake.patch('media_player.stue', 'paused', {media_title: 'Flume', podconnect_account: 'own',
        podconnect_source: 'spotify', media_content_id: undefined});
    });
    answer('accepted');
    await waitFor(() => { expect(commands.store.getState().wishes['music:move']?.phase).toBe('awaiting'); });
    expect(useSpeakers.getState().nextDestination).toBeNull();
  });

  it('a move that is not confirmed is told on the speaker that was tapped, until the next tap; the player stays',
    async () => {
      const user = userEvent.setup();
      mount();
      const answer = heldMove();
      const {sheet, speakers} = await openSheet(user);
      await user.click(speakers.getByRole('button', {name: 'Stue'}));
      answer('unknown');
      const row = await speakers.findByRole('button', {name: /^Stue/});
      await waitFor(() => { expect(row.textContent).toContain('Ikke bekræftet'); });
      expect(useSpeakers.getState().nextDestination).toBeNull();
      // The wish's own notice is over; the row still says it.
      act(() => { commands.store.setState({wishes: {}}); });
      expect(row.textContent).toContain('Ikke bekræftet');
      expect(within(sheet).getAllByText(/Ikke bekræftet/)).toHaveLength(1);
      await user.click(row);
      expect(row.textContent).not.toContain('Ikke bekræftet');
      answer('rejected');
      await waitFor(() => { expect(row.textContent).toContain('Blev afvist'); });
    });

  it('a busy room locks its own speaker only: a free one can be chosen for the next start', async () => {
    const user = userEvent.setup();
    mount();
    act(() => { fake.patch('media_player.kokkenalrum', null, {podconnect_account: 'other'}); });
    const {speakers} = await openSheet(user);
    const button = (name: RegExp) => speakers.getByRole<HTMLButtonElement>('button', {name});
    expect(button(/^Køkkenalrum/).disabled).toBe(true);
    expect(button(/^Stue/).disabled).toBe(false);
    await user.click(button(/^Stue/));
    expect(called('music_move')).toHaveLength(0);
    expect(useSpeakers.getState().nextDestination).toBe('media_player.stue');
  });

  it('a double tap on a song starts it once, and a tap on the song that plays never starts it over', () => {
    mount();
    const item = (uri: string) => ({uri, kind: 'music' as const, title: 'Sang', artist: '', artwork: null});
    const flume = `spotify:track:${'3'.padStart(22, '0')}`;
    act(() => {
      startMusic('media_player.kokkenalrum', item(HOLOCENE), 'test');
      startMusic('media_player.kokkenalrum', item(flume), 'test');
      startMusic('media_player.kokkenalrum', item(flume), 'test');
    });
    expect(called('play_media').map(call => call.data.media_content_id)).toEqual([flume]);
    // Another song still wins, also the one that played before.
    act(() => { startMusic('media_player.kokkenalrum', item(HOLOCENE), 'test'); });
    expect(called('play_media').map(call => call.data.media_content_id)).toEqual([flume, HOLOCENE]);
  });

  it('pause while a song is on its way takes that song back, also in a silent room; a refused pause leaves it', async () => {
    const user = userEvent.setup();
    mount();
    act(() => { fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined}); });
    await showRoomPlayer();
    fake.mode = 'silent';
    let refuse = true;
    fake.handle('media_player.play_media', () => ({context: {id: 'play'}}));
    fake.handle('media_player.media_pause', () => {
      if (refuse) throw Object.assign(new Error('no'), {code: 'home_assistant_error', translation_domain: 'podconnect',
        translation_key: 'speaker_unreachable', translation_placeholders: {outcome: 'nothing_happened'}});
      return {context: {id: 'pause'}};
    });
    act(() => {
      startMusic('media_player.kokkenalrum', {uri: HOLOCENE, kind: 'music', title: 'Holocene', artist: 'Bon Iver',
        artwork: null}, 'test');
    });
    const player = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    await user.click(await player.findByRole('button', {name: 'Pause'}));
    await waitFor(() => { expect(player.getByText('Blev afvist · Højttaleren svarer ikke')).toBeTruthy(); });
    expect(useSpeakers.getState().pending?.uri).toBe(HOLOCENE);
    refuse = false;
    await user.click(player.getByRole('button', {name: 'Pause'}));
    await waitFor(() => { expect(useSpeakers.getState().pending).toBeNull(); });
    expect(useSpeakers.getState().failed).toBeNull();
    expect(commands.store.getState().wishes[START_KEY]).toBeUndefined();
    expect(called('media_pause')).toHaveLength(2);
    expect(called('media_play')).toHaveLength(0);
  });

  it.each(['paused', 'idle'])('the song that is %s starts when it is tapped again', state => {
    mount();
    act(() => { fake.patch('media_player.kokkenalrum', state, {media_content_id: HOLOCENE}); });
    act(() => {
      startMusic('media_player.kokkenalrum', {uri: HOLOCENE, kind: 'music', title: 'Holocene', artist: '',
        artwork: null}, 'test');
    });
    expect(called('play_media').map(call => call.data.media_content_id)).toEqual([HOLOCENE]);
  });

  it('while nothing plays a speaker tap is the next start’s destination, and Find musik starts there', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined});
      fake.patch('media_player.stue', 'idle', {});
    });
    await showRoomPlayer();
    const {sheet, speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    expect(called('music_move')).toHaveLength(0);
    expect(useSpeakers.getState().nextDestination).toBe('media_player.stue');
    expect(speakers.getByRole('button', {name: 'Stue · Valgt'})).toBeTruthy();
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', {name: 'Afspil på'})).toBeNull();
    });
    await user.click(within(screen.getByRole('complementary', {name: 'Rummets musik'}))
      .getByRole('button', {name: 'Find musik'}));
    const find = within(mounted('#find-view'));
    expect(find.getByText('Næste afspilning: Stue')).toBeTruthy();
    const [flume] = await find.findAllByRole('button', {name: 'Afspil Flume · Bon Iver'});
    if (flume) await user.click(flume);
    expect(called('play_media').map(call => [call.entityId, call.data.media_content_id])).toEqual([
      ['media_player.stue', `spotify:track:${'3'.padStart(22, '0')}`]]);
    await waitFor(() => {
      expect(fake.hass.states['media_player.stue']?.attributes.media_title).toBe('Flume');
    });
  });

  it('Find musik reads each shelf once and keeps it (Spotify’s limits)', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      useNav.getState().push('find');
    });
    const find = within(mounted('#find-view'));
    expect(await find.findByRole('group', {name: 'Fortsæt'})).toBeTruthy();
    // »Topsange« shows its own tracks, »Fortsæt« what was listened to.
    await user.click(find.getByRole('radio', {name: 'Topsange'}));
    await waitFor(() => {
      expect(within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button', {name: /Afspil Holocene/}))
        .toHaveLength(1);
      expect(within(find.getByRole('group', {name: 'Fortsæt'}))
        .getAllByRole('button', {name: /^Åbn Kind of Blue · Album/})).toHaveLength(1);
    });
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    act(() => {
      useNav.getState().push('find');
    });
    const shelves = called('music_shelf').map(call => call.data.shelf);
    expect(shelves.filter(shelf => shelf === 'top_tracks')).toHaveLength(1);
    expect(shelves.filter(shelf => shelf === 'recently_played')).toHaveLength(1);
    expect(called('music_recent')).toHaveLength(1);
    expect(fake.calls.some(call => call.domain === 'podconnect')).toBe(false);
    // »AI-valgt« is read once too (find-music.test.tsx covers its shelves).
    expect(called('music_picks')).toHaveLength(1);
  });

  it('another Spotify login in the room is shown, never controlled', () => {
    mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', null, {podconnect_account: 'other'});
    });
    // (Musik is mounted from the start and read the room's queue before the other login arrived.)
    fake.calls.length = 0;
    act(() => {
      useNav.getState().push('music');
    });
    const view = within(musicView());
    const player = screen.getByRole('article', {name: 'Køkkenalrum: En anden Spotify-konto spiller her'});
    // Shown, never controlled: no transport; the room key stays active (G7 #10: the room can always be changed).
    expect(within(player).queryByRole('button', {name: /^(Pause|Afspil)$/})).toBeNull();
    expect(within(player).getByRole<HTMLButtonElement>('button', {name: /^Højttaler: Køkkenalrum/}).disabled).toBe(false);
    expect(within(player).getByText('Bruges af en anden')).toBeTruthy();
    expect(view.getAllByText('En anden Spotify-konto spiller her').length).toBeGreaterThan(0);
    expect(called('music_queue')).toHaveLength(0);
  });

  it('the speaker key mutes: the level goes to 0 and comes back to the level it had (no VOLUME_MUTE)', async () => {
    const user = userEvent.setup();
    mount();
    const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    await user.click(aside.getByRole('button', {name: 'Slå lyd fra'}));
    expect(called('volume_set').map(call => call.data.volume_level)).toEqual([0]);
    await waitFor(() => {
      expect(aside.getByRole('button', {name: 'Slå lyd til'}).getAttribute('aria-pressed')).toBe('true');
    });
    await user.click(aside.getByRole('button', {name: 'Slå lyd til'}));
    expect(called('volume_set').map(call => call.data.volume_level)).toEqual([0, 0.3]);
    await waitFor(() => {
      expect(aside.getByRole('button', {name: 'Slå lyd fra'}).getAttribute('aria-pressed')).toBe('false');
    });
  });

  it.each([[1 | 4 | 16 | 32 | 16384, 'none'], [1 | 4 | 8 | 16 | 32 | 16384, 'a VOLUME_MUTE'], [0, 'a remembered level']])(
    'volume 0 is shown as muted, whoever turned it down, and one tap brings the sound back (%s, %s)',
    async (features, kind) => {
      const user = userEvent.setup();
      localStorage.removeItem(MUTED_LEVELS_KEY);
      if (kind === 'a remembered level') {
        // Muted before the page was loaded again (the night's reload).
        localStorage.setItem(MUTED_LEVELS_KEY,
          JSON.stringify({'media_player.kokkenalrum': {level: 0.44, at: Date.now() - 60_000}}));
      }
      mount();
      act(() => {
        fake.patch('media_player.kokkenalrum', null, {volume_level: 0,
          ...(features ? {supported_features: features} : {}), ...(features & 8 ? {is_volume_muted: false} : {})});
      });
      const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
      const key = aside.getByRole('button', {name: 'Slå lyd til'});
      expect(key.getAttribute('aria-pressed')).toBe('true');
      await user.click(key);
      expect(called('volume_set').map(call => call.data.volume_level)).toEqual([features ? 0.3 : 0.44]);
      await waitFor(() => {
        expect(aside.getByRole('button', {name: 'Slå lyd fra'}).getAttribute('aria-pressed')).toBe('false');
      });
    });

  it('the speaker key is media_player.volume_mute where HA can mute the speaker', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', null, {supported_features: 1 | 4 | 8 | 16 | 32 | 16384,
        is_volume_muted: false});
    });
    const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    await user.click(aside.getByRole('button', {name: 'Slå lyd fra'}));
    expect(called('volume_mute').map(call => call.data)).toEqual([{is_volume_muted: true}]);
    expect(called('volume_set')).toHaveLength(0);
    await waitFor(() => {
      expect(fake.hass.states['media_player.kokkenalrum']?.attributes.is_volume_muted).toBe(true);
    });
    expect(aside.getByRole('button', {name: 'Slå lyd til'})).toBeTruthy();
  });

  it('a second screen follows the confirmed shared Spotify session without a local pick or a move', async () => {
    mount(f => {
      f.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_content_id: undefined});
      f.patch('media_player.stue', 'playing', {media_title: 'Flowers', media_artist: 'Miley Cyrus',
        media_content_id: 'spotify:track:1', podconnect_source: 'spotify', podconnect_account: 'own'});
    });
    const aside = within(await screen.findByRole('complementary', {name: 'Rummets musik'}));
    await waitFor(() => {
      expect(aside.getByRole('button', {name: 'Højttaler: Stue · Vælg højttaler'})).toBeTruthy();
    });
    expect(aside.getByText('Flowers', {ignore: '[aria-hidden="true"] *'})).toBeTruthy();
    expect(storedSelection()).toBeNull();
    expect(called('music_move')).toHaveLength(0);
    expect(called('play_media')).toHaveLength(0);
    act(() => { fake.patch('media_player.stue', 'paused', {}); });
    await waitFor(() => { expect(aside.getByRole('button', {name: 'Afspil'})).toBeTruthy(); });
    act(() => { fake.patch('media_player.stue', 'idle', {media_title: undefined, media_content_id: undefined}); });
    await screen.findByRole('complementary', {name: 'Chad'});
    await showRoomPlayer();
    await waitFor(() => {
      expect(aside.getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'})).toBeTruthy();
    });
  }, 8500);

  it('selecting the output already playing is silent, also when the old room still has a paused track', async () => {
    const user = userEvent.setup();
    mount();
    const {speakers} = await openSheet(user);
    act(() => {
      fake.patch('media_player.stue', 'playing', {media_title: 'Flowers', media_artist: 'Miley Cyrus',
        media_content_id: 'spotify:track:1', podconnect_source: 'spotify', podconnect_account: 'own'});
      fake.patch('media_player.kokkenalrum', 'paused', {});
    });
    await user.click(speakers.getByRole('button', {name: /^Stue/}));
    expect(called('media_pause')).toHaveLength(0);
    expect(called('media_play')).toHaveLength(0);
    expect(called('music_move')).toHaveLength(0);
    expect(called('play_media')).toHaveLength(0);
  });

  it('keeps quiet detail screens on the same Chad panel until music takes over', async () => {
    const room = 'media_player.kokkenalrum';
    mount(f => {
      f.patch(room, 'idle', {media_title: undefined, media_artist: undefined, media_content_id: undefined});
    });
    const panel = await screen.findByRole('complementary', {name: 'Chad'});
    const face = mounted('#chad-panel-action canvas');
    const mini = mounted('#panel-mini-player');
    for (const id of ['weather', 'robot', 'lights', 'vehicle', 'timers', 'find', 'radio'] as const) {
      act(() => { useNav.getState().push(id); });
      expect(panel.getAttribute('aria-label')).toBe('Chad');
      expect(panel.querySelector('#chad-panel-action canvas') === face).toBe(true);
      expect(panel.querySelector('#panel-mini-player') === mini).toBe(true);
      act(() => { useNav.getState().home(); });
    }
    act(() => { useNav.getState().push('weather'); });
    act(() => {
      fake.patch(room, 'playing', {media_title: 'Flowers', media_content_id: 'spotify:track:1',
        podconnect_source: 'spotify', podconnect_account: 'own'});
    });
    await within(panel).findByRole('button', {name: 'Pause'});
    expect(panel.getAttribute('aria-label')).toBe('Rummets musik');
    expect(called('play_media')).toHaveLength(0);
  });

  it('keeps the queue in place when opening the idle player and restores Chad on navigation', async () => {
    const user = userEvent.setup();
    mount(f => {
      f.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_content_id: undefined});
    });
    const panel = await screen.findByRole('complementary', {name: 'Chad'});
    act(() => { useNav.getState().push('music'); });
    const queue = useNav.getState().findPages.at(-1);
    expect(queue?.kind).toBe('queue');
    await user.click(within(panel).getByRole('button', {name: 'Åbn afspiller'}));
    expect(within(panel).getByRole('button', {name: /Vælg højttaler/})).toBeTruthy();
    expect(useNav.getState().findPages.at(-1)).toBe(queue);
    act(() => { useNav.getState().push('radio'); });
    expect(panel.getAttribute('aria-label')).toBe('Chad');
    act(() => { useNav.getState().back(); });
    expect(panel.getAttribute('aria-label')).toBe('Chad');
    expect(useNav.getState().findPages.at(-1)).toBe(queue);
    expect(called('play_media')).toHaveLength(0);
    expect(called('radio_command')).toHaveLength(0);
  });

  it('keeps Chad mounted on quiet Home during resync until a confirmed track takes over', async () => {
    const room = 'media_player.kokkenalrum';
    mount(f => {
      f.patch(room, 'idle', {media_title: undefined, media_artist: undefined, media_content_id: undefined});
    });
    const panel = await screen.findByRole('complementary', {name: 'Chad'});
    const face = mounted('#chad-panel-action canvas');
    let release!: () => void;
    fake.handle('podvoice.speaker_rooms', () => new Promise(resolve => {
      release = () => { resolve({response: {ok: true, speakers: [], errors: []}}); };
    }));
    act(() => { transport.resync(); });
    await waitFor(() => {
      expect(panel.querySelector('[data-player-state="connecting"]')).not.toBeNull();
    });
    expect(panel.getAttribute('aria-label')).toBe('Chad');
    expect(panel.querySelector('#chad-panel-action canvas')).toBe(face);
    expect(within(panel).queryByRole('button', {name: 'Pause'})).toBeNull();
    act(() => { release(); });
    await waitFor(() => { expect(panel.querySelector('[data-player-state="idle"]')).not.toBeNull(); });
    expect(panel.querySelector('#chad-panel-action canvas')).toBe(face);
    act(() => {
      fake.patch(room, 'playing', {media_title: 'Flowers', media_content_id: 'spotify:track:1',
        podconnect_source: 'spotify', podconnect_account: 'own'});
    });
    await within(panel).findByRole('button', {name: 'Pause'});
    expect(panel.getAttribute('aria-label')).toBe('Rummets musik');
    // Chad waits, built, out of sight and reach.
    expect(face.closest<HTMLElement>('[inert]')?.style.visibility).toBe('hidden');
    expect(document.querySelector('#chad-panel-action')).toBeNull();
    expect(called('play_media')).toHaveLength(0);
  });

  // AGENTS.md: ordinary controls never wait for a new poll. Pause, skip and volume go to the speaker itself; only
  // new music waits until the speaker's room is confirmed.
  it.each([
    ['has not answered', () => new Promise(() => undefined)],
    ['is refused', () => ({response: {ok: true, speakers: [], errors: ['unreadable']}})],
  ])('after a reconnect the player keeps its controls while the room read %s', async (_, read) => {
    const user = userEvent.setup();
    mount();
    const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    await aside.findByRole('button', {name: 'Pause'});
    const title = fake.hass.states['media_player.kokkenalrum']?.attributes.media_title as string;
    fake.handle('podvoice.speaker_rooms', read);
    const before = called('speaker_rooms').length;
    act(() => { transport.resync(); });
    await waitFor(() => { expect(called('speaker_rooms').length).toBeGreaterThan(before); });
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(aside.getByText(title, {ignore: '[aria-hidden="true"] *'})).toBeTruthy();
    expect(aside.getByRole('button', {name: /^Højttaler: Køkkenalrum/})).toBeTruthy();
    expect(aside.getByRole<HTMLInputElement>('slider', {name: 'Lydstyrke'}).disabled).toBe(false);
    await user.click(aside.getByRole('button', {name: 'Næste'}));
    await user.click(aside.getByRole('button', {name: 'Pause'}));
    expect(called('media_next_track')).toHaveLength(1);
    expect(called('media_pause')).toHaveLength(1);
    expect(called('media_pause')[0]?.entityId).toBe('media_player.kokkenalrum');
    // New music still waits for the confirmed room: a tap in Find musik sends nothing.
    act(() => { useNav.getState().push('find'); });
    await user.click(within(musicView()).getByRole('radio', {name: 'Kunstnere'}));
    const [artist] = await within(musicView()).findAllByRole('button', {name: /^Afspil .*Kunstner$/});
    expect(artist).toBeDefined();
    await user.click(artist ?? document.body);
    expect(called('play_media')).toHaveLength(0);
  });

  it('music with no verified account on another speaker never takes over the room', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('media_player.stue', 'playing', {media_title: 'Kun i Stue', media_artist: 'Bon Iver',
        media_content_id: 'spotify:track:0', podconnect_source: 'spotify'});
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
    });
    await showRoomPlayer();
    const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    await waitFor(() => {
      expect(aside.getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'})).toBeTruthy();
      expect(aside.queryByText('Kun i Stue', {ignore: '[aria-hidden="true"] *'})).toBeNull();
    });
    expect(aside.queryByRole('button', {name: 'Pause'})).toBeNull();
    expect(useSpeakers.getState().nextDestination).toBeNull();
    await user.click(aside.getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'}));
    expect(called('media_pause')).toHaveLength(0);
    expect(called('music_move')).toHaveLength(0);
  });

  // Function review 30 Nov §3.2: the account paused in Karla's room must never be resumed from the wall. A pause on
  // another speaker is not shown here; the wall's player is its own room's, and its play key targets that room.
  it('your music paused on another speaker is not offered: the wall never resumes another room', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('media_player.stue', 'paused', {media_title: 'Kun i Stue', media_artist: 'Bon Iver',
        media_content_id: 'spotify:track:0', podconnect_source: 'spotify'});
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
    });
    await showRoomPlayer();
    const article = screen.getByRole('article', {name: /^Køkkenalrum/});
    // The kitchen's own track dissolves out in place (the kit's source cross-fade: hidden and inert while it goes);
    // Stue's paused track never comes in.
    expect(within(article).queryByText('Kun i Stue', {ignore: '[aria-hidden="true"] *'})).toBeNull();
    expect(within(article).queryByRole('button', {name: 'Afspil'})).toBeNull();
    expect(within(article).getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'})).toBeTruthy();
    await user.click(within(article).getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'}));
    expect(called('media_play')).toHaveLength(0);
  });

  // Owner, 30 Nov: »tapping the media player doesn't show the queue«. A tap on the card that is not one of its
  // controls opens Afspiller in every state: playing, paused and a start on its way.
  it('a tap on the player card opens Afspiller in every state; its controls never do', async () => {
    const user = userEvent.setup();
    mount();
    const card = () => screen.getAllByRole('article').find(node => node.closest('aside')) ?? null;
    const openFrom = async (setup: () => void) => {
      act(() => {
        useNav.getState().home();
        setup();
      });
      const article = card();
      if (!article) throw new Error('no player card');
      // The title shown now (a title on its way out may still fade beside it).
      await user.click([...article.querySelectorAll('span.text-2xl')].at(-1) ?? article);
      await waitFor(() => {
        expect(useNav.getState().stack.at(-1)?.screen, article.getAttribute('aria-label') ?? '').toBe('find');
        expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
      });
    };
    await openFrom(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {});
    });
    await openFrom(() => {
      fake.patch('media_player.kokkenalrum', 'paused', {});
    });
    // A start on its way (the speaker does not answer yet).
    fake.mode = 'silent';
    act(() => {
      startMusic('media_player.kokkenalrum', {uri: `spotify:track:${'3'.padStart(22, '0')}`, kind: 'music',
        title: 'Flume', artist: 'Bon Iver', artwork: null}, 'find');
    });
    expect(card()?.getAttribute('data-player-state')).toBe('starting');
    await openFrom(() => undefined);
    fake.mode = 'confirm';
    act(() => {
      commands.store.setState({wishes: {}});
      useSpeakers.setState({pending: null});
    });
    await openFrom(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Holocene', media_artist: 'Bon Iver',
        media_content_id: 'spotify:track:0', podconnect_source: 'spotify'});
    });
    // A control on the card stays a control: the play key pauses and opens nothing.
    act(() => {
      useNav.getState().home();
    });
    const pauses = called('media_pause').length;
    const shown = card();
    if (!shown) throw new Error('no player card');
    await user.click(within(shown).getByRole('button', {name: 'Pause'}));
    expect(useNav.getState().stack.at(-1)?.screen).toBe('home');
    expect(called('media_pause')).toHaveLength(pauses + 1);
  });

  it('another login here while your music plays elsewhere: shown, never controlled, and no move key', () => {
    mount();
    act(() => {
      fake.patch('media_player.stue', 'playing', {media_title: 'Flume', media_artist: 'Bon Iver',
        media_content_id: 'spotify:track:3', podconnect_source: 'spotify'});
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'AirPlay', media_artist: 'Emmas iPhone',
        podconnect_account: 'other'});
    });
    const article = screen.getByRole('article', {name: 'Køkkenalrum: En anden Spotify-konto spiller her'});
    expect(within(article).queryByRole('button', {name: /^Flyt/})).toBeNull();
    expect(article.textContent).not.toMatch(/Din musik · spiller i/);
  });

  it('A5: the timeline seeks once on release; HA’s position confirms it', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'paused', {supported_features: 1 | 2 | 4 | 16 | 32 | 16384,
        media_duration: 200, media_position: 50, media_position_updated_at: new Date().toISOString()});
    });
    const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    const timeline = await aside.findByRole('slider', {name: 'Tidslinje'});
    act(() => {
      timeline.focus();
    });
    await user.keyboard('{ArrowRight}');
    // An absolute position (a key press may report the same value as its change and its end; both say 51).
    expect([...new Set(called('media_seek').map(call => `${String(call.entityId)} ${String(call.data.seek_position)}`))])
      .toEqual(['media_player.kokkenalrum 51']);
  });

  // Player-Tom (A-Player »idle«): the empty player reads its own rows, with Find musik's queries (one cache).
  const showIdle = async () => {
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined});
      fake.patch('media_player.stue', 'idle', {});
    });
    await showRoomPlayer();
    return within(screen.getByRole('complementary', {name: 'Rummets musik'}));
  };

  // A route lost on pause is an offer to start again in that room, never a still-loaded song.
  const kitchen = 'media_player.kokkenalrum';
  const interrupted = {id: 'a'.repeat(32), uri: `spotify:track:${'5'.padStart(22, '0')}`, title: 'Holocene',
    artists: ['Bon Iver'], position_ms: 83_123, duration_ms: 300_000};
  const continueLabel = 'Fortsæt Holocene fra 1:23';
  const showInterrupted = async () => {
    queryClient.clear();
    mount(hass => {
      hass.patch(kitchen, 'idle', {media_title: undefined, media_content_id: undefined, media_artist: undefined,
        podconnect_source: null, podconnect_account: 'unknown', podconnect_interrupted: interrupted});
      hass.patch('media_player.stue', 'idle', {});
    });
    await showRoomPlayer();
    return within(screen.getByRole('complementary', {name: 'Rummets musik'}));
  };

  it('interrupted: resumes only by explicit tap, once, and waits for the real URI on that speaker', async () => {
    const aside = await showInterrupted();
    const button = await aside.findByRole('button', {name: continueLabel});
    expect(aside.getByText('Fra 1:23 · Bon Iver')).toBeTruthy();
    expect(aside.queryByRole('button', {name: 'Afspil'})).toBeNull();
    const recent = await aside.findByRole('group', {name: 'Hør igen'});
    expect(within(recent).queryByText('Holocene')).toBeNull();
    expect(called('play_media')).toHaveLength(0);
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => {
      expect(called('play_media')).toHaveLength(1);
    });
    expect(called('play_media')[0]).toMatchObject({domain: 'media_player', entityId: kitchen,
      data: {media_content_type: 'music', media_content_id: `podconnect:resume:${interrupted.id}`}});
    expect(useSpeakers.getState().pending?.uri).toBe(interrupted.uri);
    expect(commands.store.getState().wishes[START_KEY]?.value).toBe(interrupted.uri);
    act(() => {
      fake.patch(kitchen, 'playing', {media_title: 'Holocene', media_content_id: interrupted.uri,
        podconnect_source: 'spotify', podconnect_account: 'own', podconnect_interrupted: undefined});
    });
    await waitFor(() => {
      expect(useSpeakers.getState().pending).toBeNull();
      expect(aside.getByRole('button', {name: 'Pause'})).toBeTruthy();
    });
  });

  it('interrupted: ignores expired, invalid, offline and cross-account offers, also when a stale row is tapped',
    async () => {
      const aside = await showInterrupted();
      const button = await aside.findByRole('button', {name: continueLabel});
      act(() => {
        fake.patch(kitchen, 'idle', {podconnect_interrupted: {...interrupted, id: 'b'.repeat(32)}});
        button.click();
      });
      expect(called('play_media')).toHaveLength(0);
      for (const bad of [null, {...interrupted, id: 'bad'}, {...interrupted, uri: 'spotify:track:bad'},
        {...interrupted, position_ms: -1}, {...interrupted, position_ms: 300_000}]) {
        act(() => {
          fake.patch(kitchen, 'idle', {podconnect_interrupted: bad});
        });
        await waitFor(() => {
          expect(aside.queryByRole('group', {name: 'Fortsæt'})).toBeNull();
        });
      }
      act(() => {
        fake.patch(kitchen, 'idle', {podconnect_interrupted: interrupted, podconnect_account: 'other'});
      });
      expect(aside.queryByRole('button', {name: continueLabel})).toBeNull();
      act(() => {
        fake.patch(kitchen, 'idle', {podconnect_account: 'unknown'});
      });
      const shown = await aside.findByRole('button', {name: continueLabel});
      act(() => {
        fake.setConnected(false);
        shown.click();
      });
      await waitFor(() => {
        expect(aside.queryByRole('button', {name: continueLabel})).toBeNull();
      });
      expect(called('play_media')).toHaveLength(0);
    });

  it('interrupted: a fresh start supersedes a recovery even if its receipt arrives last', async () => {
    const aside = await showInterrupted();
    const button = await aside.findByRole('button', {name: continueLabel});
    let answer!: (receipt: object) => void;
    const old = fake.handlerOf('media_player.play_media');
    fake.handle('media_player.play_media', (data, to, reply) => {
      if (data.media_content_id === `podconnect:resume:${interrupted.id}`) {
        return new Promise(resolve => { answer = resolve; });
      }
      return old?.(data, to, reply);
    });
    act(() => {
      button.click();
    });
    await waitFor(() => {
      expect(called('play_media')).toHaveLength(1);
    });
    act(() => {
      startMusic(kitchen, {kind: 'music', title: 'Flume', artist: 'Bon Iver', artwork: null,
        uri: `spotify:track:${'3'.padStart(22, '0')}`}, 'idle');
      answer({context: {id: 'late'}});
    });
    await waitFor(() => {
      expect(aside.getByText('Flume')).toBeTruthy();
      expect(useSpeakers.getState().pending).toBeNull();
    });
    expect(called('play_media')).toHaveLength(2);
  });

  it('interrupted: no retry after a missing confirmation, a refusal or a reconnect', async () => {
    const aside = await showInterrupted();
    const button = await aside.findByRole('button', {name: continueLabel});
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      act(() => {
        button.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(START_WAIT_MS + 1);
      });
      expect(useSpeakers.getState().failed?.outcome).toBe('unknown');
      expect(useSpeakers.getState().pending).toBeNull();
      act(() => {
        fake.setConnected(false);
        fake.setConnected(true);
      });
      expect(called('play_media')).toHaveLength(1);
      fake.mode = 'refuse';
      const next = await aside.findByRole('button', {name: continueLabel});
      act(() => {
        next.click();
      });
      await waitFor(() => {
        expect(useSpeakers.getState().failed?.outcome).toBe('rejected');
      });
      expect(called('play_media')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Player-Tom shares Musik L’s first AI pick before and after opening Find musik', async () => {
    queryClient.clear();
    fakeFindMusic.addon = 'up';
    const user = userEvent.setup();
    mount();
    const aside = await showIdle();
    const period = discoveryPeriodLabel(Date.now());
    await aside.findByRole('group', {name: 'Hør igen'});
    await aside.findByRole('group', {name: period});
    expect(called('music_picks')).toHaveLength(1);
    expect(called('play_media')).toHaveLength(0);
    act(() => {
      useNav.getState().push('find');
    });
    await within(musicView()).findByText('Hygge i regnvejret');
    expect(called('music_picks')).toHaveLength(1);
    act(() => {
      useNav.getState().back();
    });
    await showRoomPlayer();
    const pick = await aside.findByRole('group', {name: period});
    // One suggestion row: the first AI pick for now, a playlist (»Spotify-playliste«).
    const [suggestion, ...more] = within(pick).getAllByRole('button');
    expect(more).toHaveLength(0);
    expect(suggestion?.getAttribute('aria-label')).toBe('Afspil Rainy Jazz');
    expect(within(pick).getByText('Spotify-playliste')).toBeTruthy();
    const again = await aside.findByRole('group', {name: 'Hør igen'});
    expect(within(again).getAllByRole('button')).toHaveLength(2);
    expect(aside.getByRole('button', {name: 'Find musik'})).toBeTruthy();
    // One read each (the page keeps Find musik's reads warm from its start: FindMusicPrefetch); opening Find musik
    // again reads nothing again (the same keys).
    const shelf = (name: string) => called('music_shelf').filter(call => call.data.shelf === name);
    expect(shelf('recently_played')).toHaveLength(1);
    expect(shelf('top_tracks').length).toBeLessThanOrEqual(1);
    expect(called('music_picks')).toHaveLength(1);
    act(() => {
      useNav.getState().push('find');
    });
    await within(mounted('#find-view')).findByRole('group', {name: 'Fortsæt'});
    expect(shelf('recently_played')).toHaveLength(1);
    expect(shelf('top_tracks')).toHaveLength(1);
    expect(called('music_picks')).toHaveLength(1);
    await user.click(await screen.findByRole('button', {name: 'Åbn afspiller'}));
    // A tap starts it on the room’s speaker; a newer tap (here on Find musik) replaces it (last tap wins).
    // The speaker does not answer yet: the playlist's first song is the one tapped next, which it would play already.
    fake.mode = 'silent';
    await user.click(await aside.findByRole('button', {name: 'Afspil Rainy Jazz'}));
    const [track] = await within(mounted('#find-view')).findAllByRole('button', {name: /^Afspil .* · Bon Iver$/});
    if (track) await user.click(track);
    await waitFor(() => {
      const plays = called('play_media').map(call => `${String(call.entityId)} ${String(call.data.media_content_id)}`);
      expect(plays).toHaveLength(2);
      expect(plays[0]).toBe(`media_player.kokkenalrum ${FAKE_PLAYLISTS[0]?.uri ?? ''}`);
      expect(plays[1]).toMatch(/^media_player\.kokkenalrum spotify:track:/);
    });
  });

  it('Player-Tom without AI picks (HA Green): no suggestion row, »Hør igen« and Find musik stand', async () => {
    queryClient.clear();
    fakeFindMusic.addon = 'ai_unavailable';
    try {
      mount();
      const aside = await showIdle();
      await aside.findByRole('group', {name: 'Hør igen'});
      expect(called('music_picks')).toHaveLength(1);
      expect(aside.queryByRole('group', {name: discoveryPeriodLabel(Date.now())})).toBeNull();
      expect(aside.getByRole('button', {name: 'Find musik'})).toBeTruthy();
      act(() => { useNav.getState().back(); });
      await screen.findByRole('button', {name: /^Musik, Hør igen/});
    } finally {
      fakeFindMusic.addon = 'up';
    }
  });

  it('a playing player shows no »Hør igen«, and Find musik\'s reads from the start are each read once', async () => {
    queryClient.clear();
    mount();
    const aside = within(await screen.findByRole('complementary', {name: 'Rummets musik'}));
    // The page keeps Find musik's reads warm from its start (FindMusicPrefetch), once each, never twice; the AI picks
    // are read once by Musik L even while a track is playing.
    await waitFor(() => {
      expect(called('music_shelf').filter(call => call.data.shelf === 'recently_played')).toHaveLength(1);
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(called('music_picks')).toHaveLength(1);
    for (const service of ['music_moods', 'music_recent', 'music_playlists'])
      expect(called(service).length).toBeLessThanOrEqual(1);
    for (const name of ['recently_played', 'top_tracks'])
      expect(called('music_shelf').filter(call => call.data.shelf === name)).toHaveLength(1);
    expect(aside.queryByRole('group', {name: 'Hør igen'})).toBeNull();
  });

  it('a choice during the warm-up waits for the room’s own state, then moves the music once', async () => {
    const user = userEvent.setup();
    mount();
    const kitchen = fake.hass.states['media_player.kokkenalrum'];
    if (kitchen) lastKnownPlayers.setState({models: {'media_player.kokkenalrum': playerModel(kitchen)}});
    act(() => {
      fake.patch('media_player.kokkenalrum', 'unavailable', {});
    });
    const {sheet, speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    expect(called('music_move')).toHaveLength(0);
    expect(within(sheet).getByText('Afventer bekræftelse af afspilningen.')).toBeTruthy();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {});
    });
    await waitFor(() => {
      expect(called('music_move')).toHaveLength(1);
    });
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {volume_level: 0.31});
    });
    expect(called('music_move')).toHaveLength(1);
  });

  it('Radio: a station starts on the room’s speaker, the speaker confirms it, and Stop stops it', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      useNav.getState().push('radio');
    });
    const radio = within(mounted('#radio-view'));
    const station = await radio.findByRole('button', {name: 'P3 · Afspil på Køkkenalrum'});
    // The screen takes taps once its slide has given it pointer events (a waiting screen takes none).
    await waitFor(() => {
      expect(getComputedStyle(station.closest<HTMLElement>('[data-screen]') ?? station).pointerEvents)
        .not.toBe('none');
      const button = radio.getByRole<HTMLButtonElement>('button', {name: 'P3 · Afspil på Køkkenalrum'});
      expect(button.disabled).toBe(false);
    });
    // One activation (a virtual click, as assistive technology sends it): a pointer sequence could be cancelled by a
    // read landing between pointerdown and pointerup on a loaded test machine.
    act(() => {
      radio.getByRole('button', {name: 'P3 · Afspil på Køkkenalrum'}).click();
    });
    await waitFor(() => {
      expect(called('radio_command').map(call => call.data)).toEqual([{action: 'start', station_id: 'p3',
        target_id: 'kitchen'}]);
    });
    await waitFor(() => {
      expect(fake.hass.states['media_player.kokkenalrum']?.attributes.podconnect_source).toBe('radio');
    });
    // The hero shows P3 live (the needle on the scale); Stop is the player's (the radio plays through it).
    await waitFor(() => {
      expect(mounted('#radio-view').querySelector('[data-radio-phase]')?.getAttribute('data-radio-phase'))
        .toBe('spiller');
    });
    expect(radio.getByRole('img', {name: 'Stationsskala, valgt P3'})).toBeTruthy();
    await user.click(within(screen.getByRole('complementary', {name: 'Rummets musik'}))
      .getByRole('button', {name: 'Stop'}));
    await waitFor(() => {
      expect(fake.hass.states['media_player.kokkenalrum']?.state).toBe('idle');
    });
    expect(called('radio_command').map(call => call.data.action)).toEqual(['start', 'stop']);
    // Speakers forgets the station at the stop; the page keeps it (Stoppet), in the hero and in the player, and the
    // player's Afspil starts it again on the same speaker.
    await waitFor(() => {
      expect(mounted('#radio-view').querySelector('[data-radio-phase]')?.getAttribute('data-radio-phase'))
        .toBe('stoppet');
    });
    expect(radio.getByRole('img', {name: 'Stationsskala, valgt P3'})).toBeTruthy();
    const player = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    expect(player.getByText('Stoppet')).toBeTruthy();
    await user.click(player.getByRole('button', {name: 'Afspil'}));
    await waitFor(() => {
      expect(called('radio_command').map(call => call.data)).toEqual([
        {action: 'start', station_id: 'p3', target_id: 'kitchen'}, {action: 'stop'},
        {action: 'start', station_id: 'p3', target_id: 'kitchen'}]);
    });
    await waitFor(() => {
      expect(mounted('#radio-view').querySelector('[data-radio-phase]')?.getAttribute('data-radio-phase'))
        .toBe('spiller');
    });
  });

  it('Radio on the speaker chosen in »Afspil på« shows in the player, and Stop stops it there', async () => {
    const user = userEvent.setup();
    mount();
    const {sheet, speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    act(() => {
      useNav.getState().push('radio');
    });
    const radio = within(mounted('#radio-view'));
    await waitFor(() => {
      const button = radio.getByRole<HTMLButtonElement>('button', {name: 'P3 · Afspil på Stue'});
      expect(button.disabled).toBe(false);
      expect(getComputedStyle(button.closest<HTMLElement>('[data-screen]') ?? button).pointerEvents).not.toBe('none');
    });
    act(() => {
      radio.getByRole('button', {name: 'P3 · Afspil på Stue'}).click();
    });
    await waitFor(() => {
      expect(fake.hass.states['media_player.stue']?.attributes.podconnect_source).toBe('radio');
    });
    const player = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    await waitFor(() => {
      expect(player.getByRole('button', {name: 'Højttaler: Stue · Vælg højttaler'})).toBeTruthy();
      expect(player.getByText('Direkte radio')).toBeTruthy();
    });
    await user.click(player.getByRole('button', {name: 'Stop'}));
    await waitFor(() => {
      expect(fake.hass.states['media_player.stue']?.state).toBe('idle');
    });
  });

  it('Radio: a tap on the station that plays is nothing (no restart)', async () => {
    mount();
    act(() => {
      useNav.getState().push('radio');
    });
    const radio = within(mounted('#radio-view'));
    await waitFor(() => {
      const button = radio.getByRole<HTMLButtonElement>('button', {name: 'P1 · Afspil på Køkkenalrum'});
      expect(button.disabled).toBe(false);
    });
    act(() => {
      radio.getByRole('button', {name: 'P1 · Afspil på Køkkenalrum'}).click();
    });
    await waitFor(() => {
      expect(mounted('#radio-view').querySelector('[data-radio-phase]')?.getAttribute('data-radio-phase'))
        .toBe('spiller');
    });
    act(() => {
      radio.getByRole('button', {name: 'P1 · Afspil på Køkkenalrum'}).click();
    });
    // While it starts, too: the start already on its way is the answer.
    act(() => {
      radio.getByRole('button', {name: 'P3 · Afspil på Køkkenalrum'}).click();
    });
    act(() => {
      radio.getByRole('button', {name: 'P3 · Afspil på Køkkenalrum'}).click();
    });
    await waitFor(() => {
      expect(called('radio_command').map(call => call.data.station_id)).toEqual(['p1', 'p3']);
    });
  });

  it('Radio: »Afspil på« picks the speaker before a start, and the start goes there', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      useNav.getState().push('radio');
    });
    const radio = within(mounted('#radio-view'));
    const where = await radio.findByRole('button', {name: 'Afspil på Køkkenalrum'});
    await waitFor(() => {
      expect(getComputedStyle(where.closest<HTMLElement>('[data-screen]') ?? where).pointerEvents).not.toBe('none');
    });
    await user.click(where);
    const sheet = await screen.findByRole('dialog', {name: 'Afspil på'});
    const stue = within(sheet).getByRole<HTMLButtonElement>('button', {name: 'Stue HomePod'});
    expect(stue.disabled).toBe(false);
    await user.click(stue);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', {name: 'Afspil på'})).toBeNull();
    });
    expect(called('radio_command')).toHaveLength(0);
    act(() => {
      radio.getByRole('button', {name: 'P8 Jazz · Afspil på Stue'}).click();
    });
    await waitFor(() => {
      expect(called('radio_command').map(call => call.data)).toEqual([{action: 'start', station_id: 'p8-jazz',
        target_id: 'living'}]);
    });
  });

  it('Radio that cannot be reached is said so', async () => {
    mount();
    // Hjem's Radio widget holds the subscription from the start (its first push has landed); the integration pushes
    // the change.
    expect(await screen.findByRole('button', {name: 'Radio, Vælg station'})).toBeTruthy();
    fake.subscribers.set('podvoice/radio_subscribe', () => ({ok: true, available: false, reason: 'unreachable'}));
    act(() => {
      fake.pushAll('podvoice/radio_subscribe');
    });
    expect(await screen.findByRole('button', {name: 'Radio, Ikke tilgængelig'})).toBeTruthy();
    act(() => {
      useNav.getState().push('radio');
    });
    await waitFor(() => {
      expect(within(mounted('#radio-view')).getByText('PodConnect Speakers svarer ikke.')).toBeTruthy();
    });
    // Unavailable: a grey scale with no needle, and every station tile disabled.
    const view = mounted('#radio-view');
    expect(view.querySelector('[data-radio-phase]')?.getAttribute('data-radio-phase')).toBe('ikketilg');
    expect(view.querySelector('[data-needle]')).toBeNull();
    expect(within(view).getAllByRole<HTMLButtonElement>('button', {name: /^P/}).every(tile => tile.disabled))
      .toBe(true);
  });
});

describe('the speaker picker’s lifecycle', () => {
  beforeEach(() => {
    resetSpeakers();
    commands.store.setState({wishes: {}});
  });

  // Green, 3 Dec: the wall page restarted at 13:06 with Karla's room last played at 10:03. A choice older than the
  // 10-minute rule is not restored: the page starts on the wall's room, shown and targeted alike.
  it('after a reload only a choice younger than 10 min is restored; an older one is gone', () => {
    const now = Date.now();
    try {
      localStorage.setItem(SELECTED_KEY, JSON.stringify({to: 'media_player.karla', at: now - 3 * 60 * 60_000}));
      expect(storedSelection()).toBeNull();
      localStorage.setItem(SELECTED_KEY, JSON.stringify({to: 'media_player.karla', at: now - 60_000}));
      expect(storedSelection()).toBe('media_player.karla');
      localStorage.setItem(SELECTED_KEY, '{"to": 7}');
      expect(storedSelection()).toBeNull();
    } finally {
      localStorage.removeItem(SELECTED_KEY);
    }
  });

  it('a tap during a start is queued and made once when the start settled; dropped after 30 s', () => {
    const moves: string[][] = [];
    const picker = speakerPicker(commands, {
      move: (from: string, to: string) => moves.push([from, to]),
    } as never);
    const playing = {entity_id: 'media_player.a', state: 'playing', attributes: {media_title: 'Holocene'},
      last_changed: '', last_updated: ''};
    const context = {from: 'media_player.a', entity: playing, lastKnownActive: false, starting: true, now: 1000};
    expect(picker.choose('media_player.b', context)).toBe('queued');
    expect(picker.runQueued(context)).toBeNull();
    expect(picker.runQueued({...context, starting: false, now: 2000})).toBe('move');
    expect(picker.runQueued({...context, starting: false, now: 3000})).toBeNull();
    expect(moves).toEqual([['media_player.a', 'media_player.b']]);
    picker.choose('media_player.b', context);
    expect(picker.runQueued({...context, starting: false, now: 40_000})).toBeNull();
    expect(moves).toHaveLength(1);
    expect(START_KEY).toBe('music:start');
  });

  // Owner rule 6 (13 Nov, restated 30 Nov): the player owns the speaker choice. A start never spends it; the player
  // keeps the chosen speaker until another is chosen (RoomPlayer gives it back to the wall's room after 10 quiet min).
  it('»Afspil på«: the chosen speaker stays the player’s after a start, and a warm-up choice is dropped after 30 s', () => {
    vi.useFakeTimers();
    try {
      const picker = speakerPicker(commands, {move: () => undefined} as never);
      const idle = {entity_id: 'media_player.a', state: 'idle', attributes: {}, last_changed: '', last_updated: ''};
      const context = {from: 'media_player.a', entity: idle, lastKnownActive: false, starting: false};
      expect(picker.choose('media_player.karla', context)).toBe('destination');
      expect(useSpeakers.getState().nextDestination).toBe('media_player.karla');
      consumeDestination();
      vi.advanceTimersByTime(SELECTED_IDLE_MS + 1);
      expect(useSpeakers.getState().nextDestination).toBe('media_player.karla');
      // A warm-up that never ends: the queued choice is dropped after 30 s, never made later.
      const warming = {...context, entity: null, lastKnownActive: true, now: 1000};
      expect(picker.choose('media_player.b', warming)).toBe('queued');
      expect(picker.runQueued({...warming, now: 1000 + QUEUED_MS + 1})).toBeNull();
      expect(useSpeakers.getState().queued).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the player: one source, its own place, never empty in a hand-over (owner, 2 Dec)', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    resetLastStation();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
    fakeSpeakerRooms.speakers = [];
  });
  const card = () => {
    const article = within(screen.getByRole('complementary', {name: 'Rummets musik'})).queryByRole('article');
    if (!article) throw new Error('no player card');
    return article;
  };
  const startRadio = async () => {
    // Voice (not the wall) starts P3 in the kitchen: Speakers plays it and pushes its state.
    await act(async () => {
      await fake.hass.callService('podvoice', 'radio_command', {action: 'start', station_id: 'p3',
        target_id: 'kitchen'}, undefined, false, true);
    });
    await waitFor(() => {
      expect(card().textContent).toContain('Direkte radio');
    });
  };

  it('a skip settles on the new track and never says its outcome is unknown, however late HA answers', async () => {
    const user = userEvent.setup();
    mount();
    // PodConnect answers a skip only after its own admission and read: here, never within the wish's time.
    fake.mode = 'silent';
    await user.click(within(card()).getByRole('button', {name: 'Næste'}));
    expect(called('media_next_track')).toHaveLength(1);
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Next song', media_artist: 'Someone',
        media_content_id: 'spotify:track:next'});
    });
    expect(within(card()).getByText('Next song')).toBeTruthy();
    // The new track is the answer: the wish ended with it, so no timeout can turn it into a notice later.
    expect(commands.store.getState().wishes).toEqual({});
    expect(card().textContent).not.toMatch(/[Ii]kke bekræftet/);
  });

  it('a skip HA never answers ends quietly: the player shows the speaker as it is, no text', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      mount();
      fake.mode = 'silent';
      act(() => {
        within(card()).getByRole('button', {name: 'Forrige'}).click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(called('media_previous_track')).toHaveLength(1);
      expect(card().textContent).not.toMatch(/[Ii]kke bekræftet/);
      expect(commands.store.getState().wishes).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it('the cover opens the source\'s own place: the queue for Spotify, Radio for the radio', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(within(card()).getByRole('button', {name: /^Vis kø/}));
    await waitFor(() => {
      expect(useNav.getState().stack.at(-1)?.screen).toBe('find');
      expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
    });
    act(() => {
      useNav.getState().home();
    });
    await startRadio();
    // The station's logo and name are the radio's cover: a press on the card opens Radio, never the queue.
    await user.click(within(card()).getByRole('img', {name: 'P3'}));
    await waitFor(() => {
      expect(useNav.getState().stack.at(-1)?.screen).toBe('radio');
    });
    expect(useNav.getState().stack.map(route => route.screen)).not.toContain('find');
  });

  it('the light behind the player is read from the shown artwork, the station\'s logo too', async () => {
    const read: string[] = [];
    const RealImage = globalThis.Image;
    globalThis.Image = class extends RealImage {
      override set src(value: string) {
        read.push(value);
      }
    };
    try {
      mount();
      await startRadio();
      await waitFor(() => {
        expect(read.some(src => src.endsWith('radio-p3.svg'))).toBe(true);
      });
    } finally {
      globalThis.Image = RealImage;
    }
  });

  it('a source without artwork lights the player with the kit\'s neutral', () => {
    mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {entity_picture: undefined});
    });
    const lights = [...card().querySelectorAll<HTMLElement>('i.blur-\\[44px\\]')];
    expect(lights).toHaveLength(3);
    // The neutral's own light (mixed with white as the kit mixes a cover's tone).
    expect(lights[0]?.style.backgroundColor.replaceAll(' ', '')).toBe(mixTone(NEUTRAL_TONE, '#FFFFFF', 0.25));
  });

  it('Spotify to radio: the player keeps the music (pending) until the radio reports, never the empty player',
    async () => {
      HANDOVER.ms = 8000;
      try {
        mount();
        const seen: string[] = [];
        const observer = new MutationObserver(() => {
          seen.push(card().getAttribute('data-player-state') ?? '');
        });
        observer.observe(screen.getByRole('complementary', {name: 'Rummets musik'}),
          {subtree: true, attributes: true, childList: true});
        const playing = fake.hass.states['media_player.kokkenalrum']?.attributes.media_title as string;
        // PodConnect stops Spotify first: for a moment the speaker reports nothing.
        act(() => {
          fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
            media_content_id: undefined});
        });
        expect(card().getAttribute('data-player-state')).toBe('handover');
        expect(card().getAttribute('aria-busy')).toBe('true');
        expect(within(card()).getByText(playing)).toBeTruthy();
        expect(within(card()).queryByText('Vælg musik')).toBeNull();
        await startRadio();
        observer.disconnect();
        expect(seen).not.toContain('idle');
        expect(card().getAttribute('data-player-state')).not.toBe('handover');
      } finally {
        HANDOVER.ms = 0;
      }
    });

  it('a hand-over that brings nothing ends in the honest empty player after the hold', async () => {
    HANDOVER.ms = 200;
    try {
      mount();
      act(() => {
        fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
          media_content_id: undefined});
      });
      expect(card().getAttribute('data-player-state')).toBe('handover');
      await waitFor(() => {
        expect(screen.getByRole('complementary', {name: 'Chad'})).toBeTruthy();
      });
      await showRoomPlayer();
      expect(card().getAttribute('data-player-state')).toBe('idle');
      expect(within(card()).getByText('Vælg musik')).toBeTruthy();
    } finally {
      HANDOVER.ms = 0;
    }
  });

  it('a pause is not a hand-over: paused, then stopped, shows the empty player at once', async () => {
    HANDOVER.ms = 8000;
    try {
      mount();
      await screen.findByRole('button', {name: 'Pause'});
      act(() => {
        fake.patch('media_player.kokkenalrum', 'paused', {});
      });
      act(() => {
        fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
          media_content_id: undefined});
      });
      // A room read is asynchronous, but the 8-second hold must not gate a stop after a pause.
      await screen.findByRole('complementary', {name: 'Chad'});
      await showRoomPlayer();
      expect(card().getAttribute('data-player-state')).toBe('idle');
    } finally {
      HANDOVER.ms = 0;
    }
  });
});

describe('G7: music entries and routes', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
    fakeSpeakerRooms.speakers = [];
  });

  const state = (value: string, attributes: Record<string, unknown> = {}) =>
    ({entity_id: 'media_player.x', state: value, attributes, last_changed: '', last_updated: ''});

  it('own music needs a track, and radio is not own music', () => {
    expect(ownMusic(state('paused'))).toBe(false);
    expect(ownMusic(state('paused', {media_title: 'Holocene'}))).toBe(true);
    expect(ownMusic(state('playing', {media_content_id: 'spotify:track:x'}))).toBe(true);
    expect(ownMusic(state('playing', {media_title: 'P3', podconnect_source: 'radio'}))).toBe(false);
  });

  it('a speaker paused elsewhere with no track is not »away«; Musik on Hjem opens Find musik', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
      fake.patch('media_player.stue', 'paused', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
    });
    const aside = within(await screen.findByRole('complementary', {name: 'Chad'}));
    expect(aside.getByRole('button', {name: 'Vælg musik'})).toBeTruthy();
    expect(document.querySelector('[data-player-state="away"]')).toBeNull();
    await user.click(screen.getByRole('button', {name: /^Musik, (Forslag|Find musik|Playlister|Hør igen)/}));
    expect(useNav.getState().stack.at(-1)?.screen).toBe('find');
  });

  it('while paused, Musik opens Find musik and keeps the same AI suggestions on return', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'paused', {});
    });
    const home = await screen.findByRole('button', {name: /^Musik, Forslag/});
    expect(called('music_picks')).toHaveLength(1);
    await user.click(home);
    expect(await within(musicView()).findByText('Hygge i regnvejret')).toBeTruthy();
    await waitFor(() => {
      expect(called('music_playlists')).toHaveLength(1);
    });
    act(() => {
      useNav.getState().back();
    });
    const widget = await screen.findByRole('button', {name: /^Musik, Forslag/});
    expect(widget.getAttribute('aria-label')).toBe(home.getAttribute('aria-label'));
    expect(widget.getAttribute('data-opens')).toBe('find');
    await user.click(widget);
    expect(useNav.getState().stack.at(-1)?.screen).toBe('find');
    expect(called('music_picks')).toHaveLength(1);
    expect(called('play_media')).toHaveLength(0);
  });

  it('prepares Lyt nu behind Hjem after a direct queue without changing the route or starting music', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole('button', {name: /^Musik, Forslag/});
    await openMusic(user);
    act(() => { useNav.getState().back(); });
    const direct = useNav.getState().findPages;
    expect(direct.at(-1)).toMatchObject({kind: 'queue', direct: true});
    act(() => { useNav.getState().prewarm('find'); });
    expect(musicView().querySelector('#queue')).toBeNull();
    expect(useNav.getState().findPages).toBe(direct);
    expect(useNav.getState().stack.at(-1)?.screen).toBe('home');
    act(() => { useNav.getState().forget('find'); });
    expect(useNav.getState().findPages).toBe(direct);
    expect(called('play_media')).toHaveLength(0);
  });

  it('the cover opens Kø directly without browsing, even as playback ends', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole('button', {name: /^Musik, Forslag/});
    expect(called('music_picks')).toHaveLength(1);
    const view = await openMusic(user);
    expect(view.getByRole('radio', {name: 'Kø', checked: true})).toBeTruthy();
    expect(view.queryByRole('button', {name: 'Find musik'})).toBeNull();
    expect(called('music_picks')).toHaveLength(1);
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
    });
    // No session in the room: a quiet »Intet i køen«, not an error (owner, 30 Nov).
    expect(within(musicView()).getByText(QUEUE_NONE_TEXT)).toBeTruthy();
    expect(musicView().querySelector('#queue')?.getAttribute('data-status')).toBe('quiet');
    await user.click(view.getByRole('radio', {name: 'Lyt nu'}));
    expect(view.getByRole('radio', {name: 'Lyt nu', checked: true})).toBeTruthy();
    expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home', 'find']);
    act(() => { useNav.getState().back(); });
    expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home']);
  });

  it.each([
    ['nothing plays', 'Intet i køen', {media_title: undefined, media_artist: undefined, media_content_id: undefined,
      podconnect_source: null}, 'idle'],
    ['the radio plays', 'Radio har ingen kø', {media_title: undefined, media_artist: undefined,
      podconnect_source: 'radio'}, 'playing'],
  ] as const)('Kø says what to do instead of an empty card when %s', async (_name, title, attributes, state) => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole('button', {name: /^Musik, Forslag/});
    const view = await openMusic(user);
    act(() => { fake.patch('media_player.kokkenalrum', state, attributes); });
    const queue = within(musicView().querySelector<HTMLElement>('#queue') ?? document.createElement('i'));
    expect(queue.getByText(title)).toBeTruthy();
    expect(queue.getByText(/Så vises de næste sange her/)).toBeTruthy();
    expect(musicView().querySelector('#queue [data-row]')).toBeNull();
    await user.click(queue.getByRole('button', {name: 'Find musik'}));
    expect(view.getByRole('radio', {name: 'Lyt nu', checked: true})).toBeTruthy();
    expect(called('play_media')).toHaveLength(0);
  });

  it('Find musik marks the tile that plays once the speaker confirms the start', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', {name: /^Musik, /}));
    const [flume] = await screen.findAllByRole('button', {name: 'Afspil Flume · Bon Iver'});
    if (!flume) throw new Error('no Flume tile');
    const find = within(mounted('#find-view'));
    expect(flume.getAttribute('data-playing')).toBeNull();
    await user.click(flume);
    await waitFor(() => {
      expect(fake.hass.states['media_player.kokkenalrum']?.attributes.media_title).toBe('Flume');
    });
    await waitFor(() => {
      expect(find.getAllByRole('button', {name: 'Afspil Flume · Bon Iver'})
        .map(tile => tile.getAttribute('data-playing'))).toContain('true');
    });
    expect(find.getAllByText('Spiller').length).toBeGreaterThan(0);
  });
});

// Owner, 29 Nov: »the progress line moves only every other second; it must be every second«. PodConnect reads the
// room every 2 s and each report lands a little behind the running clock; the old rule held the shown place until
// the track caught up, so the clock stood still for a second after every report.
describe('the timeline counts every second and never steps back by itself', () => {
  const at = (position: number, since: number, playing = true) => ({key: 'a', position, since, playing});
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
    fakeSpeakerRooms.speakers = [];
  });
  it('keeps the running clock through report jitter, takes a seek and a new track', () => {
    const first = at(40, 0);
    expect(nextAnchor(null, first, 0)).toBe(first);
    // Two seconds later a report says 41.4 s (read 0.6 s late): the clock keeps counting from where it was.
    expect(positionAt(nextAnchor(first, at(41.4, 2000), 2000), 3000)).toBe(43);
    // A seek (far from the clock) and a new track are the speaker's own anchors.
    expect(nextAnchor(first, at(10, 2000), 2000).position).toBe(10);
    expect(nextAnchor(first, {...at(1, 2000), key: 'b'}, 2000).key).toBe('b');
  });

  // Owner, 30 Nov: pause made the time jump back 3–5 s and play jumped it forward again.
  it('pause and play never move the time: the count stops where the tap froze it and goes on from there', () => {
    const playing = at(40, 0);
    // The tap at 10 s froze the screen at 50 s; the speaker's pause report (a moment later, read a little early) says
    // 48.5 s: the time stays at 50.
    const paused = nextAnchor(playing, at(48.5, 12_000, false), 10_000);
    expect(paused.playing).toBe(false);
    expect(positionAt(paused, 60_000)).toBe(50);
    // Play: the speaker reports playing from 49.2 s at 70 s: the count goes on from 50, never back.
    const resumed = nextAnchor(paused, at(49.2, 70_000), 70_000);
    expect(positionAt(resumed, 71_000)).toBe(51);
  });
  it('ticks on the track’s own seconds', () => {
    expect(nextSecondIn(41.25)).toBe(758);
    expect(nextSecondIn(41)).toBe(1008);
  });
  it('lets the hidden timeline sleep while the mini player stays live, catching up before the first frame', () => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      mount();
      const elapsed = () => mounted('aside .tabular-nums span').textContent;
      const start = Date.now();
      act(() => {
        fake.patch('media_player.kokkenalrum', 'playing', {media_duration: 200, media_position: 50,
          media_position_updated_at: new Date(start).toISOString()});
      });
      expect(elapsed()).toBe('0:50');
      act(() => { useNav.getState().push('recipes'); });
      act(() => { vi.advanceTimersByTime(8000); });
      expect(elapsed()).toBe('0:50');
      act(() => { fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Ny sang'}); });
      expect(mounted('#mini-player').textContent).toContain('Ny sang');
      act(() => { useNav.getState().back(); });
      expect(elapsed()).toBe('0:58');
      hidden.mockReturnValue(true);
      fireEvent(document, new Event('visibilitychange'));
      act(() => { vi.advanceTimersByTime(8000); });
      expect(elapsed()).toBe('0:58');
      hidden.mockReturnValue(false);
      fireEvent(document, new Event('visibilitychange'));
      expect(elapsed()).toBe('1:06');
      act(() => { vi.advanceTimersByTime(1010); });
      expect(elapsed()).toBe('1:07');
      act(() => { useNav.getState().push('answers'); });
      act(() => { vi.advanceTimersByTime(8000); });
      expect(elapsed()).toBe('1:07');
      act(() => { fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Endnu en sang'}); });
      expect(mounted('#panel-mini-player').textContent).toContain('Endnu en sang');
      act(() => { useNav.getState().back(); });
      expect(elapsed()).toBe('1:15');
      act(() => { useRest.setState({active: true}); });
      act(() => { vi.advanceTimersByTime(8000); });
      expect(elapsed()).toBe('1:15');
      act(() => { useRest.getState().wake(); });
      expect(elapsed()).toBe('1:23');
    } finally {
      act(() => { useRest.setState({active: false}); });
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });
  it('the shown time advances by one every second while it plays, with reports every 2 s that land late',
    async () => {
      vi.useFakeTimers({shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval',
        'clearInterval', 'Date']});
      try {
        mount();
        const start = Date.now();
        act(() => {
          fake.patch('media_player.kokkenalrum', 'playing', {supported_features: 1 | 4 | 16 | 32 | 16384,
            media_duration: 200, media_position: 50, media_position_updated_at: new Date(start).toISOString()});
        });
        const aside = () => screen.getByRole('complementary', {name: 'Rummets musik'});
        const shown = () => aside().querySelector('.tabular-nums span')?.textContent ?? '';
        expect(shown()).toBe('0:50');
        const seen: string[] = [];
        for (let second = 1; second <= 6; second += 1) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(1000);
          });
          // Every 2 s PodConnect reports again, 0.7 s behind the clock.
          if (second % 2 === 0) {
            act(() => {
              fake.patch('media_player.kokkenalrum', 'playing', {media_position: 50 + second - 0.7,
                media_position_updated_at: new Date(start + second * 1000).toISOString()});
            });
          }
          seen.push(shown());
        }
        expect(seen).toEqual(['0:51', '0:52', '0:53', '0:54', '0:55', '0:56']);
      } finally {
        vi.useRealTimers();
      }
    });
});

// Owner, 29 Nov: »the queue is empty AGAIN while music plays«, »when I tap a song in the queue nothing happens«,
// »›Afspilning ikke bekræftet‹ shows while music evidently plays«, »the play button isn't the same as in the Spotify
// app«. Green 08:08: the queue read made the moment the song started said `unobserved` (PodConnect's account
// observation had not caught up), it was never read again, and the rows of a read without PodConnect's offer were
// locked as »Kun visning«.
describe('the queue follows the room’s engine', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
    fakeSpeakerRooms.speakers = [];
    queryClient.clear();
  });

  // The lead's queue spec (30 Nov): read when Afspiller opens, when the speaker's track changes, and once a minute
  // while it is open; nothing else. A shown list stays until a newer list replaces it; a placeholder is never drawn.
  it('first open with nothing known: quiet skeleton rows (no text), then the list', async () => {
    let answer: (() => void) | null = null;
    mount(own => {
      const real = own.handlerOf('podvoice.music_queue');
      own.handle('podvoice.music_queue', (data, entityId, returned) => new Promise(resolve => {
        answer = () => {
          resolve(real?.(data, entityId, returned));
        };
      }));
    });
    act(() => {
      useNav.getState().push('music');
    });
    await waitFor(() => {
      expect(answer).not.toBeNull();
    });
    expect(musicView().querySelectorAll('#queue [data-placeholder="true"]').length).toBeGreaterThan(0);
    expect(document.querySelector('#queue-meta')?.textContent).not.toMatch(/Henter|kunne ikke|svarer ikke/);
    act(() => {
      answer?.();
    });
    expect(await within(musicView()).findByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
    expect(musicView().querySelector('#queue [data-placeholder="true"]')).toBeNull();
  });

  it('a shown list never disappears: failed, Spotify-still-picking and empty answers for the same track keep it',
    async () => {
      vi.useFakeTimers({shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval',
        'clearInterval', 'Date']});
      try {
        const answers = [
          {response: {ok: true, status: 'unavailable', items: [], selectable: false}},
          {response: {ok: true, status: 'pending', items: [], selectable: false}},
          {response: {ok: true, status: 'empty', items: [], selectable: false}},
        ];
        let reads = 0;
        mount(own => {
          const real = own.handlerOf('podvoice.music_queue');
          own.handle('podvoice.music_queue', (data, entityId, returned) => {
            reads += 1;
            return reads <= 2 ? real?.(data, entityId, returned) : answers[(reads - 3) % answers.length];
          });
        });
        act(() => {
          useNav.getState().push('music');
        });
        const view = within(musicView());
        expect(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
        const opened = reads;
        // No reads in between: one calm refresh a minute, nothing on a timer of its own.
        await act(async () => {
          await vi.advanceTimersByTimeAsync(QUEUE_REFRESH_MS - 1000);
        });
        expect(reads).toBe(opened);
        for (let minute = 0; minute < 4; minute += 1) {
          // Someone stands at the wall (Ro waits for three quiet minutes).
          document.dispatchEvent(new Event('pointerdown'));
          await act(async () => {
            await vi.advanceTimersByTimeAsync(QUEUE_REFRESH_MS);
          });
          expect(view.getByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
          expect(musicView().querySelector('#queue [data-placeholder="true"]')).toBeNull();
        }
        expect(reads).toBeGreaterThan(opened + 2);
        expect(reads).toBeLessThanOrEqual(opened + 5);
      } finally {
        vi.useRealTimers();
      }
    });

  it('a song without a name is not drawn; the named rows are', async () => {
    resetQueueNames();
    mount(own => {
      const real = own.handlerOf('podvoice.music_queue');
      own.handle('podvoice.music_queue', (data, entityId, returned) => {
        const answer = real?.(data, entityId, returned) as {response: {items: {title: string}[]}};
        const items = answer.response.items.map((item, index) => (index === 0 ? {...item, title: '', artist: ''} : item));
        return {response: {...answer.response, items}};
      });
    });
    act(() => {
      useNav.getState().push('music');
    });
    const view = within(musicView());
    expect(await view.findByRole('button', {name: /^Afspil 2 · Skinny Love/})).toBeTruthy();
    expect(view.queryByRole('button', {name: /Re: Stacks/})).toBeNull();
    expect(musicView().textContent).not.toMatch(/Nummer i køen/);
  });

  // Owner, 8 Dec: »Før viste den kun 4-5 sange«. The engine names the queue's songs in the background; a read made
  // before that has names for its first rows only. The rest are read again within seconds (skeleton rows meanwhile),
  // so the whole queue shows, never only its first named rows.
  it('songs still without a name show as skeleton rows and are read again within seconds', async () => {
    resetQueueNames();
    let reads = 0;
    mount(own => {
      const real = own.handlerOf('podvoice.music_queue');
      own.handle('podvoice.music_queue', (data, entityId, returned) => {
        reads += 1;
        const answer = real?.(data, entityId, returned) as {response: {items: {title: string}[]}};
        const items = reads > 1 ? answer.response.items
          : answer.response.items.map((item, index) => (index > 1 ? {...item, title: '', artist: ''} : item));
        return {response: {...answer.response, items}};
      });
    });
    act(() => {
      useNav.getState().push('music');
    });
    const view = within(musicView());
    expect(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
    expect(view.queryByRole('button', {name: /^Afspil \d · Hey, Ma/})).toBeNull();
    expect(musicView().querySelectorAll('#queue [data-placeholder="true"]').length).toBeGreaterThan(0);
    expect(await view.findByRole('button', {name: /^Afspil \d · Hey, Ma/}, {timeout: 3000})).toBeTruthy();
    expect(musicView().querySelector('#queue [data-placeholder="true"]')).toBeNull();
    expect(reads).toBe(2);
  });

  // Owner, 8 Dec: »Køen skal komme prompte. Og vise lazy load hvis den staller.« Green 17:05: quick taps made the
  // engine load songs back to back, and Speakers answered »native room queue unavailable« for a few seconds.
  it('a first read that stalls keeps the skeleton and is read again briskly, not after a minute', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval',
      'clearInterval', 'Date']});
    try {
      let reads = 0;
      mount(own => {
        const real = own.handlerOf('podvoice.music_queue');
        own.handle('podvoice.music_queue', (data, entityId, returned) => {
          reads += 1;
          return reads <= 4 ? {response: {ok: true, status: 'unavailable', items: [], selectable: false}}
            : real?.(data, entityId, returned);
        });
      });
      act(() => {
        useNav.getState().push('music');
      });
      for (let step = 0; step < 6; step += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        if (reads > 4) break;
        expect(musicView().querySelectorAll('#queue [data-placeholder="true"]').length).toBeGreaterThan(0);
        expect(musicView().textContent).not.toMatch(/svarer ikke|kunne ikke/);
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(within(musicView()).getByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
      // Four reads that did not get through and the fifth that did, all within about 8 s.
      expect(reads).toBe(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('while Spotify rate limits and no queue comes, the line is calm, and it is read again only a minute later',
    async () => {
      vi.useFakeTimers({shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval',
        'clearInterval', 'Date']});
      try {
        let reads = 0;
        mount(own => {
          own.handle('podvoice.music_queue', () => {
            reads += 1;
            return {response: {ok: true, status: 'unobserved', items: [], selectable: false, wait: 'rate_limited'}};
          });
        });
        act(() => {
          useNav.getState().push('music');
        });
        await waitFor(() => {
          expect(document.querySelector('#queue-meta')?.textContent).toBe(QUEUE_LATER_TEXT);
        });
        expect(document.querySelector('#queue')?.getAttribute('data-status')).not.toBe('error');
        const before = reads;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(reads).toBe(before);
      } finally {
        vi.useRealTimers();
      }
    });

  // Green 30 Nov 09:18: with Spotify paused the player showed placeholders, »Henter køen…« and then »Køen kunne ikke
  // hentes«. Paused, the room's queue is read (read-only) like a playing one, and the page keeps it per room+track.
  it('paused: the player’s first frame shows the queue read on Hjem, and a pause or resume never drops it',
    async () => {
      mount(own => {
        own.patch('media_player.kokkenalrum', 'paused', {});
        const real = own.handlerOf('podvoice.music_queue');
        own.handle('podvoice.music_queue', (data, entityId, returned) => {
          const answer = real?.(data, entityId, returned) as {response: Record<string, unknown>};
          return {response: {...answer.response, selectable: false}};
        });
      });
      await waitFor(() => {
        expect(called('music_queue')).toHaveLength(1);
      });
      const user = userEvent.setup();
      const started = performance.now();
      const view = await openMusic(user);
      // The first frame of the player: the rows, no placeholder, no loading line, no error.
      expect(view.getByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
      const opened = performance.now() - started;
      expect(musicView().querySelector('#queue [data-placeholder="true"]')).toBeNull();
      expect(musicView().querySelector('#queue')?.getAttribute('data-status')).toBe('ready');
      expect(musicView().textContent).not.toMatch(/Henter køen|kunne ikke hentes|svarer ikke/);
      // A resume and a pause are not a new track: the rows stay, the queue is read again in the background.
      for (const next of ['playing', 'paused']) {
        act(() => {
          fake.patch('media_player.kokkenalrum', next, {});
        });
        expect(view.getByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
        expect(musicView().querySelector('#queue [data-placeholder="true"]')).toBeNull();
      }
      // A pause or a resume is not a new track or queue: nothing is read for it.
      await new Promise(resolve => setTimeout(resolve, 200));
      expect(called('music_queue')).toHaveLength(2);
      expect(view.getByRole('button', {name: /^Afspil 3 · Skinny Love/})).toBeTruthy();
      // Measured open → rows (the tap and the render): well inside the Green check's 1 s.
      console.info(`queue open→rows ${opened.toFixed(0)} ms`);
      expect(opened).toBeLessThan(1000);
    });

  it('while a session exists the queue never says »kunne ikke hentes«, also when every read fails', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval',
      'clearInterval', 'Date']});
    try {
      mount(own => {
        own.patch('media_player.kokkenalrum', 'paused', {});
        own.handle('podvoice.music_queue', () => ({response: {ok: true, status: 'unavailable', items: [],
          selectable: false}}));
      });
      act(() => {
        useNav.getState().push('music');
      });
      for (let step = 0; step < 15; step += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2000);
        });
        expect(musicView().textContent).not.toMatch(/kunne ikke hentes/i);
      }
      // Nothing known after the grace: one short, honest line that keeps reading by itself.
      expect(document.querySelector('#queue-meta')?.textContent).toBe(QUEUE_FAILED_TEXT);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a tap on a row while paused is one queue choice: the bridge resumes and jumps, nothing else is started',
    async () => {
      const user = userEvent.setup();
      mount(own => {
        own.patch('media_player.kokkenalrum', 'paused', {});
      });
      const view = await openMusic(user);
      fake.mode = 'silent';
      await user.click(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/}));
      expect(view.getByRole('button', {name: /^Afspil 3 · Skinny Love/}).getAttribute('data-mark')).toBe('starting');
      expect(called('music_queue_play')).toHaveLength(1);
      expect(called('play_media')).toHaveLength(0);
      expect(called('media_play')).toHaveLength(0);
      fake.mode = 'confirm';
      act(() => {
        fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Skinny Love',
          media_content_id: `spotify:track:${'2'.padStart(22, '0')}`});
      });
      await waitFor(() => {
        expect(view.getByRole('button', {name: /Spiller nu: Skinny Love/})).toBeTruthy();
      });
    });

  // Green 15 Dec: the paused room resumes its original track once before the bridge can jump.
  it('a paused queue jump keeps the tapped song through the bridge resume and confirms it only on the jump',
    async () => {
      const user = userEvent.setup();
      const room = 'media_player.kokkenalrum';
      mount(own => {
        own.patch(room, 'paused', {podconnect_source: 'spotify', podconnect_account: 'own', podconnect_revision: 7});
        own.handle('podvoice.music_queue_play', () => ({response: {ok: true, outcome: 'accepted'}}));
      });
      const view = await openMusic(user);
      const row = await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/});
      await user.click(row);
      const cover = screen.getByRole('button', {name: /^Vis kø · Skinny Love/});
      act(() => {
        fake.patch(room, 'playing', {podconnect_revision: 8, media_position: 12.597});
      });
      expect(cover.getAttribute('aria-label')).toMatch(/^Vis kø · Skinny Love/);
      expect(row.getAttribute('data-mark')).toBe('starting');
      expect(view.getByRole('button', {name: /Spiller nu: Holocene/})).toBeTruthy();
      act(() => {
        fake.patch(room, 'playing', {podconnect_revision: 8, media_position: 0.296, media_title: 'Skinny Love',
          media_content_id: `spotify:track:${'2'.padStart(22, '0')}`});
      });
      expect(cover.getAttribute('aria-label')).toMatch(/^Vis kø · Skinny Love/);
      expect(row.getAttribute('data-mark')).toBe('playing');
      expect(screen.queryByRole('article', {name: /Starter afspilning/})).toBeNull();
      expect(called('music_queue_play')).toHaveLength(1);
      expect(called('media_play')).toHaveLength(0);
    });

  it.each(['pause', 'other', 'radio', 'track', 'newer'] as const)(
    'a paused queue jump yields to an interruption after the bridge resume: %s', async change => {
      const user = userEvent.setup();
      const room = 'media_player.kokkenalrum';
      mount(own => {
        own.patch(room, 'paused', {podconnect_source: 'spotify', podconnect_account: 'own', podconnect_revision: 7});
        own.handle('podvoice.music_queue_play', () => ({response: {ok: true, outcome: 'accepted'}}));
      });
      const view = await openMusic(user);
      await user.click(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/}));
      act(() => {
        fake.patch(room, 'playing', {podconnect_revision: 8});
      });
      expect(useSpeakers.getState().pending?.title).toBe('Skinny Love');
      act(() => {
        fake.patch(room, change === 'pause' ? 'paused' : 'playing',
          change === 'other' ? {podconnect_account: 'other'} : change === 'radio' ? {podconnect_source: 'radio'}
            : change === 'track' ? {media_content_id: 'spotify:track:9'} : {podconnect_revision: 9});
      });
      expect(useSpeakers.getState().pending).toBeNull();
      expect(called('music_queue_play')).toHaveLength(1);
    });

  // Green check 30 Nov: »Afspil 2 · Nummer i køen«: Afspil → Starter → Afspil. The speaker played the chosen song
  // under another track id (a relinked copy: go-librespot reports the copy's id), so no row matched it and the
  // tapped row went back to »Afspil«. The chosen row moves up and never shows »Afspil« again.
  it('a chosen row whose song plays under another track id moves up and never reverts to »Afspil«', async () => {
    const user = userEvent.setup();
    mount(own => {
      const real = own.handlerOf('podvoice.music_queue');
      own.handle('podvoice.music_queue', (data, entityId, returned) => {
        const answer = real?.(data, entityId, returned) as {response: {items: {title: string}[]}};
        return answer;
      });
      own.handle('podvoice.music_queue_play', () => ({response: {ok: true, outcome: 'accepted'}}));
    });
    const view = await openMusic(user);
    const row = (await view.findAllByRole('button', {name: /^Afspil 2 · Re: Stacks/}))[0];
    if (!row) throw new Error('no row 2');
    const labels: string[] = [];
    const watch = new MutationObserver(() => {
      labels.push(row.getAttribute('aria-label') ?? '');
    });
    watch.observe(row, {attributes: true, attributeFilter: ['aria-label']});
    fake.mode = 'silent';
    await user.click(row);
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Re: Stacks',
        media_content_id: `spotify:track:${'7'.padStart(22, '0')}`});
    });
    await waitFor(() => {
      expect(row.getAttribute('aria-label')).toMatch(/^Spiller nu: Re: Stacks/);
    });
    watch.disconnect();
    expect(labels.filter(label => label.startsWith('Afspil'))).toEqual([]);
  });

  it('a row is never locked by a read without PodConnect’s offer: the tap goes to the bridge, which reads again',
    async () => {
      const user = userEvent.setup();
      mount(own => {
        const real = own.handlerOf('podvoice.music_queue');
        own.handle('podvoice.music_queue', (data, entityId, returned) => {
          const answer = real?.(data, entityId, returned) as {response: Record<string, unknown>};
          return {response: {...answer.response, selectable: false}};
        });
      });
      const view = await openMusic(user);
      const row = await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/});
      expect(row.hasAttribute('disabled')).toBe(false);
      await user.click(row);
      expect(called('music_queue_play')).toHaveLength(1);
    });

  it('a tap shows the song in the player at once with loading and the row starting, until the speaker plays it',
    async () => {
      const user = userEvent.setup();
      mount();
      const view = await openMusic(user);
      const row = await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/});
      fake.mode = 'silent';
      await user.click(row);
      // At once: the row starts, the player shows the chosen song with its loading mark.
      expect(row.getAttribute('data-mark')).toBe('starting');
      const player = screen.getByRole('article', {name: 'Køkkenalrum: Skinny Love · Starter afspilning'});
      expect(player.getAttribute('aria-busy')).toBe('true');
      // In place: the title's row carries the loading mark; no »Starter afspilning« line is added (owner, 30 Nov).
      expect(player.querySelector('[data-pending="true"]')).toBeTruthy();
      expect(within(player).queryByText('Starter afspilning…')).toBeNull();
      fake.mode = 'confirm';
      act(() => {
        fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Skinny Love',
          media_content_id: `spotify:track:${'2'.padStart(22, '0')}`});
      });
      await waitFor(() => {
        expect(screen.queryByRole('article', {name: /Starter afspilning/})).toBeNull();
      });
      expect(view.getByRole('button', {name: /Spiller nu: Skinny Love/})).toBeTruthy();
    });

  // Green, 29 Nov: a queue tap's call was still on its way when the room was paused from elsewhere; the player stood on
  // »Nummer i køen · Starter afspilning…« with a grey play key and no room in its name.
  it('a pending row never sticks: any engine change (a pause from elsewhere) shows the room\'s real state at once',
    async () => {
      const user = userEvent.setup();
      mount();
      const view = await openMusic(user);
      const row = await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/});
      fake.mode = 'silent';
      await user.click(row);
      // While it starts, the player still names its room.
      expect(screen.getByRole('article', {name: /^Køkkenalrum: Skinny Love · Starter afspilning$/})).toBeTruthy();
      act(() => {
        fake.patch('media_player.kokkenalrum', 'paused', {});
      });
      await waitFor(() => {
        expect(screen.queryByRole('article', {name: /Starter afspilning/})).toBeNull();
      });
      expect(view.getByRole('button', {name: /^Afspil 3 · Skinny Love/}).getAttribute('data-mark')).toBe('none');
      expect(view.getByRole('button', {name: /På pause: Holocene/})).toBeTruthy();
    });

  // Within CONTRADICT_MS: right after a press, another song or a short silence may be an earlier press that is reported
  // late (owner, 23 Dec: number 2 gave way when number 8 began), so it is the truth only once it has held.
  it('a pending row never sticks: a new track or a stop ends it too', async () => {
    const user = userEvent.setup();
    mount();
    const view = await openMusic(user);
    fake.mode = 'silent';
    await user.click(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/}));
    expect(screen.getByRole('article', {name: /Starter afspilning/})).toBeTruthy();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Another song',
        media_content_id: `spotify:track:${'9'.padStart(22, '0')}`});
    });
    await waitFor(() => {
      expect(screen.queryByRole('article', {name: /Starter afspilning/})).toBeNull();
    }, {timeout: CONTRADICT_MS + 1000});
    await user.click(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/}));
    expect(screen.getByRole('article', {name: /Starter afspilning/})).toBeTruthy();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: null, media_content_id: null});
    });
    await waitFor(() => {
      expect(screen.queryByRole('article', {name: /Starter afspilning/})).toBeNull();
    }, {timeout: CONTRADICT_MS + 1000});
  }, 15_000);

  it('a jump that fails says so on the row and the music goes on as it was; nothing else is ever started',
    async () => {
      const user = userEvent.setup();
      mount();
      fake.handle('podvoice.music_queue_play', () =>
        ({response: {ok: false, outcome: 'rejected', reason: 'unavailable'}}));
      const view = await openMusic(user);
      await user.click(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/}));
      const row = await view.findByRole('button', {name: /^Blev afvist · PodConnect kan ikke nås lige nu: 3 · Skinny Love/});
      expect(row.textContent).toContain('Blev afvist');
      expect(row.getAttribute('data-failed')).toBe('true');
      // The current song stays, in the player and as row 1; no start notice for the speaker.
      expect(view.getByRole('button', {name: /Spiller nu: Holocene/})).toBeTruthy();
      expect(screen.queryByRole('article', {name: /Starter afspilning/})).toBeNull();
      expect(useSpeakers.getState().failed).toBeNull();
      // The queue tap never falls back to another start.
      expect(called('play_media')).toHaveLength(0);
      expect(called('music_queue_play')).toHaveLength(1);
    });

  // PodConnect's own codes, as podvoice's music bridge passes them on (custom_components/podvoice/music_bridge.py).
  it('a queue row and a move say PodConnect’s own reason in Danish on the row that was tapped', async () => {
    const user = userEvent.setup();
    mount();
    const refused = (reason: string) => () => ({response: {ok: false, outcome: 'rejected', reason}});
    fake.handle('podvoice.music_queue_play', refused('spotify_paused'));
    const view = await openMusic(user);
    await user.click(await view.findByRole('button', {name: /^Afspil 3 · Skinny Love/}));
    expect(await view.findByRole('button',
      {name: /^Blev afvist · Spotify holder en pause · prøv igen om lidt: 3 · Skinny Love/})).toBeTruthy();
    fake.handle('podvoice.music_move', refused('room_action_not_allowed'));
    const {speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    await waitFor(() => {
      expect(speakers.getByRole('button', {name: /^Stue/}).textContent)
        .toContain('Blev afvist · Familiens højttalerregler tillader det ikke');
    });
  });

  it('the play key follows the engine: buffering (the HomePod catching up) shows Pause, as the Spotify app does',
    () => {
      mount();
      act(() => {
        fake.patch('media_player.kokkenalrum', 'buffering', {});
      });
      const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
      expect(aside.getByRole('button', {name: 'Pause'})).toBeTruthy();
      expect(aside.queryByRole('button', {name: 'Afspil'})).toBeNull();
    });

  it('pause holds against history: a playing or buffering read from before the tap never shows Pause again (A1)',
    async () => {
      const user = userEvent.setup();
      mount();
      const before = new Date(Date.now() - 2000).toISOString();
      act(() => {
        fake.patch('media_player.kokkenalrum', 'playing', {media_position: 40, media_position_updated_at: before});
      });
      // Only this replay changes the entity: HA's own effect of the call is left out.
      fake.mode = 'silent';
      const aside = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
      const shown: string[] = [];
      const record = () => {
        const key = aside.queryByRole('button', {name: /^(Pause|Afspil)$/});
        const label = key?.getAttribute('aria-label') ?? key?.textContent ?? '';
        if (label && shown.at(-1) !== label) shown.push(label);
      };
      // Each report is read as soon as it is drawn (a MutationObserver alone reads the DOM only after the last).
      const step = (report: () => void) => {
        act(report);
        record();
      };
      record();
      const observer = new MutationObserver(record);
      observer.observe(document.body, {subtree: true, childList: true, attributes: true, characterData: true});
      await user.click(aside.getByRole('button', {name: 'Pause'}));
      record();
      // HA's optimistic write (the engine's read is still the one from before the tap) …
      step(() => {
        fake.patch('media_player.kokkenalrum', 'paused', {});
      });
      // … then the engine's stale reads from before the tap: playing, and buffering (the engine playing) …
      step(() => {
        fake.patch('media_player.kokkenalrum', 'playing', {media_position: 41, media_position_updated_at: before});
      });
      step(() => {
        fake.patch('media_player.kokkenalrum', 'buffering', {media_position_updated_at: before});
      });
      // … and the first read after the tap: paused.
      step(() => {
        fake.patch('media_player.kokkenalrum', 'paused', {media_position: 42,
          media_position_updated_at: new Date().toISOString()});
      });
      record();
      observer.disconnect();
      // Pause before the tap, Afspil from the tap on: never Pause again.
      expect(shown).toEqual(['Pause', 'Afspil']);
      expect(commands.store.getState().wishes['media_player.kokkenalrum:play']).toBeUndefined();
      expect(called('media_pause')).toHaveLength(1);
    });

  it('right after an HA restart the player is connecting, never »Ingen højttaler«, and finds its room by itself',
    async () => {
      let answers = 0;
      mount(own => {
        own.handle('podvoice.speaker_rooms', () => {
          answers += 1;
          return {response: answers === 1 ? {ok: false, speakers: [], errors: ['podconnect_unavailable']}
            : {ok: true, speakers: [{entity_id: 'media_player.kokkenalrum_homepod', area_id: 'kontor',
              area_name: 'Kontor'}], errors: []}};
        });
        // The speaker has no HA area: only PodConnect's room rules place it (as Køkkenalrum's on Green). The room
        // itself has a lamp, so HA's areas make it a room without a speaker until PodConnect answers.
        own.addEntities([
          entity('media_player.kokkenalrum_homepod', 'playing', {friendly_name: 'Køkkenalrum HomePod',
            supported_features: 1 | 4 | 16384, media_title: 'Holocene', podconnect_source: 'spotify'}, Date.now()),
          entity('light.kontor', 'off', {friendly_name: 'Kontor'}, Date.now()),
        ], {
          'media_player.kokkenalrum_homepod': {entity_id: 'media_player.kokkenalrum_homepod', platform: 'podconnect'},
          'light.kontor': {entity_id: 'light.kontor', area_id: 'kontor', platform: 'hue'},
        });
        useNav.getState().setRouteRoom('kontor');
      });
      expect(await screen.findByRole('article', {name: 'Forbinder til højttalerne'})).toBeTruthy();
      expect(screen.queryByRole('article', {name: 'Ingen højttaler i rummet'})).toBeNull();
      expect(await screen.findByRole('article', {name: /^Køkkenalrum HomePod: /}, {timeout: 7000})).toBeTruthy();
      expect(answers).toBeGreaterThan(1);
    }, 12_000);
});

// Owner, 27 Nov (Green: every start on Karla's HomePod failed, silently): a speaker that cannot play says so, a failed
// start is never silent, and a tap shows the item in the player at once (the old wall page's pending player).
describe('starts that wait, confirm or fail', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    // A search left standing hides the shelves (Find musik's search mode).
    resetFindChoices();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
    fakeSpeakerRooms.speakers = [];
    fakeSpeakers.notReady.clear();
    fakeSpeakers.failStart.clear();
  });

  const player = () => within(screen.getByRole('complementary', {name: 'Rummets musik'}));
  const quiet = async () => {
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
      fake.patch('media_player.stue', 'idle', {});
    });
    await showRoomPlayer();
  };
  const openFind = async () => {
    act(() => {
      useNav.getState().push('find');
    });
    const find = within(mounted('#find-view'));
    await userEvent.click(find.getByRole('radio', {name: 'Topsange'}));
    await find.findByRole('group', {name: 'Topsange'});
    return find;
  };

  it('a speaker PodConnect says is not available is »Ikke klar« and cannot be chosen', async () => {
    const user = userEvent.setup();
    fakeSpeakers.notReady.add('media_player.stue');
    mount();
    const {speakers} = await openSheet(user);
    await waitFor(() => {
      expect(speakers.getByRole<HTMLButtonElement>('button', {name: 'Stue'}).disabled).toBe(true);
    });
    const row = speakers.getByRole('button', {name: 'Stue'});
    expect(row.textContent).toContain('Ikke klar');
    expect(row.getAttribute('data-ready')).toBe('false');
    expect(speakers.getByRole<HTMLButtonElement>('button', {name: 'Køkkenalrum · Spiller nu'}).disabled).toBe(false);
  });

  // Green, 30 Nov (the owner): chose Karla's speaker, played music, the player fell back to Køkkenalrum, popped back,
  // and the song vanished at pause. The player keeps the chosen speaker and shows it playing and paused.
  it('the chosen speaker stays the player’s: its music shows while it plays and after a pause', async () => {
    const user = userEvent.setup();
    mount();
    await quiet();
    const {sheet, speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    await waitFor(() => {
      expect(player().getByRole('button', {name: 'Højttaler: Stue · Vælg højttaler'})).toBeTruthy();
    });
    act(() => {
      fake.patch('media_player.stue', 'playing', {media_title: 'Holocene', media_artist: 'Bon Iver',
        media_content_id: 'spotify:track:4fbvXwMTXPWaFyaMWUm9CR', podconnect_source: 'spotify',
        podconnect_account: 'own'});
    });
    await waitFor(() => {
      expect(player().getByText('Holocene')).toBeTruthy();
      expect(player().getByRole('button', {name: 'Højttaler: Stue · Vælg højttaler'})).toBeTruthy();
    });
    act(() => {
      fake.patch('media_player.stue', 'paused', {});
    });
    await waitFor(() => {
      expect(player().getByText('Holocene')).toBeTruthy();
      expect(player().getByRole('button', {name: 'Højttaler: Stue · Vælg højttaler'})).toBeTruthy();
      expect(player().getByRole('button', {name: 'Afspil'})).toBeTruthy();
    });
    expect(useSpeakers.getState().nextDestination).toBe('media_player.stue');
  });

  it('a start timeout reports uncertainty without marking the speaker failed or replaying the start', async () => {
    const user = userEvent.setup();
    mount();
    await quiet();
    const find = await openFind();
    const [card] = within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button');
    if (!card) throw new Error('no card');
    fake.mode = 'silent';
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      act(() => {
        card.click();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(START_WAIT_MS + 1);
      });
      expect(commands.store.getState().wishes[START_KEY]?.phase).toBe('unknown');
      const text = 'Ikke bekræftet · tjek, før du prøver igen';
      expect(player().getByText(text).closest('[role="status"]')?.className).toContain('bg-pv-notice-action');
      expect(find.getAllByText(text)).toHaveLength(1);
      expect(useSpeakers.getState().pending).toBeNull();
      const {speakers} = await openSheet(user);
      const row = speakers.getByRole('button', {name: /^Køkkenalrum/});
      expect(row.textContent).not.toMatch(/afvist|Prøv igen/);
      expect(row.hasAttribute('data-failed')).toBe(false);
      expect(called('play_media')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed start: the player and the tapped shelf say so, the chosen speaker stays, and the row offers Prøv igen',
    async () => {
    const user = userEvent.setup();
    mount();
    await quiet();
    // The owner chose Stue in »Afspil på«; PodConnect refuses to start there (Green: »r7: start failed«).
    const {sheet, speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    expect(useSpeakers.getState().nextDestination).toBe('media_player.stue');
    fakeSpeakers.failStart.add('media_player.stue');
    const find = await openFind();
    const [card] = within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button');
    if (card) await user.click(card);
    expect(called('play_media').map(call => call.entityId)).toEqual(['media_player.stue']);
    await waitFor(() => {
      expect(player().getByText('Blev afvist på Stue · Højttaleren startede ikke')).toBeTruthy();
    });
    // The shelf that was tapped says it too; nothing else on the page does.
    expect(find.getAllByText('Blev afvist på Stue · Højttaleren startede ikke')).toHaveLength(1);
    // The chosen speaker stays the player's (owner rule 6: the last tap wins); nothing spins and nothing is locked.
    expect(useSpeakers.getState().nextDestination).toBe('media_player.stue');
    expect(useSpeakers.getState().pending).toBeNull();
    expect(find.getByText('Næste afspilning: Stue')).toBeTruthy();
    expect(document.querySelector('[data-busy="true"], [aria-busy="true"]')).toBeNull();
    // Stue's row says what happened and can be tried again.
    const again = await openSheet(user);
    const stue = again.speakers.getByRole<HTMLButtonElement>('button', {name: /^Stue/});
    expect(stue.textContent).toContain('Blev afvist · Prøv igen');
    expect(stue.disabled).toBe(false);
  });

  it('pending → confirmed: the tapped item shows at once with its loading mark, then the speaker’s own state',
    async () => {
    const user = userEvent.setup();
    mount();
    const find = await openFind();
    fake.mode = 'silent';
    // A track card with its cover (a search result: Spotify's own art).
    await user.type(find.getByRole('searchbox', {name: 'Søg efter musik'}), 'Flume{Enter}');
    const results = within(await find.findByRole('group', {name: 'Søgeresultater'}));
    const [card] = await results.findAllByRole('button', {name: /^Afspil Flume/});
    if (card) await user.click(card);
    // At once: the chosen item, not the previous track (Holocene), with the loading mark; the room key stays open.
    const pending = player().getByRole('article', {name: /: Flume · Starter afspilning$/});
    expect(pending.getAttribute('aria-busy')).toBe('true');
    expect(pending.getAttribute('data-player-state')).toBe('starting');
    expect(pending.textContent).toContain('Flume');
    expect(pending.textContent).not.toContain('Holocene');
    const art = pending.querySelector('img')?.getAttribute('src');
    expect(art).toMatch(/^https:\/\/i\.scdn\.co\//);
    expect(player().getByRole<HTMLButtonElement>('button', {name: /Vælg højttaler$/}).disabled).toBe(false);
    // The speaker plays it: the player is the speaker's own again, with the same cover.
    fake.mode = 'confirm';
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Flume', media_artist: 'Bon Iver',
        media_content_id: called('play_media')[0]?.data.media_content_id, entity_picture: '/api/media_player_proxy/x'});
    });
    const live = await player().findByRole('article', {name: 'Køkkenalrum: Spiller'});
    expect(live.getAttribute('aria-busy')).toBeNull();
    expect(live.querySelector('img')?.getAttribute('src')).toBe(art);
    expect(useSpeakers.getState().pending).toBeNull();
  });

  it('pending → failed: the previous state comes back with the notice; a newer tap replaces the pending item',
    async () => {
    const user = userEvent.setup();
    mount();
    const find = await openFind();
    fake.mode = 'silent';
    const shelf = within(find.getByRole('group', {name: 'Topsange'}));
    const [first, second] = shelf.getAllByRole('button');
    if (first) await user.click(first);
    if (second) await user.click(second);
    // Last tap wins: the player shows the second item.
    const title = second?.getAttribute('aria-label')?.replace(/^Afspil /, '').split(' · ')[0] ?? '';
    expect(player().getByRole('article', {name: `Køkkenalrum: ${title} · Starter afspilning`})).toBeTruthy();
    // HA refuses it: the player shows the speaker's own state again (Holocene still plays) and says so.
    fakeSpeakers.failStart.add('media_player.kokkenalrum');
    fake.mode = 'confirm';
    const [third] = shelf.getAllByRole('button');
    if (third) await user.click(third);
    await waitFor(() => {
      expect(player().getByText('Blev afvist på Køkkenalrum · Højttaleren startede ikke')).toBeTruthy();
    });
    expect(player().getByRole('article', {name: 'Køkkenalrum: Spiller'}).textContent).toContain('Holocene');
    expect(useSpeakers.getState().pending).toBeNull();
  });

  // Green, 3 Dec 13:06 (the owner): right after the wall page restarted, Olivia Dean was tapped with the player on
  // Køkkenalrum. PodConnect reported Karla's HomePod as playing it for 3 s before Køkkenalrum (the engine's route was
  // still Karla's); the player adopted Karla's room as its speaker, and the next tap (13:07:53) started the song in
  // Karla's room. The player's speaker changes only by a tap in »Afspil på«, so every start goes where it shows.
  it('after a restart on Køkkenalrum, a start goes to Køkkenalrum only, whatever another room reports meanwhile',
    async () => {
    const user = userEvent.setup();
    mount();
    await quiet();
    await waitFor(() => {
      expect(player().getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'})).toBeTruthy();
    });
    // Only this test says what the rooms play: the fake's own »playing« 60 ms later could undo the pause below.
    fake.handle('media_player.play_media', () => ({context: {id: 'play-media'}}));
    const find = await openFind();
    const [card] = within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button');
    if (!card) throw new Error('no card');
    await user.click(card);
    const [first] = called('play_media');
    expect(first?.entityId).toBe('media_player.kokkenalrum');
    const uri = first?.data.media_content_id as string;
    // The other room reports the started song for a moment, the wall's room does not play yet.
    act(() => {
      fake.patch('media_player.stue', 'playing', {media_title: 'Man I Need', media_artist: 'Olivia Dean',
        media_content_id: uri, podconnect_source: 'spotify', podconnect_account: 'own'});
    });
    expect(useSpeakers.getState().nextDestination).toBeNull();
    // Then the wall's room plays it and the other room is idle again; the owner pauses it.
    act(() => {
      fake.patch('media_player.stue', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: 'Man I Need', media_artist: 'Olivia Dean',
        media_content_id: uri, podconnect_source: 'spotify', podconnect_account: 'own'});
    });
    act(() => {
      fake.patch('media_player.kokkenalrum', 'paused', {});
    });
    await waitFor(() => {
      expect(useSpeakers.getState().pending).toBeNull();
      expect(player().getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'})).toBeTruthy();
    });
    expect(useSpeakers.getState().nextDestination).toBeNull();
    // The next tap goes where the player shows: Køkkenalrum, never the room that reported for a moment.
    const [again] = within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button');
    if (!again) throw new Error('missing card');
    await user.click(again);
    expect(again.isConnected).toBe(true);
    expect(called('play_media').map(call => call.entityId))
      .toEqual(['media_player.kokkenalrum', 'media_player.kokkenalrum']);
  });

  it('a speaker chosen in »Afspil på« is the one the player shows, and the start goes there', async () => {
    const user = userEvent.setup();
    mount();
    await quiet();
    const {sheet, speakers} = await openSheet(user);
    await user.click(speakers.getByRole('button', {name: 'Stue'}));
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    await waitFor(() => {
      expect(player().getByRole('button', {name: 'Højttaler: Stue · Vælg højttaler'})).toBeTruthy();
    });
    const find = await openFind();
    const [card] = within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button');
    if (card) await user.click(card);
    expect(called('play_media').map(call => call.entityId)).toEqual(['media_player.stue']);
  });

  it('a failed start never moves the player’s speaker: it stays, and the next tap goes there again', async () => {
    const user = userEvent.setup();
    mount();
    await quiet();
    fakeSpeakers.failStart.add('media_player.kokkenalrum');
    const find = await openFind();
    const [card] = within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button');
    if (card) await user.click(card);
    await waitFor(() => {
      expect(player().getByText(/^Blev afvist på Køkkenalrum/)).toBeTruthy();
    });
    expect(useSpeakers.getState().nextDestination).toBeNull();
    expect(player().getByRole('button', {name: 'Højttaler: Køkkenalrum · Vælg højttaler'})).toBeTruthy();
    fakeSpeakers.failStart.clear();
    const [again] = within(find.getByRole('group', {name: 'Topsange'})).getAllByRole('button');
    if (again) await user.click(again);
    expect(called('play_media').map(call => call.entityId))
      .toEqual(['media_player.kokkenalrum', 'media_player.kokkenalrum']);
  });
});

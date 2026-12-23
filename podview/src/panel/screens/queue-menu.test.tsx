// Kø says where each song comes from, and its »…« leads on to it (owner, 23 Dec): the whole journey through the panel.
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {resetFindChoices, useFindChoices} from '../../lib/ha/find-music';
import {FAKE_TRACKS, fakeFindMusic, fakeProfiles} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {DOUBLE_TAP} from '../../ui/double-tap';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';

const KITCHEN = 'media_player.kokkenalrum';
const LIST = `spotify:playlist:${'F'.repeat(22)}`;
const ALBUM = `spotify:album:${'E'.repeat(22)}`;
const PLAYING = {media_title: 'Holocene', media_artist: 'Bon Iver', media_content_id: FAKE_TRACKS[4]?.uri,
  podconnect_source: 'spotify', podconnect_account: 'own', podconnect_context: LIST};
const ORIGINS = ['queued', 'context', 'context', 'autoplay'];
const rowsOf = (origins: readonly (string | undefined)[] = ORIGINS, artist = 'Bon Iver') =>
  FAKE_TRACKS.slice(0, 4).map((track, index) => ({id: track.id, title: track.title, artist, artwork: null,
    uri: track.uri, order: index + 1, ...(origins[index] ? {origin: origins[index]} : {})}));
const queueOf = (more: Record<string, unknown> = {}) => ({response: {ok: true, status: 'ready', items: rowsOf(),
  selectable: true, context: {uri: LIST, kind: 'playlist'}, ...more}});
const listOf = (more: Record<string, unknown> = {}) => ({response: {ok: true, uri: LIST, kind: 'playlist',
  name: 'Fredagsbar', byline: null, artwork: null, can_open: true, ...more}});

let fake: FakeHass;

function mount(setup?: (own: FakeHass) => void) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (own && fake === own) act(() => { transport.setHass(hass); });
  }});
  fake = own;
  own.patch(KITCHEN, 'playing', PLAYING);
  own.handle('podvoice.music_queue', () => queueOf());
  own.handle('podvoice.music_context', () => listOf());
  own.handle('podvoice.music_queue_add', () => ({response: {ok: true, outcome: 'confirmed'}}));
  setup?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(own.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => { useNav.getState().push('music'); });
}
const called = (service: string) => fake.calls.filter(call => call.service === service);
const row = (title: string) => screen.findByRole('button', {name: new RegExp(`^Afspil \\d · ${title}`)});
const from = async (title: string) => (await row(title)).querySelector('[data-from]')?.textContent ?? '';
// The first page of a file is built cold: a loaded machine takes longer than waitFor's own second.
const says = (title: string, words: string) =>
  waitFor(async () => { expect(await from(title)).toBe(words); }, {timeout: 4000});
async function menuOf(title: string) {
  await userEvent.click(await screen.findByRole('button', {name: new RegExp(`^Flere valg · \\d · ${title}`)}));
  return within(await screen.findByRole('dialog', {name: title}));
}
const choices = (menu: Awaited<ReturnType<typeof menuOf>>) =>
  menu.getAllByRole('button').map(key => key.getAttribute('aria-label')).filter(name => name !== 'Luk');
const heading = () => document.querySelector('#header-title')?.textContent;

beforeEach(() => {
  resetNav();
  resetSpeakers();
  resetFindChoices();
  queryClient.clear();
  commands.store.setState({wishes: {}});
  fakeFindMusic.addon = 'up';
});

describe('Kø says where the songs come from', () => {
  it('Sat i kø and the list’s name stand on the rows, nothing on Spotify’s own; a press plays the song', async () => {
    mount();
    await says('Skinny Love', 'Fredagsbar');
    expect(await Promise.all(['Re: Stacks', 'Skinny Love', 'Flume', 'Hey, Ma'].map(from)))
      .toEqual(['Sat i kø', 'Fredagsbar', 'Fredagsbar', '']);
    expect(document.body.innerHTML).not.toContain('Valgt af Spotify');
    expect(document.querySelector('#queue [data-current="true"] [data-from]')).toBeNull();
    // One question for the list, however many rows have it, and none for the shelves or the AI.
    expect(called('music_context').map(call => call.data)).toEqual([{uri: LIST}]);
    expect(called('music_collection')).toHaveLength(0);
    const text = (await row('Skinny Love')).querySelector('[data-from]');
    if (!text) throw new Error('no text');
    await userEvent.click(text);
    expect(called('music_queue_play').map(call => call.data.option_id)).toEqual([FAKE_TRACKS[1]?.id]);
  });

  it('the rows never wait for the name, and stay the same elements when it arrives', async () => {
    let answer: (value: unknown) => void = () => { throw new Error('not asked'); };
    mount(own => { own.handle('podvoice.music_context', () => new Promise(resolve => { answer = resolve; })); });
    const before = await row('Flume');
    expect(await from('Flume')).toBe('');
    expect(await from('Re: Stacks')).toBe('Sat i kø');
    await waitFor(() => { expect(called('music_context')).toHaveLength(1); });
    act(() => { answer(listOf()); });
    await says('Flume', 'Fredagsbar');
    expect(await row('Flume')).toBe(before);
  });

  it.each([
    ['an older PodConnect', {items: rowsOf([]), context: undefined}, 0],
    ['an origin and a list this panel does not know', {items: rowsOf(['x', 'x', 'x', 'x']), context: {uri: 'x'}}, 0],
    ['a song without a list', {items: rowsOf(['context', 'context']), context: undefined}, 0],
  ])('%s: the queue works as before, without text', async (_, more, asked) => {
    mount(own => {
      own.patch(KITCHEN, 'playing', {podconnect_context: null});
      own.handle('podvoice.music_queue', () => queueOf(more));
    });
    for (const title of ['Re: Stacks', 'Skinny Love', 'Flume', 'Hey, Ma']) expect(await from(title)).toBe('');
    expect(called('music_context')).toHaveLength(asked);
    expect(choices(await menuOf('Flume'))).toEqual(['Afspil nu', 'Afspil som næste', 'Gå til kunstneren · Bon Iver']);
  });

  it('a list that cannot be read is quiet: no text, no way to it, no new question by itself', async () => {
    mount(own => { own.handle('podvoice.music_context', () => ({response: {ok: false, error: 'rate_limited'}})); });
    await waitFor(() => { expect(called('music_context')).toHaveLength(1); });
    expect(await from('Flume')).toBe('');
    expect(choices(await menuOf('Flume'))).not.toContain('Gå til playlisten · Fredagsbar');
    expect(called('music_context')).toHaveLength(1);
    expect(screen.queryByText(/vente/)).toBeNull();
  });

  it('when another list plays, the name of the one before it is not shown on songs read under it', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    act(() => { fake.patch(KITCHEN, 'playing', {podconnect_context: ALBUM}); });
    await says('Flume', '');
    expect(await from('Re: Stacks')).toBe('Sat i kø');
  });

  it('reads the queue again when the room says which list it plays after the rows were read', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    const reads = called('music_queue').length;
    fake.handle('podvoice.music_queue', () => queueOf({context: undefined, items: rowsOf(['autoplay', 'queued'])}));
    act(() => { fake.patch(KITCHEN, 'playing', {podconnect_context: null}); });
    expect(await from('Flume')).toBe('');
    await says('Skinny Love', 'Sat i kø');
    expect(called('music_queue')).toHaveLength(reads + 1);
  });

  it('a private name never shows under another profile, not even for a moment or in an open menu', async () => {
    mount(own => {
      fakeProfiles.install(own);
      own.handle('podvoice.music_context', () => fakeProfiles.chosen === 'p-nora'
        ? {response: {ok: true, uri: LIST, kind: 'playlist', name: null, byline: null, artwork: null, can_open: false,
          account: 'p-nora'}} : listOf({name: 'Mors gaveliste'}));
    });
    await says('Flume', 'Mors gaveliste');
    await menuOf('Flume');
    const seen: string[] = [];
    act(() => { fakeProfiles.put(fake, {chosen: 'p-nora'}); });
    seen.push(document.querySelector('#queue')?.textContent ?? '');
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    await waitFor(() => { expect(called('music_context')).toHaveLength(2); });
    seen.push(document.body.textContent);
    expect(seen.join(' ')).not.toContain('Mors gaveliste');
  });

  it('out of sight the queue asks for no names', async () => {
    mount();
    await waitFor(() => { expect(called('music_context')).toHaveLength(1); });
    act(() => { useNav.getState().home(); });
    fake.handle('podvoice.music_queue', () => queueOf({context: {uri: ALBUM, kind: 'album'}}));
    act(() => { fake.patch(KITCHEN, 'playing', {media_title: 'Perth',
      media_content_id: `spotify:track:${'9'.repeat(22)}`,
      podconnect_context: ALBUM}); });
    await act(() => new Promise(resolve => { setTimeout(resolve, 100); }));
    expect(called('music_context')).toHaveLength(1);
  });
});

describe('the row’s »…«', () => {
  it('is on the song that plays too: its list and its artist, never »Afspil nu« or »Afspil som næste«', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    const menu = await menuOf('Holocene');
    expect(choices(menu)).toEqual(['Gå til playlisten · Fredagsbar', 'Gå til kunstneren · Bon Iver']);
    await userEvent.click(menu.getByRole('button', {name: /^Gå til playlisten/}));
    expect(heading()).toBe('Fredagsbar');
    await userEvent.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(heading()).toBe('Kø');
    expect(called('play_media')).toHaveLength(0);
  });

  it('offers for the song that plays only what exists, and has no dots when nothing does', async () => {
    mount(own => { own.patch(KITCHEN, 'playing', {podconnect_context: null}); });
    expect(choices(await menuOf('Holocene'))).toEqual(['Gå til kunstneren · Bon Iver']);
    act(() => { fake.patch(KITCHEN, 'playing', {media_artist: ''}); });
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(screen.queryByRole('button', {name: /^Flere valg · 1 · /})).toBeNull();
    expect(screen.getAllByRole('button', {name: /^Flere valg · /})).toHaveLength(4);
  });

  it('has the approved choices in their order, and no favourite', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    expect(choices(await menuOf('Flume'))).toEqual(['Afspil nu', 'Afspil som næste', 'Gå til playlisten · Fredagsbar',
      'Gå til kunstneren · Bon Iver']);
  });

  it('a song somebody queued, or that Spotify chose, offers no list; the next one is not put next again', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    expect(choices(await menuOf('Re: Stacks'))).toEqual(['Afspil nu', 'Gå til kunstneren · Bon Iver']);
    await userEvent.keyboard('{Escape}');
    expect(choices(await menuOf('Hey, Ma'))).toEqual(['Afspil nu', 'Afspil som næste', 'Gå til kunstneren · Bon Iver']);
  });

  it('an album is called an album, a list that cannot be opened is not offered, and paused nothing can be queued',
    async () => {
      mount(own => {
        own.patch(KITCHEN, 'paused', {podconnect_context: ALBUM});
        own.handle('podvoice.music_queue', () => queueOf({context: {uri: ALBUM, kind: 'album'}}));
        own.handle('podvoice.music_context', () => listOf({uri: ALBUM, kind: 'album', name: 'i,i'}));
      });
      await says('Flume', 'i,i');
      expect(choices(await menuOf('Flume'))).toEqual(['Afspil nu', 'Gå til albummet · i,i',
        'Gå til kunstneren · Bon Iver']);
    });

  it.each([['cannot be read', false], ['nobody knows about yet', null]])(
    'shows the name but offers no way to a list whose songs %s', async (_, canOpen) => {
    mount(own => { own.handle('podvoice.music_context', () => listOf({can_open: canOpen})); });
    await says('Flume', 'Fredagsbar');
    expect(choices(await menuOf('Flume'))).toEqual(['Afspil nu', 'Afspil som næste', 'Gå til kunstneren · Bon Iver']);
  });

  it('a double tap on »…« or on a choice never presses what lies under the finger then', async () => {
    DOUBLE_TAP.ms = 350;
    const rested = () => act(() => new Promise(resolve => { setTimeout(resolve, 360); }));
    try {
      mount();
      await says('Flume', 'Fredagsbar');
      const menu = await menuOf('Flume');
      await userEvent.click(menu.getByRole('button', {name: 'Afspil nu'}));
      expect(called('music_queue_play')).toHaveLength(0);
      expect(menu.getByRole('button', {name: 'Afspil nu'})).toBeTruthy();
      await rested();
      await userEvent.click(menu.getByRole('button', {name: /^Gå til playlisten/}));
      const song = within(await screen.findByRole('group', {name: 'Sange'})).getAllByRole('button')[0];
      if (!song) throw new Error('no song');
      await userEvent.click(song);
      expect(called('play_media')).toHaveLength(0);
      await rested();
      await userEvent.click(song);
      expect(called('play_media')).toHaveLength(1);
    } finally {
      DOUBLE_TAP.ms = 0;
    }
  });

  it('Afspil som næste adds the song once however fast it is tapped, waits visibly and closes when it is there',
    async () => {
      let answer: (value: unknown) => void = () => { throw new Error('not asked'); };
      mount(own => { own.handle('podvoice.music_queue_add', () => new Promise(resolve => { answer = resolve; })); });
      const menu = await menuOf('Flume');
      const next = menu.getByRole('button', {name: 'Afspil som næste'});
      await userEvent.dblClick(next);
      expect(next.querySelector('[data-row-pending]')).toBeTruthy();
      expect(called('music_queue_add').map(call => call.data))
        .toEqual([{entity_id: KITCHEN, uri: FAKE_TRACKS[2]?.uri}]);
      act(() => { answer({response: {ok: true, outcome: 'confirmed'}}); });
      await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); }, {timeout: 3000});
      expect(called('music_queue_add')).toHaveLength(1);
      expect(called('music_queue_play')).toHaveLength(0);
      expect(called('play_media')).toHaveLength(0);
    });

  it('says honestly when the song was not added, and never sends it again by itself', async () => {
    mount(own => { own.handle('podvoice.music_queue_add', () => ({response: {ok: false, outcome: 'unknown'}})); });
    await userEvent.click((await menuOf('Flume')).getByRole('button', {name: 'Afspil som næste'}));
    expect(await screen.findByText(/Tjek køen, før du prøver igen/)).toBeTruthy();
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(called('music_queue_add')).toHaveLength(1);
  });

  it('Gå til playlisten opens its page with no sound; Tilbage is Kø, and Kø goes back where it came from', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    const picks = called('music_picks').length;
    await userEvent.click((await menuOf('Flume')).getByRole('button', {name: /^Gå til playlisten/}));
    expect(heading()).toBe('Fredagsbar');
    expect(await screen.findByRole('group', {name: 'Sange'})).toBeTruthy();
    // A direct visit to Kø still builds no shelves and asks the AI for nothing more.
    expect(document.querySelector('#find-continue, #find-group-mood')).toBeNull();
    expect(called('music_picks')).toHaveLength(picks);
    expect(called('play_media')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(heading()).toBe('Kø');
    await userEvent.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(useNav.getState().stack).toHaveLength(1);
  });

  it('»Lyt nu« works from a page that was opened from Kø', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    await userEvent.click((await menuOf('Flume')).getByRole('button', {name: /^Gå til playlisten/}));
    await userEvent.click(screen.getByRole('radio', {name: 'Lyt nu'}));
    expect(heading()).toBe('Find musik');
    expect(await screen.findByRole('group', {name: 'Fortsæt'})).toBeTruthy();
  });

  it('Gå til kunstneren searches for the first artist, starts nothing, and Tilbage is Kø', async () => {
    mount(own => {
      own.handle('podvoice.music_queue', () => queueOf({items: rowsOf(ORIGINS, 'Bon Iver, Moses Sumney')}));
    });
    await userEvent.click((await menuOf('Flume')).getByRole('button', {name: 'Gå til kunstneren · Bon Iver'}));
    expect(useFindChoices.getState().query).toBe('Bon Iver');
    expect(screen.getByRole<HTMLInputElement>('searchbox', {name: 'Søg efter musik'}).value).toBe('Bon Iver');
    expect(await screen.findByRole('group', {name: 'Søgeresultater'})).toBeTruthy();
    expect(called('music_search').map(call => call.data).filter(data => 'query' in data))
      .toEqual([{query: 'Bon Iver', kind: 'all'}]);
    expect(called('play_media')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(heading()).toBe('Kø');
  });

  it('closes when the song changes under it, and a changed list never swaps the choice under the finger', async () => {
    mount();
    await says('Flume', 'Fredagsbar');
    const menu = await menuOf('Flume');
    act(() => { fake.patch(KITCHEN, 'playing', {podconnect_context: ALBUM}); });
    expect(choices(menu)).toContain('Gå til playlisten · Fredagsbar');
    act(() => { fake.patch(KITCHEN, 'playing', {media_title: 'Skinny Love', media_content_id: FAKE_TRACKS[1]?.uri}); });
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
  });
});

describe('the page of the list that plays', () => {
  async function open(more: Record<string, unknown>) {
    mount(own => { own.patch(KITCHEN, 'playing', more); });
    act(() => { useNav.getState().openFind({kind: 'mix', title: 'Fredagsbar',
      item: {kind: 'playlist', uri: LIST, name: 'Fredagsbar', byline: null, artwork: null}}); });
    return screen.findByRole('button', {name: /^(Start forfra|Afspil alle)$/});
  }

  it('says »Start forfra« quietly while it plays, and starts it once', async () => {
    const key = await open({});
    expect(key.textContent).toBe('Start forfra');
    expect(key.className).not.toContain('bg-pv-ink ');
    await userEvent.click(key);
    expect(called('play_media').map(call => call.data.media_content_id)).toEqual([LIST]);
    act(() => { fake.patch(KITCHEN, 'paused'); });
    expect((await screen.findAllByRole('button', {name: /Start(er…| forfra)/})).length).toBe(1);
  });

  it.each([
    ['another list plays', {podconnect_context: ALBUM}],
    ['the list has ended or PodConnect is older', {podconnect_context: null}],
    ['somebody else’s Spotify plays', {podconnect_account: 'other'}],
  ])('says »Afspil alle« when %s', async (_, more) => {
    expect((await open(more)).textContent).toBe('Afspil alle');
  });
});

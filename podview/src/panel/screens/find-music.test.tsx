import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import * as shelf from '../../ui/Shelf';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {
  dayPartOf, dayPartThemes, dayPartTitle, FIND_WAITING_TEXT, orderByDayPart, resetFindChoices,
} from '../../lib/ha/find-music';
import {
  FAKE_MOODS, FAKE_OWN_PLAYLISTS, FAKE_PLAYLISTS, FAKE_TOP_ARTISTS, FAKE_TRACKS, fakeFindMusic, fakeRecentContexts,
  fakeSpeakerRooms,
} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {lastKnownPlayers} from '../../lib/ha/media';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {AUTO_SEARCH_PAUSE_MS, SEARCH_EMPTY} from './FindMusic';

let fake: FakeHass;
// The AI's own title for the moment (fixtures/music.ts), the small line under the day and time.
const AI_TITLE = 'Hygge i regnvejret';

function mountHome(setup?: (own: FakeHass) => void) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  setup?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(
    <Providers>
      <Shell />
    </Providers>,
  );
}

function mount(setup?: (own: FakeHass) => void) {
  mountHome(setup);
  return openFind();
}

function openFind() {
  act(() => {
    useNav.getState().push('find');
  });
  const view = document.querySelector<HTMLElement>('#find-view');
  if (!view) throw new Error('#find-view is not mounted');
  return within(view);
}

const called = (service: string) => fake.calls.filter(call => call.service === service);
// The mood row shows its first theme by default. Count explicit choices separately.
const startTheme = () => dayPartThemes(dayPartOf(Date.now()))[0];
const searches = () => called('music_search').map(call => call.data).filter(data => data.theme !== startTheme());
const library = (find: ReturnType<typeof openFind>, tab: string) =>
  userEvent.click(within(find.getByRole('radiogroup', {name: 'Jeres musik'})).getByRole('radio', {name: tab}));
// An element's accessible description: the text of what aria-describedby names, in order.
const description = (element: Element) => (element.getAttribute('aria-describedby') ?? '').split(/\s+/)
  .filter(Boolean).map(id => document.getElementById(id)?.textContent ?? '').join(' ').trim();

function expectView(find: ReturnType<typeof openFind>, label: 'Lyt nu' | 'Kø') {
  const views = within(find.getByRole('radiogroup', {name: 'Visning'}));
  expect(views.getAllByRole('radio')).toHaveLength(2);
  expect(views.getAllByRole('radio', {checked: true})).toHaveLength(1);
  expect(views.getByRole('radio', {name: label, checked: true})).toBeTruthy();
}

// The tiles themselves, without the round play keys that lie on some of them.
const tilesOf = (group: HTMLElement) => within(group).getAllByRole('button', {name: /^(?:Afspil|Åbn) /})
  .filter(tile => !tile.hasAttribute('data-play-key'));
function tileLabels(group: HTMLElement) {
  return tilesOf(group).map(tile => tile.getAttribute('aria-label'));
}

function expectThreePlaylists(group: HTMLElement) {
  const labels = tileLabels(group);
  expect(labels).toHaveLength(3);
  for (const label of labels) expect(label).toMatch(/^Åbn .+ · Playliste$/);
}

async function startCollection(user: ReturnType<typeof userEvent.setup>, find: ReturnType<typeof openFind>,
  tile: HTMLElement) {
  const starts = called('play_media').length;
  await user.click(tile);
  const play = await find.findByRole('button', {name: 'Afspil alle'});
  expect(called('play_media')).toHaveLength(starts);
  expect(play.hasAttribute('disabled')).toBe(false);
  await user.click(play);
  expect(called('play_media')).toHaveLength(starts + 1);
}

describe('Find musik on the HA panel', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    resetFindChoices();
    commands.store.setState({wishes: {}});
    lastKnownPlayers.setState({models: {}});
    fakeSpeakerRooms.speakers = [];
    fakeFindMusic.addon = 'up';
    fakeFindMusic.rateLimited = false;
    fakeFindMusic.contexts = true;
    fakeFindMusic.stale = false;
    fakeFindMusic.playlists = true;
    fakeFindMusic.themeDelayMs = 0;
  });

  it('Lyt nu and Kø stay mutually exclusive, including while browsing a mix; opening never starts it', async () => {
    const user = userEvent.setup();
    const find = mount();
    expectView(find, 'Lyt nu');
    await user.click(find.getByRole('radio', {name: 'Kø'}));
    expectView(find, 'Kø');
    expect(find.getByRole('group', {name: 'Kø'})).toBeTruthy();
    await user.click(find.getByRole('radio', {name: 'Lyt nu'}));
    await user.click(await find.findByRole('button', {name: 'Åbn Rainy Jazz'}));
    expectView(find, 'Lyt nu');
    expect(called('play_media')).toHaveLength(0);
    await user.click(find.getByRole('button', {name: 'Afspil alle'}));
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: FAKE_PLAYLISTS[0]?.uri, media_content_type: 'playlist'}],
    ]);
  });

  it('checking the queue from search preserves the query and result and never repeats the request', async () => {
    const user = userEvent.setup();
    const find = mount();
    const field = find.getByRole('searchbox', {name: 'Søg efter musik'});
    await user.type(field, 'flume{Enter}');
    await find.findByRole('button', {name: 'Afspil Flume · Bon Iver'});
    expectView(find, 'Lyt nu');
    await user.click(find.getByRole('radio', {name: 'Kø'}));
    expectView(find, 'Kø');
    expect(find.queryByRole('group', {name: 'Søgeresultater'})).toBeNull();
    await user.click(find.getByRole('radio', {name: 'Lyt nu'}));
    expectView(find, 'Lyt nu');
    expect((field as HTMLInputElement).value).toBe('flume');
    expect(await find.findByRole('button', {name: 'Afspil Flume · Bon Iver'})).toBeTruthy();
    expect(find.queryByRole('button', {name: /Gem som favorit|Fjern fra favoritter/})).toBeNull();
    expect(searches()).toEqual([{query: 'flume', kind: 'all'}]);
    expect(called('play_media')).toHaveLength(0);
  });

  it('Fortsæt shows the six latest; Vis alle has every context and song with its queue key, without playback', async () => {
    const user = userEvent.setup();
    const find = mount();
    const songs = [...FAKE_TRACKS].reverse().map(track => `Afspil ${track.title} · ${track.artist}`);
    const contexts = ['Åbn Kind of Blue · Album · i går', 'Åbn Søndagsmorgen · Playliste · i dag',
      'Afspil Radiofortællinger · Podcast'];
    const latest = () => tileLabels(find.getByRole('group', {name: 'Fortsæt'}));
    await waitFor(() => { expect(latest()).toHaveLength(6); });
    // It is the first section on the page.
    expect(document.querySelector('#find-view h2:not(.sr-only)')?.textContent).toBe('Fortsæt');
    expect(latest().slice(0, 3)).toEqual(contexts);
    for (const label of latest().slice(3)) expect(songs).toContain(label);
    const six = latest();
    await user.click(find.getByRole('button', {name: 'Vis alle'}));
    expectView(find, 'Lyt nu');
    expect(latest()).toEqual([...contexts, ...songs]);
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(latest()).toEqual(six);
    expect(called('play_media')).toHaveLength(0);
    expect(called('music_shelf')).toHaveLength(2);
    // A context opens its page from the full list, too.
    await user.click(find.getByRole('button', {name: 'Vis alle'}));
    await user.click(find.getByRole('button', {name: 'Åbn Kind of Blue · Album · i går'}));
    expect(await find.findByRole('button', {name: 'Afspil alle'})).toBeTruthy();
    expect(called('play_media')).toHaveLength(0);
  });

  it('Fortsæt keeps its six places while the history is read, then fills them; a failure says so and can be retried',
    async () => {
      const user = userEvent.setup();
      let answer: ((value: unknown) => void) | undefined;
      const find = mount(own => {
        own.handle('podvoice.music_recent', () => new Promise(resolve => { answer = resolve; }));
      });
      const group = find.getByRole('group', {name: 'Fortsæt'});
      expect(group.querySelectorAll('[data-placeholder="true"]')).toHaveLength(6);
      expect(within(group).queryAllByRole('button')).toHaveLength(0);
      await waitFor(() => { expect(answer).toBeTruthy(); });
      fake.handle('podvoice.music_shelf', () => ({response: {ok: false, error: 'podconnect_unavailable'}}));
      act(() => { answer?.({response: {ok: false, error: 'podconnect_unavailable'}}); });
      await waitFor(() => {
        const rows = find.queryAllByText('Historikken kunne ikke hentes.').length
          + find.queryAllByRole('button', {name: /^Afspil .+ · / }).length;
        expect(rows).toBeGreaterThan(0);
      });
      const retry = within(find.getByRole('region', {name: 'Fortsæt'})).queryByRole('button', {name: 'Prøv igen'});
      if (retry) {
        await user.click(retry);
        await waitFor(() => { expect(called('music_recent')).toHaveLength(2); });
      }
      expect(called('play_media')).toHaveLength(0);
    });

  it('keeps saved mixes playable without offering heart controls in mix details or collections', async () => {
    const key = 'podview.find-favorites.v1';
    const saved = JSON.stringify([{...FAKE_PLAYLISTS[0], kind: 'playlist', byline: null}]);
    localStorage.setItem(key, saved);
    try {
      const user = userEvent.setup();
      const find = mount();
      const heart = () => find.queryByRole('button', {name: /Gem som favorit|Fjern fra favoritter/});
      await user.click(await find.findByRole('button', {name: 'Åbn Rainy Jazz'}));
      expect(heart()).toBeNull();
      await user.click(screen.getByRole('button', {name: 'Tilbage'}));
      await library(find, 'Favoritter');
      const savedMix = within(await find.findByRole('group', {name: 'Favoritter'}));
      expect(savedMix.getByRole('button', {name: 'Åbn Rainy Jazz · Playliste'})).toBeTruthy();
      expect(heart()).toBeNull();
      expect(localStorage.getItem(key)).toBe(saved);
      expect(called('play_media')).toHaveLength(0);
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('keeps the AI’s moods in the row even if the theme catalogue is unavailable', async () => {
    const items = FAKE_PLAYLISTS.slice(0, 2).map(item => ({...item, kind: 'playlist', byline: null}));
    const find = mount(hass => {
      hass.handle('podvoice.music_moods', () => ({response: {ok: true, groups: []}}));
      hass.handle('podvoice.music_picks', () => ({response: {ok: true, shelves: [
        {id: 'ai_moment', title: 'Efter regnen', why: 'Efter regnen', items},
        {id: 'ai_season', title: 'Op mod jul', why: 'Snart jul', items: items.slice(1)},
      ]}}));
    });
    expect(await find.findByRole('radio', {name: /^Op mod jul/, checked: true})).toBeTruthy();
    expect(tileLabels(await find.findByRole('group', {name: 'Op mod jul'})))
      .toEqual(['Åbn Cozy Acoustic · Playliste']);
    expect(find.getByText('Efter regnen')).toBeTruthy();
    expect(called('music_picks')).toHaveLength(1);
  });

  it('the AI’s shelf for right now: the moment as its title, the »AI« tag, its short why and 8-10 playlists',
    async () => {
    const find = mount();
    const moment = await find.findByRole('group', {name: dayPartTitle(Date.now())});
    const section = moment.closest('section');
    if (!section) throw new Error('no shelf');
    // The kit's one AI tag (Vejr's), after the title's last word; the add-on's short line under the title.
    expect(section.querySelector('h2 [data-badge="ai"]')?.textContent).toBe('AI');
    expect(section.querySelector('p')?.textContent).toBe(AI_TITLE);
    const cards = tilesOf(moment);
    expect(cards.map(card => card.getAttribute('aria-label'))).toEqual(
      FAKE_PLAYLISTS.map(row => `Åbn ${row.name}`));
    // Playlists on the second AI shelf open the same details as in the library.
    const artists = find.getByRole('group', {name: 'Fordi I hører Bon Iver'});
    expect(tileLabels(artists)).toEqual(FAKE_PLAYLISTS.slice(3, 5).map(row => `Åbn ${row.name} · Playliste`));
    for (const card of within(artists).getAllByRole('button')) {
      expect(within(card).getByText('Playliste')).toBeTruthy();
      expect(description(card)).toBe('AI');
    }
    expect(find.queryByRole('group', {name: 'Vinterro'})).toBeNull();
    // Asked once, with the panel's own weather entity (the Vejr screen's), and kept.
    expect(called('music_picks').map(call => call.data)).toEqual([{weather_entity: 'weather.forecast_hjem'}]);
    act(() => {
      useNav.getState().back();
      useNav.getState().push('find');
    });
    expect(called('music_picks')).toHaveLength(1);
    // The family's own music is there too.
    expect(find.getByRole('group', {name: 'Playlister'})).toBeTruthy();
  });

  it('without the add-on only AI-valgt is missing, quietly; search and moods still work', async () => {
    fakeFindMusic.addon = 'down';
    const user = userEvent.setup();
    const find = mount();
    await waitFor(() => {
      expect(called('music_picks')).toHaveLength(1);
    });
    // The page works without AI and says nothing about it (the lead's decision, 30 Nov).
    expect(find.queryByText(/add-on|AI-valgte forslag/)).toBeNull();
    expect(document.querySelector('#find-view [data-badge="ai"]')).toBeNull();
    await waitFor(() => {
      expect(find.getAllByRole('button', {name: /Afspil Holocene/}).length).toBeGreaterThan(0);
    });
    await user.click(await find.findByRole('radio', {name: 'Jazz & lounge'}));
    expect(await find.findByRole('group', {name: 'Jazz & lounge'})).toBeTruthy();
    await user.type(find.getByRole('searchbox', {name: 'Søg efter musik'}), 'flume{Enter}');
    const results = await find.findByRole('group', {name: 'Søgeresultater'});
    expect(await within(results).findByRole('button', {name: 'Afspil Flume · Bon Iver'})).toBeTruthy();
  });

  it.each(['ai_unavailable', 'ai_spent_today', 'ai_spent_month', 'ai_failed'] as const)(
    'without AI (%s) the day part’s shelf stands and the page has no budget or error text', async code => {
      fakeFindMusic.addon = code;
      const find = mount();
      const part = dayPartOf(Date.now());
      expect(await find.findByRole('group', {name: dayPartTitle(Date.now(), part)})).toBeTruthy();
      await waitFor(() => {
        expect(called('music_picks')).toHaveLength(1);
      });
      expect(find.queryByText(/AI-valgte|brugt op|ikke slået til|Resten af siden/)).toBeNull();
    });

  it('the round key on a large cover starts it once and shows it at once; the picture still opens it', async () => {
    const user = userEvent.setup();
    const find = mount();
    fake.mode = 'silent';
    const moment = await find.findByRole('group', {name: dayPartTitle(Date.now())});
    const key = await within(moment).findByRole('button', {name: 'Afspil Rainy Jazz'});
    // Beside the press that opens, never inside it.
    expect(key.parentElement?.closest('button')).toBeNull();
    await user.click(key);
    expect(key.dataset.busy).toBe('true');
    await user.click(key);
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: FAKE_PLAYLISTS[0]?.uri, media_content_type: 'playlist'}],
    ]);
    expect(key.hasAttribute('disabled')).toBe(false);
    expect(useNav.getState().findPages).toEqual([]);
    await user.click(within(moment).getByRole('button', {name: 'Åbn Rainy Jazz'}));
    expect(await find.findByRole('button', {name: 'Starter…'})).toBeTruthy();
    expect(called('play_media')).toHaveLength(1);
  });

  it('a shortcut that opens a page has a play key; one that starts at a tap has none', async () => {
    const user = userEvent.setup();
    const find = mount();
    const latest = await find.findByRole('group', {name: 'Fortsæt'});
    await within(latest).findByRole('button', {name: 'Åbn Kind of Blue · Album · i går'});
    const keys = [...latest.querySelectorAll('[data-play-key]')].map(key => key.getAttribute('aria-label'));
    expect(keys).toEqual(['Afspil Kind of Blue', 'Afspil Søndagsmorgen']);
    await user.click(within(latest).getByRole('button', {name: 'Afspil Kind of Blue'}));
    const [kindOfBlue] = fakeRecentContexts();
    expect(called('play_media').map(call => call.data)).toEqual([
      {media_content_id: kindOfBlue?.uri, media_content_type: 'playlist'}]);
    expect(useNav.getState().findPages).toEqual([]);
  });

  it('a refused start from a large cover is said under the covers', async () => {
    const user = userEvent.setup();
    const find = mount(hass => {
      hass.handle('media_player.play_media', () => {
        throw Object.assign(new Error('Start failed'), {code: 'home_assistant_error'});
      });
    });
    await user.click(await find.findByRole('button', {name: 'Afspil Rainy Jazz'}));
    const section = find.getByRole('region', {name: new RegExp(`^${dayPartTitle(Date.now())}`)});
    expect(await within(section).findByText(/Kunne ikke starte på Køkkenalrum/)).toBeTruthy();
    expect(called('play_media')).toHaveLength(1);
  });

  it('keeps three tall covers without AI and opens a playlist without playing it', async () => {
    fakeFindMusic.addon = 'ai_failed';
    const find = mount();
    const strip = await find.findByRole('group', {name: dayPartTitle(Date.now())});
    expect(strip.closest('section')?.querySelector('[data-badge="ai"]')).toBeNull();
    const cards = tilesOf(strip);
    expect(cards).toHaveLength(3);
    for (const card of cards) expect(card.firstElementChild?.classList.contains('aspect-[4/5]')).toBe(true);
    const first = cards[0];
    if (!first) throw new Error('missing mix');
    await userEvent.click(first);
    expect(await find.findByRole('button', {name: 'Afspil alle'})).toBeTruthy();
    expect(called('play_media')).toHaveLength(0);
  });

  it('keeps previous picks, tall covers and both AI themes without claiming yesterday’s weather', async () => {
    const find = mount(own => {
      const original = own.handlerOf('podvoice.music_picks');
      own.handle('podvoice.music_picks', (data, entityId, returned) => {
        const answer = original?.(data, entityId, returned) as {response: Record<string, unknown>};
        return {response: {...answer.response, stale: 'ai_failed'}};
      });
    });
    const moment = await find.findByRole('group', {name: 'Seneste forslag'});
    expect(within(moment).getByRole('button', {name: 'Åbn Rainy Jazz'})).toBeTruthy();
    expect(moment.closest('section')?.querySelector('[data-badge="ai"]')).toBeTruthy();
    expect(find.queryByText('Regnvejr og torsdag aften')).toBeNull();
    expect(find.queryByText('Fordi I hører meget Bon Iver.')).toBeNull();
    expect(find.getByRole('radio', {name: 'Køkkenhygge'})).toBeTruthy();
    expect(find.getByRole('radio', {name: 'Vinterro'})).toBeTruthy();
    expect(find.queryByText(FIND_WAITING_TEXT)).toBeNull();
  });

  it('Musik L shows three moment picks before Find musik opens and shares that read across navigation', async () => {
    const items = FAKE_PLAYLISTS.map(row => ({...row, kind: 'playlist', byline: null}));
    mountHome(hass => {
      hass.handle('podvoice.music_picks', () => ({response: {ok: true, shelves: [
        {id: 'ai_daypart', title: 'Morgen', why: 'Morgen', items: items.slice(4)},
        {id: 'ai_moment', title: 'Efter regnen', why: 'Efter regnen', items},
      ]}}));
    });
    const home = (await screen.findByRole('button', {name: /^Musik, Forslag/})).closest<HTMLElement>('[data-widget]');
    if (!home) throw new Error('no widget');
    for (const item of items.slice(0, 3)) expect(within(home).getByText(item.name)).toBeTruthy();
    for (const item of items.slice(3)) expect(within(home).queryByText(item.name)).toBeNull();
    expect(called('music_picks').map(call => call.data)).toEqual([{weather_entity: 'weather.forecast_hjem'}]);
    const find = openFind();
    const shelf = await find.findByRole('group', {name: dayPartTitle(Date.now())});
    expect(tileLabels(shelf)).toEqual(items.map(item => `Åbn ${item.name}`));
    act(() => { useNav.getState().back(); });
    await screen.findByRole('button', {name: /^Musik, Forslag/});
    await openFind().findByRole('group', {name: dayPartTitle(Date.now())});
    expect(called('music_picks')).toHaveLength(1);
    expect(called('play_media')).toHaveLength(0);
  });

  it('a tool’s browser (green-check) switches AI off on Hjem and in Find musik', async () => {
    globalThis.localStorage.setItem('podview.ai', 'off');
    try {
      mountHome();
      await screen.findByRole('button', {name: /^Musik, Hør igen/});
      expect(called('music_picks')).toHaveLength(0);
      const find = openFind();
      const part = dayPartOf(Date.now());
      expect(await find.findByRole('group', {name: dayPartTitle(Date.now(), part)})).toBeTruthy();
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 100));
      });
      expect(called('music_picks')).toHaveLength(0);
    } finally {
      globalThis.localStorage.removeItem('podview.ai');
    }
  });

  it('adds the AI’s moods after the standing first choice, without starting sound or searching again', async () => {
    const user = userEvent.setup();
    let plan: (() => void) | undefined;
    const find = mount(own => {
      const original = own.handlerOf('podvoice.music_picks');
      own.handle('podvoice.music_picks', (...call) => new Promise(resolve => {
        plan = () => { resolve(original?.(...call)); };
      }));
    });
    const row = await find.findByRole('radiogroup', {name: 'Humør'});
    expect(within(row).queryByRole('radio', {name: 'Vinterro'})).toBeNull();
    await act(async () => { plan?.(); await Promise.resolve(); });
    await within(row).findByRole('radio', {name: 'Vinterro'});
    const chips = within(row).getAllByRole('radio');
    // The plan came after the page opened: the row that stood keeps its place.
    expect(chips[0]?.getAttribute('aria-checked')).toBe('true');
    expect(chips.slice(1, 3).map(chip => chip.firstElementChild?.firstChild?.textContent)).toEqual(
      ['Køkkenhygge', 'Vinterro']);
    for (const [title, firstPlaylist] of [['Køkkenhygge', 'Rainy Jazz'], ['Vinterro', 'Juletid']] as const) {
      const chip = within(row).getByRole('radio', {name: title});
      expect(chip.querySelector('[data-badge="ai"]')).toBeTruthy();
      await user.click(chip);
      const shelf = await find.findByRole('group', {name: title});
      expect(shelf.closest('[data-chip-row]')).toBe(row.closest('[data-chip-row]'));
      expect(tileLabels(shelf)[0]).toBe('Åbn ' + firstPlaylist + ' · Playliste');
      expect(within(row).getByRole('radio', {name: title, checked: true})).toBeTruthy();
    }
    await user.click(find.getByRole('button', {name: 'Vis alle'}));
    act(() => { useNav.getState().back(); });
    expect(find.getByRole('radio', {name: 'Vinterro', checked: true})).toBeTruthy();
    expect(searches()).toEqual([]);
    expect(called('music_picks')).toHaveLength(1);
    expect(called('play_media')).toHaveLength(0);
  });

  it('a plan known before the page opens leads the one mood row, and its first mood needs no search', async () => {
    mountHome();
    await screen.findByRole('button', {name: /^Musik, Forslag/});
    const find = openFind();
    const row = await find.findByRole('radiogroup', {name: 'Humør'});
    expect(within(row).getAllByRole('radio')[0]).toBe(
      within(row).getByRole('radio', {name: 'Køkkenhygge', checked: true}));
    expect(tileLabels(await find.findByRole('group', {name: 'Køkkenhygge'})).length).toBeGreaterThan(0);
    expect(find.queryByRole('radiogroup', {name: 'Stemning'})).toBeNull();
    expect(searches()).toEqual([]);
  });

  it('one mood row has every theme, defaults to the day part’s own and remembers the choice', async () => {
    fakeFindMusic.addon = 'down';
    const user = userEvent.setup();
    const find = mount();
    const row = await find.findByRole('radiogroup', {name: 'Humør'});
    const catalogue = () => within(row).getAllByRole('radio');
    const moods = orderByDayPart(FAKE_MOODS[0]?.themes ?? [], dayPartOf(Date.now()));
    const feelings = FAKE_MOODS[1]?.themes ?? [];
    expect(catalogue().map(chip => chip.textContent)).toEqual([...moods, ...feelings].map(theme => theme.title));
    const selected = async (name: string) => {
      expect(within(row).getByRole('radio', {name, checked: true})).toBeTruthy();
      const shelf = await find.findByRole('group', {name});
      await waitFor(() => { expectThreePlaylists(shelf); });
    };
    await selected(moods[0]?.title ?? '?');
    await user.click(within(row).getByRole('radio', {name: 'Musik til madlavningen'}));
    await user.click(within(row).getByRole('radio', {name: 'Lounge'}));
    await user.click(within(row).getByRole('radio', {name: 'Lounge'}));
    await user.click(find.getByRole('button', {name: 'Vis alle'}));
    act(() => { useNav.getState().back(); });
    await selected('Lounge');
    expect(called('music_search').map(call => call.data.theme).sort()).toEqual(
      [startTheme(), 'cooking', 'lounge'].sort());
    expect(called('play_media')).toHaveLength(0);
  });

  it('respects the available themes when a day-part chip is missing or a group is empty', async () => {
    fakeFindMusic.addon = 'down';
    const find = mount(hass => {
      hass.handle('podvoice.music_moods', () => ({response: {ok: true, groups: [
        {id: 'mood', label: 'Stemning', themes: [{id: 'cooking', title: 'Musik til madlavningen'}]},
        {id: 'feeling', label: 'Humør', themes: []},
      ]}}));
    });
    await find.findByRole('radio', {name: 'Musik til madlavningen', checked: true});
    const shelf = await find.findByRole('group', {name: 'Musik til madlavningen'});
    await waitFor(() => { expectThreePlaylists(shelf); });
    expect(within(find.getByRole('radiogroup', {name: 'Humør'})).getAllByRole('radio')).toHaveLength(1);
    expect(called('music_search').map(call => call.data)).toEqual([{theme: 'cooking'}]);
  });

  it('a refused default theme is retried only on an explicit tap', async () => {
    const user = userEvent.setup();
    fakeFindMusic.rateLimited = true;
    mountHome();
    const theme = orderByDayPart(FAKE_MOODS[0]?.themes ?? [], dayPartOf(Date.now()))[0];
    const reads = () => called('music_search').filter(call => call.data.theme === theme?.id);
    await waitFor(() => { expect(reads()).toHaveLength(1); });
    const find = openFind();
    const row = await find.findByRole('radiogroup', {name: 'Humør'});
    await user.click(within(row).getByRole('radio', {name: theme?.title ?? '?'}));
    const section = await find.findByRole('region', {name: theme?.title ?? '?'});
    const retry = await within(section).findByRole('button', {name: 'Prøv igen'});
    expect(reads()).toHaveLength(1);
    fakeFindMusic.rateLimited = false;
    await user.click(retry);
    await waitFor(() => { expectThreePlaylists(section); });
    expect(reads()).toHaveLength(2);
  });

  it('a row opened again stands at once with its cached tiles: no growth from nothing, no hide/show (F5)',
    async () => {
      const user = userEvent.setup();
      const find = mount();
      const stemning = await find.findByRole('radiogroup', {name: 'Humør'});
      // How each theme row's section first entered the page (its style before any frame of motion ran).
      const entered: [string, string, number][] = [];
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            const rows = [node, ...node.querySelectorAll<HTMLElement>('section')]
              .filter(el => el.getAttribute('aria-labelledby')?.startsWith('find-theme-'));
            for (const row of rows) {
              entered.push([row.getAttribute('aria-labelledby') ?? '', row.getAttribute('style') ?? '',
                row.querySelectorAll('button[data-kind]').length]);
            }
          }
        }
      });
      observer.observe(document.body, {childList: true, subtree: true});
      const cooking = within(stemning).getByRole('radio', {name: 'Musik til madlavningen'});
      await user.click(cooking);
      const first = await find.findByRole('group', {name: 'Musik til madlavningen'});
      await waitFor(() => {
        expect(within(first).getAllByRole('button')).toHaveLength(3);
      });
      await user.click(within(stemning).getByRole('radio', {name: 'En italiensk aften'}));
      await find.findByRole('group', {name: 'En italiensk aften'});
      entered.length = 0;
      await user.click(cooking);
      await find.findByRole('group', {name: 'Musik til madlavningen'});
      observer.disconnect();
      // The cached row's first frame already has its three tiles, at full height and fully shown.
      expect(entered).toHaveLength(1);
      const [row, style, tiles] = entered[0] ?? ['', '', 0];
      expect(row).toBe('find-theme-cooking');
      expect(tiles).toBe(3);
      expect(style).not.toMatch(/height:\s*0/);
      expect(style).not.toMatch(/opacity:\s*0(?![.\d])/);
      expect(searches()).toEqual([{theme: 'cooking'}, {theme: 'italian'}]);
    });

  it('a row opened the first time stands at its final height at once: skeleton tiles, then its tiles in place (F5)',
    async () => {
      const user = userEvent.setup();
      fakeFindMusic.themeDelayMs = 300;
      const find = mount();
      const stemning = await find.findByRole('radiogroup', {name: 'Humør'});
      const entered: string[] = [];
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            for (const row of [node, ...node.querySelectorAll<HTMLElement>('section')]) {
              if (row.getAttribute('aria-labelledby')?.startsWith('find-theme-')) entered.push(row.outerHTML);
            }
          }
        }
      });
      observer.observe(document.body, {childList: true, subtree: true});
      await user.click(within(stemning).getByRole('radio', {name: 'Musik til madlavningen'}));
      const row = await find.findByRole('group', {name: 'Musik til madlavningen'});
      // The first frame: the kit's skeleton tiles (no text), never a row growing from nothing.
      expect(entered).toHaveLength(1);
      expect(entered[0]).not.toMatch(/height:\s*0/);
      expect(entered[0]?.match(/data-placeholder="true"/g)).toHaveLength(6);
      expect(entered[0]).not.toMatch(/data-kind=/);
      // Then its tiles fill the same row in place (the section is not mounted again).
      await waitFor(() => {
        expect(within(row).getAllByRole('button')).toHaveLength(3);
      });
      observer.disconnect();
      expect(entered).toHaveLength(1);
      expect(row.querySelectorAll('[data-placeholder="true"]')).toHaveLength(0);
    });

  it('a row whose read fails keeps its height: the status stands in the row’s place (F5)', async () => {
    const user = userEvent.setup();
    const find = mount();
    const humor = await find.findByRole('radiogroup', {name: 'Humør'});
    fakeFindMusic.rateLimited = true;
    await user.click(within(humor).getByRole('radio', {name: 'Lounge'}));
    const row = await find.findByRole('group', {name: 'Lounge'});
    const section = row.closest('section');
    await waitFor(() => {
      expect(section?.querySelector('[role="status"]')).toBeTruthy();
    });
    // One tile's space under the status (invisible): the row is as tall as with its tiles.
    expect(row.querySelectorAll('.invisible')).toHaveLength(1);
    expect(section?.querySelector('[role="status"]')?.className).toMatch(/absolute/);
  });

  it('search shows mixed results as Spotify does; × and Escape clear it and bring the shelves back', async () => {
    const user = userEvent.setup();
    const find = mount();
    await find.findByRole('radiogroup', {name: 'Jeres musik'});
    const field = find.getByRole('searchbox', {name: 'Søg efter musik'});
    await user.type(field, 'bon iver{Enter}');
    const results = await find.findByRole('group', {name: 'Søgeresultater'});
    expect(searches()).toEqual([{query: 'bon iver', kind: 'all'}]);
    // The top result (the artist named as searched), all matching songs, then playlists, albums, artists and podcasts.
    const top = await within(results).findByRole('button', {name: 'Afspil Bon Iver · Kunstner'});
    expect(top.closest('section')?.querySelector('h2')?.textContent).toBe('Topresultat');
    expect(within(results).queryAllByRole('button', {name: /Gem som favorit|Fjern fra favoritter/})).toHaveLength(0);
    expect(tileLabels(within(results).getByRole('group', {name: 'Sange'}))).toEqual(
      FAKE_TRACKS.map(track => `Afspil ${track.title} · ${track.artist}`));
    for (const name of ['Playlister', 'Albums'])
      expect(within(results).getByRole('group', {name})).toBeTruthy();
    // The top result stands once, not again under Kunstnere.
    expect(within(results).queryByRole('group', {name: 'Kunstnere'})).toBeNull();
    expect([...results.querySelectorAll('h2')].map(node => node.textContent)).toEqual(
      ['Topresultat', 'Sange', 'Playlister', 'Albums', 'Podcasts']);
    // While a search stands, the shelves step aside.
    expect(find.queryByRole('radiogroup', {name: 'Jeres musik'})).toBeNull();
    // An artist and an album play as contexts on the player's speaker.
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined});
    });
    await user.click(top);
    const albums = within(results).getByRole('group', {name: 'Albums'});
    const album = within(albums).getByRole('button', {name: 'Åbn For Emma, Forever Ago · Album'});
    await startCollection(user, find, album);
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    const restored = await find.findByRole('group', {name: 'Søgeresultater'});
    const restoredField = find.getByRole<HTMLInputElement>('searchbox', {name: 'Søg efter musik'});
    expect(restoredField.value).toBe('bon iver');
    expect(searches()).toEqual([{query: 'bon iver', kind: 'all'}]);
    // A podcast is its show, started as a context too (»Podcast« is what it is).
    const show = within(within(restored).getByRole('group', {name: 'Podcasts'}))
      .getByRole('button', {name: 'Afspil Bon Iver Sessions · Podcast'});
    await user.click(show);
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: FAKE_TOP_ARTISTS[0]?.uri, media_content_type: 'playlist'}],
      ['media_player.kokkenalrum', {media_content_id: `spotify:album:${'1'.padStart(22, 'L')}`,
        media_content_type: 'playlist'}],
      ['media_player.kokkenalrum', {media_content_id: `spotify:show:${'1'.padStart(22, 'S')}`,
        media_content_type: 'playlist'}],
    ]);
    // The × clears the text and the results; the shelves come back.
    await user.click(find.getByRole('button', {name: 'Ryd'}));
    expect(find.getByRole('button', {name: 'Luk'})).toBeTruthy();
    expect(restoredField.value).toBe('');
    expect(find.queryByRole('group', {name: 'Søgeresultater'})).toBeNull();
    expect(await find.findByRole('group', {name: 'Playlister'})).toBeTruthy();
    // Escape does the same.
    await user.type(restoredField, 'flume{Enter}');
    expect(await find.findByRole('group', {name: 'Søgeresultater'})).toBeTruthy();
    await user.type(restoredField, '{Escape}');
    expect(find.queryByRole('group', {name: 'Søgeresultater'})).toBeNull();
    expect(restoredField.value).toBe('');
  });

  it('typing searches by itself from two letters once the typing pauses; an emptied field brings the shelves back',
    async () => {
    const user = userEvent.setup();
    const find = mount();
    await find.findByRole('radiogroup', {name: 'Jeres musik'});
    const field = find.getByRole('searchbox', {name: 'Søg efter musik'});
    const paused = () => act(() => new Promise<void>(resolve => {
      setTimeout(resolve, AUTO_SEARCH_PAUSE_MS + 100);
    }));
    // One letter searches nothing: the shelves stand.
    await user.type(field, 'f');
    await paused();
    expect(searches()).toEqual([]);
    expect(find.getByRole('radiogroup', {name: 'Jeres musik'})).toBeTruthy();
    // The rest typed in one go: one search for what stands in the field, without Enter or »Søg«.
    await user.type(field, 'lume ');
    const results = await find.findByRole('group', {name: 'Søgeresultater'});
    expect(await within(results).findByRole('button', {name: 'Afspil Flume · Bon Iver'})).toBeTruthy();
    expect(searches()).toEqual([{query: 'flume', kind: 'all'}]);
    // Typing on searches again; the rows shown stay until the new answer is there.
    await user.type(field, 'x');
    expect(within(results).getByRole('button', {name: 'Afspil Flume · Bon Iver'})).toBeTruthy();
    expect(await find.findByText(SEARCH_EMPTY)).toBeTruthy();
    expect(searches()).toEqual([{query: 'flume', kind: 'all'}, {query: 'flume x', kind: 'all'}]);
    // Enter searches at once and takes the pending pause with it: no second search for the same text.
    await user.clear(field);
    await user.type(field, 'bon iver{Enter}');
    await find.findByRole('button', {name: 'Afspil Bon Iver · Kunstner'});
    await paused();
    expect(searches().map(data => data.query)).toEqual(['flume', 'flume x', 'bon iver']);
    // Deleting the text brings the shelves back, as the × does.
    await user.clear(field);
    expect(find.queryByRole('group', {name: 'Søgeresultater'})).toBeNull();
    expect(await find.findByRole('group', {name: 'Playlister'})).toBeTruthy();
  });

  it('search: one Spotify search per submitted query, results play on the room’s speaker', async () => {
    const user = userEvent.setup();
    const find = mount();
    const field = find.getByRole('searchbox', {name: 'Søg efter musik'});
    expect(find.queryByRole('button', {name: 'Søg'})).toBeNull();
    await user.type(field, '{Enter}');
    expect(searches()).toEqual([]);
    expectView(find, 'Lyt nu');
    await user.click(find.getByRole('button', {name: 'Luk'}));
    await user.type(field, '  flume ');
    await user.keyboard('{Enter}');
    const results = await find.findByRole('group', {name: 'Søgeresultater'});
    const flume = await within(results).findByRole('button', {name: 'Afspil Flume · Bon Iver'});
    expect(searches()).toEqual([{query: 'flume', kind: 'all'}]);
    await user.click(flume);
    const track = FAKE_TRACKS.find(row => row.title === 'Flume');
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: track?.uri, media_content_type: 'music'}]]);
    await waitFor(() => {
      expect(fake.hass.states['media_player.kokkenalrum']?.attributes.media_title).toBe('Flume');
    });
    // The same query again is the cached answer; nothing matches → the page says so.
    await user.type(field, '{Enter}');
    expect(searches()).toHaveLength(1);
    await user.clear(field);
    await user.type(field, 'zzz{Enter}');
    expect(await find.findByText(SEARCH_EMPTY)).toBeTruthy();
  });

  it('a song choice and position updates do not redraw unrelated shelf and recent cards', async () => {
    const tiles = vi.spyOn(shelf, 'ShelfTile');
    const picks = vi.spyOn(shelf, 'CoverPick');
    const user = userEvent.setup();
    const find = mount();
    await library(find, 'Kunstnere');
    await find.findByRole('group', {name: 'Kunstnere'});
    await user.type(find.getByRole('searchbox', {name: 'Søg efter musik'}), 'flume{Enter}');
    const results = await find.findByRole('group', {name: 'Søgeresultater'});
    const flume = await within(results).findByRole('button', {name: 'Afspil Flume · Bon Iver'});
    const unrelated = () => tiles.mock.calls.filter(([props]) => props.kind === 'artist' || props.kind === 'playlist');
    const recent = () => picks.mock.calls.filter(([props]) => props.title === 'Kind of Blue');
    expect(unrelated().length).toBeGreaterThan(0);
    expect(recent().length).toBeGreaterThan(0);
    tiles.mockClear();
    picks.mockClear();
    await user.click(flume);
    await waitFor(() => { expect(flume.getAttribute('data-playing')).toBe('true'); });
    act(() => { fake.patch('media_player.kokkenalrum', 'playing', {media_position: 3}); });
    expect(unrelated()).toHaveLength(0);
    expect(recent()).toHaveLength(0);
  });

  it('a tile is »playing« only while the speaker reports that track: when it moves on, the mark goes', async () => {
    const user = userEvent.setup();
    const find = mount();
    await user.type(find.getByRole('searchbox', {name: 'Søg efter musik'}), 'flume{Enter}');
    const results = await find.findByRole('group', {name: 'Søgeresultater'});
    const flume = await within(results).findByRole('button', {name: 'Afspil Flume · Bon Iver'});
    await user.click(flume);
    await waitFor(() => {
      expect(flume.getAttribute('data-playing')).toBe('true');
    });
    // The speaker moves on to the next song: nothing remembers the tap.
    const next = FAKE_TRACKS.find(row => row.title === 'Hey, Ma');
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {media_title: next?.title, media_artist: next?.artist,
        media_content_id: next?.uri});
    });
    await waitFor(() => {
      expect(flume.getAttribute('data-playing')).toBeNull();
    });
  });

  it('search answers beyond Spotify’s 10 rows are not read; a rate limit is said, never retried', async () => {
    const user = userEvent.setup();
    const find = mount();
    // Let the default theme use its real fixture before replacing the response for the manual search.
    await waitFor(() => { expect(called('music_search')).toHaveLength(1); });
    const row = {kind: 'track', uri: FAKE_TRACKS[0]?.uri, name: 'x', byline: null, artwork: null};
    fake.handle('podvoice.music_search', () => ({response: {ok: true, kind: 'all', query: 'many', top: null,
      tracks: Array.from({length: 9}, () => row), playlists: [], albums: [], artists: [], shows: []}}));
    await user.type(find.getByRole('searchbox', {name: 'Søg efter musik'}), 'many{Enter}');
    expect(await find.findByText('Svaret kunne ikke læses. Prøv igen.')).toBeTruthy();
    expect(find.queryByRole('button', {name: /^Afspil x/})).toBeNull();
    fake.handle('podvoice.music_search', () => ({response: {ok: false, error: 'rate_limited', items: []}}));
    await user.click(find.getByRole('button', {name: 'Ryd'}));
    await user.click(await find.findByRole('radio', {name: 'Festmusik'}));
    expect(await find.findByText(/Spotify beder os vente lidt/)).toBeTruthy();
    expect(searches()).toHaveLength(2);
  });

  it('the first search says that it searches, and Enter tries a failed one again', async () => {
    const user = userEvent.setup();
    const find = mount();
    await find.findByRole('group', {name: 'Fortsæt'});
    let answer: (response: unknown) => void = () => undefined;
    fake.handle('podvoice.music_search', () => new Promise(resolve => {
      answer = response => { resolve({response}); };
    }));
    const field = find.getByRole('searchbox', {name: 'Søg efter musik'});
    await user.type(field, 'flume{Enter}');
    const results = await find.findByRole('group', {name: 'Søgeresultater'});
    expect(within(results).getByText('Søger …')).toBeTruthy();
    // Enter while it is on its way never asks twice.
    await user.type(field, '{Enter}');
    expect(searches()).toHaveLength(1);
    act(() => { answer({ok: false, error: 'podconnect_unavailable'}); });
    expect(await within(results).findByText('PodConnect svarer ikke. Prøv igen om lidt.')).toBeTruthy();
    await user.type(field, '{Enter}');
    await waitFor(() => { expect(searches()).toHaveLength(2); });
    expect(await within(results).findByText('Søger …')).toBeTruthy();
    act(() => { answer({ok: true, kind: 'all', query: 'flume', top: null, tracks: [], playlists: [], albums: [],
      artists: [], shows: []}); });
    expect(await within(results).findByText(SEARCH_EMPTY)).toBeTruthy();
    // An answered search is not asked again.
    await user.type(field, '{Enter}');
    expect(searches()).toHaveLength(2);
  });

  it('a playlist plays as a context on the next destination; the speaker confirms; taps are never locked', async () => {
    const user = userEvent.setup();
    const find = mount();
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined});
    });
    const shelf = () => find.findByRole('group', {name: 'Fordi I hører Bon Iver'});
    const first = within(await shelf()).getByRole('button', {name: 'Åbn Bon Iver Radio · Playliste'});
    // Both playlists start with the same fixture track. Keep the first start pending until the next tap
    // instead of racing the fixture's 60 ms response on a busy runner.
    fake.mode = 'silent';
    await startCollection(user, find, first);
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    const second = within(await shelf()).getByRole('button', {name: 'Åbn Indie Folk · Playliste'});
    expect(commands.store.getState().wishes['music:start']?.value).toBe(FAKE_PLAYLISTS[3]?.uri);
    expect(second.hasAttribute('disabled')).toBe(false);
    fake.mode = 'confirm';
    await startCollection(user, find, second);
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: FAKE_PLAYLISTS[3]?.uri, media_content_type: 'playlist'}],
      ['media_player.kokkenalrum', {media_content_id: FAKE_PLAYLISTS[4]?.uri, media_content_type: 'playlist'}],
    ]);
    await waitFor(() => {
      expect(fake.hass.states['media_player.kokkenalrum']?.state).toBe('playing');
    });
    // The speaker playing ends the wish: confirmed.
    await waitFor(() => {
      expect(commands.store.getState().wishes['music:start']).toBeUndefined();
    }, {timeout: 5000});
    expect(called('play_media')).toHaveLength(2);
  });

  it('two playlists with the same first track need a fresh start after the second tap', async () => {
    const user = userEvent.setup();
    const find = mount();
    const shelf = () => find.findByRole('group', {name: 'Fordi I hører Bon Iver'});
    const first = within(await shelf()).getByRole('button', {name: 'Åbn Bon Iver Radio · Playliste'});
    await startCollection(user, find, first);
    const room = 'media_player.kokkenalrum';
    await waitFor(() => {
      expect(fake.hass.states[room]?.attributes.media_content_id).toBe(FAKE_TRACKS[0]?.uri);
      expect(commands.store.getState().wishes['music:start']).toBeUndefined();
    });
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    const second = within(await shelf()).getByRole('button', {name: 'Åbn Indie Folk · Playliste'});
    fake.mode = 'silent';
    await startCollection(user, find, second);
    // The original playing state and an older position anchor cannot confirm the second start.
    act(() => {
      fake.patch(room, 'playing', {media_position: 0, media_position_updated_at: new Date(0).toISOString()});
    });
    expect(commands.store.getState().wishes['music:start']?.value).toBe(FAKE_PLAYLISTS[4]?.uri);
    act(() => {
      fake.patch(room, 'playing', {media_position: 0, media_position_updated_at: new Date().toISOString()});
    });
    expect(commands.store.getState().wishes['music:start']).toBeUndefined();
    expect(called('play_media')).toHaveLength(2);
  });

  // Green 8 + 10 Dec (green-check »start fra Find musik«): a tile scrolled into view and tapped 23-48 ms later started
  // nothing; the page's one scroll jump was taken for a gliding list. A touch right after one jump is a tap.
  it('a tile tapped right after the page scrolled it into view starts it on the room’s speaker', async () => {
    const find = mount();
    await library(find, 'Kunstnere');
    const artists = await find.findByRole('group', {name: 'Kunstnere'});
    const tile = within(artists).getByRole('button', {name: 'Afspil Bon Iver · Kunstner'});
    const page = artists.closest<HTMLElement>('[data-pv-scroll]');
    if (!page) throw new Error('no scroll container');
    fireEvent.scroll(page);
    const touch = {pointerId: 41, clientX: 40, clientY: 40, pointerType: 'touch'};
    fireEvent.pointerDown(tile, touch);
    fireEvent.pointerUp(tile, touch);
    fireEvent.click(tile);
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: FAKE_TOP_ARTISTS[0]?.uri, media_content_type: 'playlist'}],
    ]);
  });

  it('Afspil alle starts an album from Fortsæt', async () => {
    const user = userEvent.setup();
    const find = mount();
    const shelf = await find.findByRole('group', {name: 'Fortsæt'});
    await within(shelf).findByRole('button', {name: 'Åbn Kind of Blue · Album · i går'});
    expect(called('music_recent')).toHaveLength(1);
    act(() => {
      fake.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined});
    });
    const album = within(shelf).getByRole('button', {name: 'Åbn Kind of Blue · Album · i går'});
    await startCollection(user, find, album);
    const [kindOfBlue] = fakeRecentContexts();
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: kindOfBlue?.uri, media_content_type: 'playlist'}]]);
    // The player shows the album at once while its start is on its way (the pending player).
    const player = within(screen.getByRole('complementary', {name: 'Rummets musik'}));
    expect(await player.findByRole('article', {name: /: Kind of Blue · Starter afspilning$/})).toBeTruthy();
  });

  it('without contexts Fortsæt shows the recent songs, each once', async () => {
    fakeFindMusic.contexts = false;
    const find = mount();
    const shelf = await find.findByRole('group', {name: 'Fortsæt'});
    await waitFor(() => {
      expect(within(shelf).getAllByRole('button', {name: /^Afspil Holocene/})).toHaveLength(1);
    });
    expect(shelf.querySelectorAll('[data-placeholder="true"]')).toHaveLength(0);
  });

  it('shelves from an earlier read stay, with one quiet note instead of an error', async () => {
    fakeFindMusic.stale = true;
    const find = mount();
    expect(await find.findByText(FIND_WAITING_TEXT)).toBeTruthy();
    expect(await find.findByRole('group', {name: 'Seneste forslag'})).toBeTruthy();
    expect(await find.findByRole('group', {name: 'Fortsæt'})).toBeTruthy();
    expect(find.queryByText(/kunne ikke/)).toBeNull();
  });

  it('while Spotify asks us to wait, the last shelves stay with one quiet note, never a blank', async () => {
    const find = mount(own => {
      const real = own.handlerOf('podvoice.music_shelf');
      own.handle('podvoice.music_shelf', (data, entityId, returned) => {
        const answer = real?.(data, entityId, returned) as {response: Record<string, unknown>};
        return {response: {...answer.response, stale: 'rate_limited'}};
      });
    });
    expect(await find.findByText(FIND_WAITING_TEXT)).toBeTruthy();
    await library(find, 'Topsange');
    const shelf = await find.findByRole('region', {name: 'Topsange'});
    expect(within(shelf).getAllByRole('button', {name: /^Afspil /}).length).toBeGreaterThan(0);
    expect(find.queryByText('Forslagene kunne ikke hentes.')).toBeNull();
  });

  it('»Jeres musik« reads playlists once and starts the chosen one from details', async () => {
    const user = userEvent.setup();
    const find = mount();
    const shelf = await find.findByRole('group', {name: 'Playlister'});
    expect(find.queryByText('Ejet eller fulgt på Spotify')).toBeNull();
    await waitFor(() => {
      expect(within(shelf).getAllByRole('button').map(card => card.getAttribute('aria-label'))).toEqual(
        FAKE_OWN_PLAYLISTS.map(row => `Åbn ${row.name} · Playliste`));
    });
    act(() => {
      useNav.getState().back();
      useNav.getState().push('find');
    });
    expect(called('music_playlists')).toHaveLength(1);
    const own = await find.findByRole('group', {name: 'Playlister'});
    await startCollection(user, find, within(own).getByRole('button', {name: 'Åbn Fredagsbar · Playliste'}));
    expect(called('play_media').map(call => [call.entityId, call.data])).toEqual([
      ['media_player.kokkenalrum', {media_content_id: FAKE_OWN_PLAYLISTS[0]?.uri, media_content_type: 'playlist'}],
    ]);
  });

  it('»Jeres musik« switches one row between four sources, remembers it, and reads nothing for a switch', async () => {
    const find = mount();
    await waitFor(() => {
      expect(tileLabels(find.getByRole('group', {name: 'Playlister'}))).toHaveLength(FAKE_OWN_PLAYLISTS.length);
    });
    const reads = () => fake.calls.filter(call => call.service.startsWith('music_')).length;
    await waitFor(() => { expect(called('music_top_artists')).toHaveLength(1); });
    const before = reads();
    await library(find, 'Kunstnere');
    expect(tileLabels(await find.findByRole('group', {name: 'Kunstnere'}))).toEqual(
      FAKE_TOP_ARTISTS.map(row => `Afspil ${row.name} · Kunstner`));
    expect(find.queryByRole('group', {name: 'Playlister'})).toBeNull();
    await library(find, 'Topsange');
    expect(within(await find.findByRole('group', {name: 'Topsange'})).getAllByRole('button', {name: /^Afspil /}).length)
      .toBeGreaterThan(0);
    // Nothing there: a sentence in the row's own height.
    await library(find, 'Favoritter');
    const empty = await find.findByRole('group', {name: 'Favoritter'});
    expect(find.getByText('Ingen favoritter på denne skærm.')).toBeTruthy();
    expect(empty.querySelectorAll('.invisible')).toHaveLength(1);
    act(() => { useNav.getState().back(); });
    const again = openFind();
    expect(again.getByRole('radio', {name: 'Favoritter', checked: true})).toBeTruthy();
    expect(reads()).toBe(before);
    expect(called('play_media')).toHaveLength(0);
  });

  it('an account without playlists starts »Jeres musik« on what it has; its empty row says so', async () => {
    fakeFindMusic.playlists = false;
    const find = mount();
    expect(await find.findByRole('radio', {name: 'Kunstnere', checked: true})).toBeTruthy();
    await library(find, 'Playlister');
    expect(await find.findByText('Ingen playlister på kontoen endnu.')).toBeTruthy();
  });

  it('failed playlists keep the row and are read again only on a tap; the other sources still work', async () => {
    const user = userEvent.setup();
    const find = mount(hass => {
      hass.handle('podvoice.music_playlists', () => ({response: {ok: false, error: 'podconnect_unavailable'}}));
    });
    const section = await find.findByRole('region', {name: 'Playlister'});
    const retry = await within(section).findByRole('button', {name: 'Prøv igen'});
    const reads = called('music_playlists').length;
    await user.click(retry);
    await waitFor(() => { expect(called('music_playlists')).toHaveLength(reads + 1); });
    await library(find, 'Kunstnere');
    expect(tileLabels(await find.findByRole('group', {name: 'Kunstnere'}))).toHaveLength(FAKE_TOP_ARTISTS.length);
  });

  it('without AI the time of day still leads: the day part’s own theme under the old heading', async () => {
    fakeFindMusic.addon = 'down';
    const find = mount();
    const part = dayPartOf(Date.now());
    const anchor = FAKE_MOODS[0]?.themes.find(theme => theme.id === dayPartThemes(part)[0]);
    const shelf = await find.findByRole('group', {name: dayPartTitle(Date.now(), part)});
    // The small line keeps its place when the AI's own title comes instead: here it names the theme.
    expect(shelf.closest('section')?.querySelector('p')?.textContent).toBe(anchor?.title);
    await waitFor(() => {
      expect(tilesOf(shelf)).toHaveLength(3);
    });
    expect(called('music_search').map(call => call.data.theme).sort()).toEqual([anchor?.id]);
  });

  it('opened from Hjem, its first frame has the shelves (never an empty busy one) and reads nothing more', async () => {
    // Green 30 Nov (2.1.77): »Til mandag morgen« was busy without cards, and the shelves came in after the first
    // frame. The page reads Find musik's shelves from its start (FindMusicPrefetch), each once.
    fakeFindMusic.addon = 'ai_unavailable';
    mountHome();
    const part = dayPartOf(Date.now());
    await waitFor(() => {
      expect(called('music_search').map(call => call.data.theme)).toEqual([dayPartThemes(part)[0]]);
      expect(called('music_playlists')).toHaveLength(1);
      expect(called('music_recent')).toHaveLength(1);
      expect(called('music_shelf')).toHaveLength(2);
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    const reads = fake.calls.length;
    const find = openFind();
    // The first frame, before anything else runs.
    const view = document.querySelector('#find-view');
    const shelf = find.getByRole('group', {name: dayPartTitle(Date.now(), part)});
    expect(tilesOf(shelf)).toHaveLength(3);
    for (const name of ['Fortsæt', 'Playlister'])
      expect(within(find.getByRole('group', {name})).getAllByRole('button').length).toBeGreaterThan(0);
    expect(view?.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    // Musik L already learned that AI is unavailable. Find musik must reuse that answer, too.
    expect(called('music_picks')).toHaveLength(1);
    expect(fake.calls.slice(reads)).toEqual([]);
  });

  it('the owner’s five sections in order, and a subtitle only where the AI chose', async () => {
    const find = mount();
    await find.findByRole('group', {name: 'Playlister'});
    await find.findByRole('group', {name: dayPartTitle(Date.now())});
    const view = document.querySelector('#find-view');
    const headings = [...(view?.querySelectorAll('h2') ?? [])].filter(node => !node.closest('.sr-only'));
    expect(headings.map(node => node.firstChild?.textContent)).toEqual([
      'Fortsæt', dayPartTitle(Date.now()), 'Humør', 'Fordi I hører Bon Iver', 'Jeres musik']);
    expect(headings.map(node => node.parentElement?.nextElementSibling?.textContent ?? null)).toEqual([
      null, AI_TITLE, null, null, null]);
    // The artist shelf's title is its reason; it is never said twice.
    expect(find.queryByText('Fordi I hører meget Bon Iver.')).toBeNull();
    expect(find.queryByRole('button', {name: 'Andre forslag'})).toBeNull();
  });
});

describe('the time of day without AI (the old Find musik’s rule)', () => {
  const at = (iso: string) => Date.parse(iso);
  it('the day part in Copenhagen and its three Stemning themes, its own first', () => {
    expect(dayPartOf(at('2026-11-27T08:00:00+01:00'))).toBe('morning');
    expect(dayPartOf(at('2026-11-27T12:00:00+01:00'))).toBe('afternoon');
    expect(dayPartOf(at('2026-11-27T18:00:00+01:00'))).toBe('evening');
    expect(dayPartOf(at('2026-11-27T04:59:00+01:00'))).toBe('night');
    expect(dayPartThemes('morning')).toEqual(['morning_acoustic', 'cooking', 'italian']);
    expect(dayPartThemes('afternoon')).toEqual(['indie', 'cooking', 'italian']);
    expect(dayPartThemes('evening')).toEqual(['evening_jazz', 'cooking', 'italian']);
    expect(dayPartThemes('night')).toEqual(['calm', 'cooking', 'italian']);
    expect(orderByDayPart(FAKE_MOODS[0]?.themes ?? [], 'evening').map(theme => theme.id)).toEqual(
      ['evening_jazz', 'cooking', 'italian', 'morning_acoustic', 'indie', 'calm']);
    expect(dayPartTitle(at('2026-11-27T15:00:00+01:00'))).toBe('Til fredag eftermiddag');
    expect(dayPartTitle(at('2026-11-27T02:00:00+01:00'))).toBe('Tid på dagen');
  });
});

it('queues the selected track in the shown room, then opens Kø from the cover and returns to that list', async () => {
  resetNav();
  resetSpeakers();
  resetFindChoices();
  const user = userEvent.setup();
  const room = 'media_player.kokkenalrum';
  const find = mount(hass => {
    hass.patch(room, 'playing', {podconnect_account: 'own', podconnect_source: 'spotify',
      media_title: 'Holocene', media_content_id: FAKE_TRACKS[4]?.uri});
    hass.handle('podvoice.music_queue_add', () => ({response: {ok: true, outcome: 'confirmed'}}));
  });
  await user.click(await find.findByRole('button', {name: 'Vis alle'}));
  await user.click(await find.findByRole('button', {name: 'Sæt Flume i kø'}));
  await find.findByRole('button', {name: /Flume er sat i kø/});
  expect(called('music_queue_add').map(call => call.data)).toEqual([{entity_id: room, uri: FAKE_TRACKS[2]?.uri}]);
  await user.click(screen.getByRole('button', {name: /^Vis kø · Holocene/}));
  expect(find.getByRole('radio', {name: 'Kø', checked: true})).toBeTruthy();
  expect(document.querySelector('#header-title')?.textContent).toBe('Kø');
  await user.click(screen.getByRole('button', {name: 'Tilbage'}));
  expect(document.querySelector('#header-title')?.textContent).toBe('Fortsæt');
  expect(find.getByRole('radio', {name: 'Lyt nu', checked: true})).toBeTruthy();
  expect(called('play_media')).toHaveLength(0);
});

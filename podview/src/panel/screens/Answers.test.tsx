import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {readAnswers} from '../../lib/ha/answers';
import {commands} from '../../lib/ha/commands';
import {addonAnswers, addonHistory, liveAnswerPush} from '../../lib/ha/fixtures/addon';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {useWallTalk} from '../wall-talk';
import {AnswerCard} from './AnswerCard';
import {svarRowTime, svarThreads, svarThreadTitle} from './svar-model';
import type {Answer} from '../../screens/answers/types';
import {answersState, combinedAnswers} from './Answers';
import {applyPush} from '../../lib/ha/answers';

let fake: FakeHass;

function mount() {
  // Only this test's fake feeds the transport (an earlier test's fake may still publish late effects).
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(
    <Providers>
      <Shell />
    </Providers>,
  );
}

const openSvar = () => {
  act(() => {
    useNav.getState().push('answers');
  });
};
// The answers are pushed from start; a resync (the page waking) subscribes again and gets the fake's new state.
const rereadOnWake = () => {
  act(() => {
    transport.resync();
  });
};
const reads = () => fake.calls.filter(call => call.service === 'answers_snapshot');
const subscriptions = () => fake.ws.filter(message => message.type === 'podvoice/answers_subscribe');
const pushAnswers = () => {
  act(() => {
    fake.pushAll('podvoice/answers_subscribe');
  });
};
const svar = () => screen.getByRole('region', {name: 'Svar', hidden: true});
// »Tidligere svar«'s rows, one per conversation.
const answerRows = () => [...svar().querySelectorAll<HTMLElement>('[data-answer-row]')];
const historyKey = () => screen.getByRole('button', {name: /^Se tidligere svar/});
const historyList = () => within(svar()).findByRole('region', {name: 'Tidligere svar'});
const showHistory = async () => {
  await userEvent.click(historyKey());
  return historyList();
};
const back = async () => {
  await userEvent.click(screen.getByRole('button', {name: 'Tilbage'}));
};
const openThread = async (name: RegExp) => {
  await userEvent.click(await within(svar()).findByRole('button', {name}));
};
const sessions = () => within(svar()).getByRole('group', {name: 'Samtaler'});
const visibleCard = () => {
  const active = svar().querySelector<HTMLElement>('article[data-answer-current="true"]');
  if (!active) throw new Error('missing current card');
  return active;
};
// happy-dom does not lay out the column. Simulate a 400px viewport and tall, uniform cards.
const scrollToTurn = (index: number) => {
  const list = svar().querySelector<HTMLElement>('[data-answer-session]');
  if (!list) throw new Error('missing stack');
  const cards = within(list).getAllByRole('article');
  cards.forEach((card, i) => { Object.defineProperty(card, 'offsetTop', {configurable: true, value: i * 500}); });
  Object.defineProperties(list, {
    clientHeight: {configurable: true, value: 400},
    scrollHeight: {configurable: true, value: cards.length * 500},
  });
  fireEvent.scroll(list, {target: {scrollTop: index * 500}});
};
const showNewest = async () => {
  const jump = await within(svar()).findByRole('button', {name: 'Vis nyeste svar · 1 nyt svar'});
  expect(jump.textContent).toBe('1 nyt svar');
  await userEvent.click(jump);
  await waitFor(() => { expect(svar().dataset.live).toBe('true'); });
  expect(within(svar()).queryByRole('button', {name: /Vis nyeste svar/})).toBeNull();
};

describe('Svar on the panel', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
  });

  it('subscribes once at start (the card is ready before Svar opens) and never polls a service', async () => {
    mount();
    await screen.findByRole('button', {name: /Timer/});
    await waitFor(() => {
      expect(subscriptions()).toHaveLength(1);
    });
    openSvar();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(subscriptions()).toHaveLength(1);
    expect(reads()).toHaveLength(0);
  });

  it('shows the saved answers pushed for the room’s PodVoice endpoint', async () => {
    mount();
    openSvar();
    const view = within(svar());
    expect(await view.findByText('2 svar')).toBeTruthy();
    expect(subscriptions()[0]).toEqual({type: 'podvoice/answers_subscribe', room: 'kokken'});
    expect(await screen.findByRole('heading', {level: 1, name: 'Tidligere svar'})).toBeTruthy();
    const rows = answerRows();
    expect(rows.map(row => row.querySelector('strong')?.textContent)).toEqual([
      'Hvor langt er der til Månen?', 'En rolig morgen',
    ]);
    for (const row of rows) expect(row.querySelector('time')?.textContent).toMatch(/^\d{2}\.\d{2}$/);
    expect(svar().querySelector('[data-answer-card]')).toBeNull();
    expect(view.queryByRole('searchbox')).toBeNull();
    fireEvent.scroll(await historyList(), {target: {scrollTop: 180}});
    await openThread(/Hvor langt er der til Månen/);
    expect(answerRows()).toHaveLength(0);
    await waitFor(() => {
      expect(svar().querySelector('[data-answer-card] h2')?.textContent).toBe(
        'Afstanden varierer, fordi Månens bane ikke er en perfekt cirkel.',
      );
    });
    // A sourced distance is still a fact card even though its text mentions a lunar orbit.
    expect(visibleCard().textContent).toContain('Hvor langt er der til Månen?');
    expect(visibleCard().textContent).toContain('384.400 km');
    expect(visibleCard().querySelector('[data-answer-art]')).toBeNull();
    await back();
    expect((await historyList()).scrollTop).toBe(180);
    expect(answerRows()).toHaveLength(rows.length);
    expect(useWallTalk.getState().phase).toBe('idle');
  });

  it('a row opens the other answer at once and sends nothing', async () => {
    const user = userEvent.setup();
    mount();
    openSvar();
    const view = within(svar());
    await user.click(await view.findByRole('button', {name: /En rolig morgen/}));
    await waitFor(() => {
      expect(svar().querySelector('[data-answer-card]')?.textContent).toContain('»En rolig morgen«');
    });
    expect(answerRows()).toHaveLength(0);
    // Only reads: the panel's snapshot/state reads, never a command.
    const reads = new RegExp(
      '^(answers_snapshot|timer_status|speaker_rooms|robot_panel_state|vehicle_panel_state|radio_state' +
        '|robot_cleaning_state|vehicle_history|recipes_snapshot|recipe_uploads|music_queue|music_picks|weather_place' +
        '|wall|photos|music_shelf|music_moods|music_recent|music_playlists|music_search|music_top_artists)$',
    );
    expect(fake.calls.filter(call => call.domain === 'podvoice' && !reads.test(call.service))).toEqual([]);
    expect(fake.calls.filter(call => call.domain !== 'podvoice' && call.domain !== 'weather')).toEqual([]);
  });

  it('a stopped add-on is said honestly and the rest of the panel is unaffected', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.state = 'unavailable';
    rereadOnWake();
    openSvar();
    const view = within(svar());
    expect(await view.findByText('Tidligere svar kunne ikke hentes')).toBeTruthy();
    expect(view.getByText(/PodVoice svarer ikke lige nu – prøv igen om et minut/)).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(await screen.findByRole('heading', {level: 1, name: 'Køkkenalrum'})).toBeTruthy();
    expect(screen.getByRole('button', {name: /^Lys, Tændt.*Natlys/})).toBeTruthy();
  });

  it('answers already shown stay when the add-on stops', async () => {
    mount();
    openSvar();
    const view = within(svar());
    expect(await view.findByText('2 svar')).toBeTruthy();
    addonAnswers.state = 'unavailable';
    pushAnswers();
    expect(answerRows()).toHaveLength(2);
    expect(queryClient.getQueriesData({queryKey: ['ha', 'read', 'answers']}).length).toBeGreaterThan(0);
  });

  it('the answer GPT-Live is giving shows at once, before it is saved, as the newest', async () => {
    mount();
    openSvar();
    const view = within(svar());
    expect(await view.findByText('2 svar')).toBeTruthy();
    addonAnswers.live = true;
    pushAnswers();
    expect(await view.findByText('3 svar')).toBeTruthy();
    expect(answerRows()).toHaveLength(3);
    expect(svar().querySelector('[data-answer-card]')).toBeNull();
    await showNewest();
    expect(svar().querySelector('[data-answer-card]')?.textContent).toContain('12 °C');
    expect(fake.calls.filter(call => call.domain === 'podvoice' && call.service === 'answers_snapshot')).toEqual([]);
  });

  it('»1 nyt svar« counts an answer that arrives while an older one is read, and jumps to it', async () => {
    const user = userEvent.setup();
    mount();
    openSvar();
    const view = within(svar());
    await user.click(await view.findByRole('button', {name: /En rolig morgen/}));
    addonAnswers.live = true;
    pushAnswers();
    await view.findByRole('button', {name: 'Vis nyeste svar · 1 nyt svar'});
    expect(svar().querySelector('[data-answer-card]')?.textContent).toContain('»En rolig morgen«');
    await showNewest();
    expect(svar().querySelector('[data-answer-card]')?.textContent).toContain('12 °C');
  });

  it('an integration without the subscription reads once, and says when the history is not available', async () => {
    mount();
    fake.subscribers.delete('podvoice/answers_subscribe');
    fake.handle('podvoice.answers_snapshot', () => {
      throw Object.assign(new Error('Service podvoice.answers_snapshot not found'), {code: 'not_found'});
    });
    rereadOnWake();
    openSvar();
    expect(await within(svar()).findByText('Tidligere svar er ikke tilgængelige')).toBeTruthy();
  });

  it('an empty history says what will appear', async () => {
    mount();
    addonAnswers.state = 'empty';
    rereadOnWake();
    openSvar();
    expect(await within(svar()).findByText('Ingen svar endnu')).toBeTruthy();
  });
});

describe('Svar on the canvas (A-SvarKort)', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
  });
  afterEach(() => {
    Object.assign(addonAnswers, {state: 'ready', live: false, followUp: false, forms: false, pending: false,
      session: false, saved: false});
  });
  const player = () => document.querySelector('aside[aria-label="Rummets musik"]');
  const key = historyKey;
  // The key's label as it reads now: a label still fading out (aria-hidden while it leaves) is not part of it.
  const keyLabel = () => {
    const copy = key().cloneNode(true) as HTMLElement;
    for (const leaving of copy.querySelectorAll('[aria-hidden="true"]')) leaving.remove();
    return copy.textContent;
  };
  const phase = (value: string, rooms: Record<string, string> = {kokken: value}) => {
    act(() => {
      fake.patch('sensor.podvoice_voice_phase', value, {rooms});
    });
  };

  it('expands one answer in place and preserves its step, reading position and history on return', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.forms = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const row = await view.findByRole('button', {name: /^Fold et papirfly/});
    await user.click(row);
    await user.click(view.getByRole('button', {name: 'Næste trin'}));
    const step = view.getByText('Trin 2 af 4');
    const card = step.closest('article');
    const list = card?.closest<HTMLElement>('[data-answer-session]');
    if (!list) throw new Error('missing stack');
    list.scrollTop = 90;
    const button = view.getByRole('button', {name: 'Fuld skærm'});
    expect(card?.querySelector('header button')).toBe(button);
    await user.click(button);
    expect(view.getByRole('button', {name: 'Vis mindre'})).toBe(button);
    expect(view.queryByRole('button', {name: /^Fold et papirfly/})).toBeNull();
    expect(view.getByText('Trin 2 af 4')).toBe(step);
    expect(card?.classList.contains('w-full')).toBe(true);
    expect(document.getElementById('open-talk')).toBeTruthy();
    expect(document.getElementById('mini-player')).toBeTruthy();
    expect(list.scrollTop).toBe(0);
    await user.click(button);
    expect(list.scrollTop).toBe(90);
    expect(within(sessions()).getByRole('button', {name: /Fold et papirfly/})).toBeTruthy();
    expect(document.getElementById('open-talk')).toBeTruthy();
    expect(view.getByText('Trin 2 af 4')).toBe(step);
    expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home', 'answers']);
  });

  it('lists conversations once and shows the whole selected thread oldest first', async () => {
    mount();
    addonAnswers.session = true;
    rereadOnWake();
    openSvar();
    const history = await historyList();
    expect(within(history).getByText('3 svar')).toBeTruthy();
    await openThread(/Skal jeg tage en jakke med/);
    const list = sessions();
    const feed = within(list);
    expect(feed.getAllByRole('button')).toHaveLength(3);
    expect(feed.getByRole('button', {current: true}).textContent).toContain('3 svar');
    expect(feed.queryByText(/Hvad spiller der/)).toBeNull();
    const cards = within(svar()).getAllByRole('article');
    expect(cards.map(card => card.dataset.answerFamily)).toEqual(['concise', 'fact-card', 'sourced-image']);
    const weather = cards[1];
    if (!weather) throw new Error('missing weather card');
    await userEvent.click(within(weather).getByRole('button', {name: 'Fuld skærm'}));
    expect(within(svar()).getAllByRole('article')).toEqual([weather]);
    expect(within(svar()).queryByText(/Næste spørgsmål|Forrige spørgsmål/)).toBeNull();
    await back();
    expect(visibleCard()).toBe(weather);
    expect(within(svar()).getAllByRole('article')).toEqual(cards);
    list.scrollTop = 34;
    await userEvent.click(feed.getByRole('button', {name: /Månen/}));
    expect(sessions()).toBe(list);
    expect(list.scrollTop).toBe(34);
    expect(visibleCard().textContent).toContain('Månen');
    await userEvent.click(feed.getByRole('button', {name: /Skal jeg tage/}));
    expect(visibleCard().dataset.answerFamily).toBe('concise');
    await back();
    await historyList();
  });

  it('parks the sessions while Chad is open and returns to the same turn and scroll positions', async () => {
    mount();
    addonAnswers.session = true;
    rereadOnWake();
    openSvar();
    await openThread(/Skal jeg tage en jakke med/);
    scrollToTurn(1);
    const feed = sessions();
    const card = visibleCard();
    const list = card.closest<HTMLElement>('[data-answer-session]');
    if (!list) throw new Error('missing stack');
    feed.scrollTop = 42;
    list.scrollTop = 120;
    try {
      act(() => { useWallTalk.setState({phase: 'speaking'}); });
      expect(within(svar()).queryByRole('group', {name: 'Samtaler'})).toBeNull();
      expect(feed.closest('[inert]')).toBeTruthy();
      expect(visibleCard()).toBe(card);
      expect(list.scrollTop).toBe(120);
    } finally {
      act(() => { useWallTalk.setState({phase: 'idle'}); });
    }
    expect(sessions()).toBe(feed);
    expect(feed.scrollTop).toBe(42);
    expect(visibleCard()).toBe(card);
    expect(list.scrollTop).toBe(120);
  });

  it('focuses an older card in the thread and returns to history from the expanded view', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.session = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    await openThread(/Skal jeg tage en jakke med/);
    scrollToTurn(1);
    const weather = await view.findByRole('button', {name: 'Se vejret'});
    const card = weather.closest('article');
    if (!card) throw new Error('missing weather answer');
    await user.click(within(card).getByRole('button', {name: 'Fuld skærm'}));
    expect(view.getAllByRole('article')).toEqual([card]);
    expect(view.queryByRole('button', {name: 'Åbn afspiller'})).toBeNull();
    await back();
    expect(visibleCard()).toBe(card);
    expect(within(card).getByRole('button', {name: 'Fuld skærm'})).toBeTruthy();
    await back();
    await historyList();
    expect(view.queryByRole('article')).toBeNull();
    await openThread(/Skal jeg tage en jakke med/);
    expect(view.getAllByRole('article', {hidden: true})).toHaveLength(3);
    expect(visibleCard().getAttribute('data-answer-family')).toBe('concise');
    await showHistory();
    expect(await screen.findByRole('heading', {level: 1, name: 'Tidligere svar'})).toBeTruthy();
    await back();
    expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home']);
  });

  it('keeps the live card during talk, through full width and after Chad returns its column', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.live = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    await openThread(/Svar fra PodVoice|Observeret svar/);
    const expand = await view.findByRole('button', {name: 'Fuld skærm'});
    const card = expand.closest('article');
    try {
      act(() => { useWallTalk.setState({phase: 'speaking'}); });
      expect(await screen.findByRole('complementary', {name: 'Chad'})).toBeTruthy();
      expect(view.queryByRole('heading', {name: 'Tidligere svar'})).toBeNull();
      addonAnswers.pending = true;
      pushAnswers();
      await waitFor(() => { expect(svar().dataset.live).toBe('true'); });
      expect(view.getByRole('button', {name: 'Fuld skærm'})).toBe(expand);
      await user.click(expand);
      expect(document.getElementById('open-talk')).toBeTruthy();
      await user.click(view.getByRole('button', {name: 'Vis med Chad'}));
      expect(await screen.findByRole('complementary', {name: 'Chad'})).toBeTruthy();
    } finally {
      act(() => { useWallTalk.setState({phase: 'idle'}); });
    }
    expect(answerRows()).toHaveLength(0);
    expect(view.getByRole('button', {name: 'Fuld skærm'}).closest('article')).toBe(card);
    expect(document.getElementById('open-talk')).toBeTruthy();
  });

  it('moves Chad and music to the navbar for detail only, leaving history unchanged', async () => {
    mount();
    openSvar();
    const check = () => {
      expect(screen.getByRole('complementary', {name: 'Chad'})).toBeTruthy();
      expect(document.getElementById('panel-mini-player')).toBeTruthy();
      expect(document.getElementById('mini-player')).toBeNull();
      expect(player()).toBeNull();
    };
    await historyList();
    check();
    await openThread(/En rolig morgen/);
    expect(document.getElementById('open-talk')).toBeTruthy();
    expect(document.getElementById('mini-player')).toBeTruthy();
    expect(sessions()).toBeTruthy();
    await back();
    await historyList();
    await back();
    await waitFor(() => { expect(player()?.getAttribute('aria-hidden')).toBeNull(); });
    addonAnswers.state = 'empty';
    rereadOnWake();
    openSvar();
    expect(await within(svar()).findByText('Ingen svar endnu')).toBeTruthy();
    check();
  });

  it('keeps a follow-up on its own card but the whole conversation in one history row', async () => {
    mount();
    addonAnswers.followUp = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const row = await view.findByRole('button', {name: /Hvor langt er der til Månen/});
    expect(answerRows()).toHaveLength(2);
    expect(row.textContent).toContain('2 svar');
    await userEvent.click(row);
    expect(view.getAllByRole('article', {hidden: true})).toHaveLength(2);
    const context = () => useNav.getState().stack.at(-1)?.answer?.context;
    expect(context()).toMatchObject({receiptId: 'c'.repeat(32), sessionId: 'session-moon'});
    const first = visibleCard();
    expect(first.querySelector('h2')?.textContent).toBe(
      'Afstanden varierer, fordi Månens bane ikke er en perfekt cirkel.',
    );
    expect(first.textContent).toContain('Hvor langt er der til Månen?');
    scrollToTurn(1);
    expect(context()).toMatchObject({receiptId: 'f'.repeat(32), sessionId: 'session-moon'});
    expect(visibleCard().textContent).toContain('Lyset fra Månen er lidt over et sekund om at nå Jorden.');
    scrollToTurn(0);
    expect(visibleCard()).toBe(first);
    expect(context()?.receiptId).toBe('c'.repeat(32));
    await showHistory();
    expect(context()).toBeUndefined();
    expect(answerRows()).toHaveLength(2);
    await openThread(/Hvor langt er der til Månen/);
    expect(context()?.receiptId).toBe('c'.repeat(32));
    scrollToTurn(1);
    expect(visibleCard().textContent).toContain('Lyset fra Månen');
  });

  // The owner's check (27 Nov): several visual answers in one session each keep their own visual.
  it.each([
    [12, 'I dag', '11.59'],
    [0, 'I går', '23.59'],
  ] as const)('a session of three answers visits each distinct card in order at %i:00', async (hour, day, time) => {
    // Svar uses the display’s local date. The newest answer is exactly one minute old.
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(new Date(2026, 11, 17, hour));
    mount();
    addonAnswers.session = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const group = await view.findByRole('region', {name: day});
    const row = within(group).getByRole('button', {name: /Skal jeg tage en jakke med/});
    expect(row.textContent).toContain('3 svar');
    expect(row.querySelector('time')?.textContent).toBe(time);
    await userEvent.click(row);
    expect(svar().querySelector('[data-answer-session]')?.getAttribute('data-pv-scroll')).toBe('y');
    expect(view.getAllByRole('article', {hidden: true})).toHaveLength(3);
    const first = visibleCard();
    expect(first.getAttribute('data-answer-family')).toBe('concise');
    expect(within(first).getByRole('heading', {level: 2}).textContent)
      .toBe('En let jakke er en god idé. Det er 15° nu og bliver køligere i aften.');
    scrollToTurn(1);
    const weather = visibleCard();
    expect(weather.getAttribute('data-answer-family')).toBe('fact-card');
    expect(within(weather).getByText('Temperatur')).toBeTruthy();
    expect(within(weather).getByRole('button', {name: 'Se vejret'})).toBeTruthy();
    scrollToTurn(2);
    const music = visibleCard();
    expect(music.getAttribute('data-answer-family')).toBe('sourced-image');
    expect(within(music).getByText('Omslag · Spotify')).toBeTruthy();
    expect(within(music).getByRole('button', {name: 'Åbn afspiller'})).toBeTruthy();
    expect(svar().querySelector('[data-follow-up]')).toBeNull();
    scrollToTurn(1);
    expect(visibleCard()).toBe(weather);
    scrollToTurn(0);
    expect(visibleCard()).toBe(first);
    await showHistory();
    await openThread(/Hvor langt er der til Månen/);
    expect(view.getAllByRole('article', {hidden: true})).toHaveLength(1);
    expect(visibleCard().getAttribute('data-answer-family')).toBe('fact-card');
  });

  it('shows pending inline while browsing, then opens the completed answer on request', async () => {
    mount();
    openSvar();
    const view = within(svar());
    const list = await historyList();
    addonAnswers.pending = true;
    pushAnswers();
    expect(await view.findByText('Svarer…')).toBeTruthy();
    expect(await historyList()).toBe(list);
    expect(answerRows()).toHaveLength(2);
    addonAnswers.pending = false;
    addonAnswers.live = true;
    pushAnswers();
    await waitFor(() => { expect(view.queryByText('Svarer…')).toBeNull(); });
    expect(answerRows()).toHaveLength(3);
    await showNewest();
    expect(visibleCard().getAttribute('data-answer-family')).toBe('fact-card');
  });

  it('keeps the live receipt in place as it becomes a saved answer, without duplicating its history row', async () => {
    mount();
    openSvar();
    await historyList();
    addonAnswers.live = true;
    pushAnswers();
    await showNewest();
    const card = visibleCard();
    const id = card.dataset.answerId;
    expect(card.textContent).toContain('12 °C');
    addonAnswers.live = false;
    addonAnswers.saved = true;
    pushAnswers();
    await waitFor(() => { expect(svar().dataset.live).not.toBe('true'); });
    expect(visibleCard().dataset.answerId).toBe(id);
    expect(visibleCard()).toBe(card);
    expect(visibleCard().textContent).toContain('Hvor varmt er det ude?');
    await showHistory();
    expect(answerRows()).toHaveLength(3);
    const row = answerRows()[0];
    expect(row?.textContent).toContain('Hvor varmt er det ude?');
    expect(row?.querySelector('time')?.textContent).toMatch(/^\d{2}\.\d{2}$/);
    addonAnswers.saved = false;
  });

  it('the Svar key shows the add-on’s voice phase for this room (Kit-SvarKnap)', async () => {
    mount();
    await screen.findByRole('button', {name: /Timer/});
    expect(key().getAttribute('data-svar-state')).toBe('hvile');
    const cases: [string, string, string][] = [
      ['listening', 'lytter', 'Lytter…'], ['thinking', 'taenker', 'Tænker…'], ['answering', 'svarer', 'Svarer…'],
      ['followup', 'lytter', 'Lytter…'], ['error', 'fejl', 'Svar kom ikke'], ['offline', 'hvile', 'Svar'],
      ['rest', 'hvile', 'Svar'],
    ];
    for (const [value, state, label] of cases) {
      phase(value);
      await waitFor(() => {
        expect(key().getAttribute('data-svar-state')).toBe(state);
      });
      expect(keyLabel()).toBe(label);
      if (value === 'offline') {
        expect(key().querySelector('[data-svar-footnote], [data-svar-dot]')).toBeNull();
        expect(key().getAttribute('aria-label')).toBe('Se tidligere svar');
      }
    }
    // Another room's conversation does not light this room's key.
    phase('answering', {kokken: 'rest', stue: 'answering'});
    await waitFor(() => {
      expect(key().getAttribute('data-svar-state')).toBe('hvile');
    });
  });

  it('without the link the Svar key says »Forbinder …«, and its phase comes back with the link', async () => {
    mount();
    await screen.findByRole('button', {name: /Timer/});
    phase('answering');
    await waitFor(() => {
      expect(key().getAttribute('data-svar-state')).toBe('svarer');
    });
    act(() => {
      fake.setConnected(false);
    });
    // G7 #5: the sensor's last phase is not what is true now; the link is.
    expect(key().getAttribute('data-svar-state')).toBe('offline');
    expect(keyLabel()).toBe('Forbinder til Home Assistant …');
    act(() => {
      fake.setConnected(true);
    });
    await waitFor(() => {
      expect(key().getAttribute('data-svar-state')).toBe('svarer');
    });
  });

  it('a failed answer says so on the newest card while the phase is error', async () => {
    mount();
    openSvar();
    const view = within(svar());
    await view.findByText('2 svar');
    await openThread(/Hvor langt er der til Månen/);
    phase('error');
    expect(await view.findByText('Svaret kom ikke frem')).toBeTruthy();
    phase('listening');
    await waitFor(() => {
      expect(view.queryByText('Svaret kom ikke frem')).toBeNull();
    });
  });

  it('a new answer behind an open sheet waits, then opens Svar when the sheet closes; the key never gets a dot',
    async () => {
      const user = userEvent.setup();
      mount();
      await screen.findByRole('button', {name: /Timer/});
      await waitFor(() => {
        expect(subscriptions()).toHaveLength(1);
      });
      expect(key().getAttribute('data-svar-state')).toBe('hvile');
      // Skærm og enhed is open: a voice answer never pulls a sheet away (svar-present.tsx).
      await user.click(screen.getByRole('button', {name: /Skærm og enhed$/}));
      await screen.findByRole('dialog', {name: 'Skærm og enhed'});
      addonAnswers.live = true;
      pushAnswers();
      await new Promise(resolve => setTimeout(resolve, 1200));
      expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home']);
      // Owner 2 Dec: no unread state, no dot.
      expect(key().getAttribute('data-svar-state')).toBe('hvile');
      expect(key().querySelector('[data-svar-dot]')).toBeNull();
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByRole('dialog', {name: 'Skærm og enhed'})).toBeNull();
      });
      await waitFor(() => {
        expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home', 'answers']);
      }, {timeout: 3000});
      expect(key().querySelector('[data-svar-dot]')).toBeNull();
      expect(key().getAttribute('aria-label')).toBe('Se tidligere svar');
    });

  it('keeps local ticks when returning to the same checklist and forgets them when the answer leaves', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.forms = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const checklist = () => view.findByRole('button', {name: /^Klar til at lave et kort/});
    const row = (name: string) => view.getByRole('button', {name});
    await user.click(await checklist());
    await user.click(row('Papir'));
    await user.click(row('Lim'));
    await showHistory();
    await openThread(/^Fold et papirfly/);
    expect(view.queryByRole('button', {name: 'Papir'})).toBeNull();
    await showHistory();
    await user.click(await checklist());
    expect(row('Papir').getAttribute('aria-pressed')).toBe('false');
    expect(row('Lim').getAttribute('aria-pressed')).toBe('true');

    await showHistory();
    addonAnswers.forms = false;
    pushAnswers();
    await waitFor(() => {
      expect(answerRows()).toHaveLength(2);
    });
    addonAnswers.forms = true;
    pushAnswers();
    await user.click(await checklist());
    expect(row('Papir').getAttribute('aria-pressed')).toBe('true');
    expect(row('Lim').getAttribute('aria-pressed')).toBe('false');
  });

  it('every answer form opens on its own card with its own media', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.forms = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const expect_ = {
      'El Clásico': ['sport-result', 'Real Madrid'], 'En pause ved vandet': ['sourced-image', 'Farverne i himlen'],
      'Gear ændrer, hvor let du træder.': ['simple-diagram', 'Kæden forbinder'],
      'Fold et papirfly': ['steps', 'Trin 1 af 4'], 'Klar til at lave et kort?': ['checklist', 'Lim'],
      'Skal jeg tage en jakke med?': ['concise', 'En let jakke'],
    } as const;
    for (const [title, [family, text]] of Object.entries(expect_)) {
      await user.click(await view.findByRole('button', {name: new RegExp(`^${title.replace('?', '\\?')} `)}));
      await waitFor(() => {
        expect(svar().querySelector('[data-answer-card]')?.getAttribute('data-answer-family')).toBe(family);
      });
      expect(svar().querySelector('[data-answer-card]')?.textContent).toContain(text);
      await showHistory();
    }
    const pauses = () => view.getAllByRole('button', {name: /^En pause uden skærm /});
    const families = [];
    for (const index of pauses().keys()) {
      const row = pauses()[index];
      if (!row) throw Error('missing pause row');
      await user.click(row);
      families.push(svar().querySelector('[data-answer-card]')?.getAttribute('data-answer-family'));
      await showHistory();
    }
    expect(families.sort()).toEqual(['chart', 'choices', 'comparison']);
  });
});

describe('Svar: reading the add-on history', () => {
  it('a push without the history keeps the saved answers; a live answer saved meanwhile is shown once', () => {
    addonAnswers.state = 'ready';
    addonAnswers.live = false;
    const first = applyPush(undefined, liveAnswerPush() as never);
    expect(first.ok && first.answers).toHaveLength(2);
    addonAnswers.live = true;
    const push = {...(liveAnswerPush() as object), history: null};
    const second = applyPush(first, push as never);
    expect(second.ok && [second.answers.length, second.live?.length]).toEqual([2, 1]);
    addonAnswers.live = false;
    if (second.ok) expect(combinedAnswers(second.answers, second.answers.slice(0, 1))).toHaveLength(2);
    expect(applyPush(second, {ok: false, error: 'addon_unavailable'})).toBe(second);
  });

  it('a live answer stands without the saved ones when those could not be read, and says they are missing', () => {
    addonAnswers.state = 'ready';
    addonAnswers.live = true;
    const push = {...(liveAnswerPush() as object), history: null};
    const alone = applyPush(undefined, push as never);
    expect(alone.ok && [alone.answers.length, alone.live?.length, alone.missing]).toEqual([0, 1, 'unreadable']);
    // Without a read there is still nothing to keep; the history that comes later is whole again.
    expect(applyPush(alone, push as never)).toHaveProperty('missing', 'unreadable');
    const whole = applyPush(alone, liveAnswerPush() as never);
    addonAnswers.live = false;
    expect(whole.ok && [whole.answers.length, whole.missing]).toEqual([2, undefined]);
  });

  it('validates every saved answer with the wall page’s owner model', () => {
    const history = addonHistory();
    const read = readAnswers({ok: true, history});
    expect(read.ok && read.answers.map(answer => [answer.kind, answer.historical])).toEqual([
      ['fact-card', true],
      ['answer-timeline', true],
    ]);
    const tampered = {...history, receiptIds: [...history.receiptIds].reverse()};
    expect(readAnswers({ok: true, history: tampered})).toEqual({ok: false, error: 'unreadable'});
    expect(readAnswers({ok: false, error: 'addon_unavailable'})).toEqual({ok: false, error: 'addon_unavailable'});
  });

  it('a spoken-only answer is a plain text card: the answer, and the question as asked under it', () => {
    // A plain concise row (the shape a summarizer card can take) renders as an answer card.
    const receiptId = 'a1'.repeat(16);
    const row = {receiptId, family: 'concise', title: 'Hvad er klokken?', observedAt: Math.floor(Date.now() / 1000) - 60,
      content: {summary: 'Den er kvart over tolv.', sources: [{id: `source:${receiptId}`, kind: 'owner_receipt',
        receiptId, label: 'Samtale med PodVoice', scope: 'conversation_answer'}]},
      provenance: {kind: 'ai_explanation'}, sessionId: 'r0:1'};
    const history = {schema: 'podview.answer-history.v1' as const, roomId: 'kokken', bootId: 'boot', revision: 1,
      removalRevision: 0, receiptIds: [receiptId], items: [row]};
    const read = readAnswers({ok: true, history});
    if (!read.ok) throw Error(read.error);
    expect(read.answers.map(answer => [answer.kind, answer.historical, answer.sessionId])).toEqual([
      ['concise', true, 'r0:1'],
    ]);
    const answer = read.answers[0];
    if (!answer) throw Error('no answer');
    render(<AnswerCard connected answer={answer} />);
    expect(screen.getByText('Den er kvart over tolv.')).toBeTruthy();
    expect(screen.getByText(/Hvad er klokken\?/)).toBeTruthy();
  });

  it('states follow the wall page’s history copy', () => {
    const base = {connected: true, loading: false, failure: null, error: null, retained: false, empty: false};
    expect(answersState({...base, connected: false})?.title).toBe('Forbindelsen mangler');
    expect(answersState({...base, loading: true})?.title).toBe('Henter tidligere svar…');
    expect(answersState({...base, error: 'unknown_room'})?.title).toBe('Tidligere svar er ikke tilgængelige');
    expect(answersState({...base, failure: 'unknown'})?.detail).toBe(
      'Historikken opdateres, når forbindelsen er tilbage.',
    );
    expect(answersState(base)).toBeNull();
  });
});

describe('»Tidligere svar« rows (svar-model)', () => {
  const now = new Date(2026, 10, 30, 16, 24);
  const at = (...parts: [number, number, number, number, number]) => new Date(...parts).getTime() / 1000;

  it('a row says when: »I dag 14.05«, »I går«, else the date (with the year only when not this year)', () => {
    expect(svarRowTime(at(2026, 10, 30, 14, 5), now)).toBe('I dag 14.05');
    expect(svarRowTime(at(2026, 10, 29, 23, 50), now)).toBe('I går');
    expect(svarRowTime(at(2026, 10, 12, 9, 0), now)).toBe('12. nov.');
    expect(svarRowTime(at(2025, 11, 24, 9, 0), now)).toBe('24. dec. 2025');
    expect(svarRowTime(Number.NaN, now)).toBe('');
  });

  it('a conversation is named by its first answer’s own title, else its summary', () => {
    const answer = (id: string, observedAt: number, title: string, summary = '') =>
      ({id, kind: 'fact-card', title, observedAt, sessionId: 's', content: {summary}}) as unknown as Answer;
    const [thread] = svarThreads([answer('b', 20, 'Hvor lang tid tager lyset?'),
      answer('a', 10, 'Hvor langt er der til Månen?')]);
    expect(thread && svarThreadTitle(thread)).toBe('Hvor langt er der til Månen?');
    const [untitled] = svarThreads([answer('c', 30, ' ', 'Det er 15° nu.')]);
    expect(untitled && svarThreadTitle(untitled)).toBe('Det er 15° nu.');
  });
});

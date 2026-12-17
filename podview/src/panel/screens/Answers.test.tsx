import {act, render, screen, waitFor, within} from '@testing-library/react';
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
import {Shell, usePlayerOptOut} from '../Shell';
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
// A row's time for an answer `offset` seconds from now (the fixture's times): »I dag 16.14«.
const today = (offset: number) => svarRowTime(Math.floor(Date.now() / 1000) + offset);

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
    expect(view.getByRole('heading', {level: 2, name: 'Tidligere svar'})).toBeTruthy();
    // One line per conversation (owner, 30 Nov): its title and when it answered; no preview, no family label.
    const rows = answerRows();
    expect(rows.map(row => row.textContent)).toEqual([
      `Hvor langt er der til Månen?${today(-600)}`,
      `En rolig morgen${today(-1200)}`,
    ]);
    expect(rows[0]?.getAttribute('aria-current')).toBe('true');
    // The card (A-SvarKort) draws the newest answer: its conclusion as the title, what was asked under it.
    await waitFor(() => {
      expect(svar().querySelector('[data-answer-card] h2')?.textContent)
        .toBe('Afstanden varierer, fordi Månens bane ikke er en perfekt cirkel.');
    });
    expect(svar().querySelector('[data-answer-card]')?.textContent).toContain('»Hvor langt er der til Månen?«');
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
    expect(view.getByRole('button', {name: /En rolig morgen/}).getAttribute('aria-current')).toBe('true');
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
    const rows = answerRows();
    expect(rows[0]?.getAttribute('data-live')).toBe('true');
    expect(rows[0]?.getAttribute('aria-current')).toBe('true');
    // Reading the newest, the new answer takes its place: no »nye svar« key.
    expect(view.queryByRole('button', {name: /Vis nyeste svar/})).toBeNull();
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
    const newer = await view.findByRole('button', {name: 'Vis nyeste svar · 1 nyt svar'});
    expect(newer.textContent).toBe('1 nyt svar');
    expect(view.getByRole('button', {name: /En rolig morgen/}).getAttribute('aria-current')).toBe('true');
    await user.click(newer);
    await waitFor(() => {
      expect(answerRows()[0]?.getAttribute('aria-current')).toBe('true');
    });
    expect(view.queryByRole('button', {name: /Vis nyeste svar/})).toBeNull();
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
      session: false});
  });
  const player = () => document.querySelector('aside[aria-label="Rummets musik"]');
  const key = () => screen.getByRole('button', {name: /^Se tidligere svar/});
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
    expect(list.scrollTop).toBe(0);
    await user.click(button);
    expect(list.scrollTop).toBe(90);
    expect(view.getByRole('button', {name: /^Fold et papirfly/})).toBe(row);
    expect(view.getByText('Trin 2 af 4')).toBe(step);
    expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home', 'answers']);
  });

  it('focuses an older card in the same thread, and back closes Svar without a second navigation step', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.session = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const weather = await view.findByRole('button', {name: 'Se vejret'});
    const card = weather.closest('article');
    if (!card) throw new Error('missing weather answer');
    await user.click(within(card).getByRole('button', {name: 'Fuld skærm'}));
    expect(view.getAllByRole('article')).toEqual([card]);
    expect(view.queryByRole('button', {name: 'Åbn afspiller'})).toBeNull();
    act(() => { useNav.getState().back(); });
    expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home']);
    openSvar();
    expect(view.getAllByRole('article')).toHaveLength(3);
    expect(view.getByRole('heading', {name: 'Tidligere svar'})).toBeTruthy();
  });

  it('keeps the live card during talk, through full width and after Chad returns its column', async () => {
    const user = userEvent.setup();
    mount();
    addonAnswers.live = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const expand = await view.findByRole('button', {name: 'Fuld skærm'});
    const card = expand.closest('article');
    try {
      act(() => { useWallTalk.setState({phase: 'speaking'}); });
      expect(usePlayerOptOut.getState().screens.answers).toBe(false);
      expect(view.queryByRole('heading', {name: 'Tidligere svar'})).toBeNull();
      addonAnswers.pending = true;
      pushAnswers();
      await waitFor(() => { expect(answerRows()[0]?.getAttribute('data-live')).toBe('true'); });
      expect(view.getByRole('button', {name: 'Fuld skærm'})).toBe(expand);
      await user.click(expand);
      expect(usePlayerOptOut.getState().screens.answers).toBe(true);
      await user.click(view.getByRole('button', {name: 'Vis med Chad'}));
      expect(usePlayerOptOut.getState().screens.answers).toBe(false);
    } finally {
      act(() => { useWallTalk.setState({phase: 'idle'}); });
    }
    expect(view.getByRole('heading', {name: 'Tidligere svar'})).toBeTruthy();
    expect(view.getByRole('button', {name: 'Fuld skærm'}).closest('article')).toBe(card);
    expect(usePlayerOptOut.getState().screens.answers).toBe(true);
  });

  it('»I dag« takes the player’s column (the player steps aside); with no answers the player stays', async () => {
    mount();
    openSvar();
    await within(svar()).findByText('2 svar');
    await waitFor(() => {
      expect(player()?.getAttribute('aria-hidden')).toBe('true');
    });
    act(() => {
      useNav.getState().back();
    });
    await waitFor(() => {
      expect(player()?.getAttribute('aria-hidden')).toBeNull();
    });
    addonAnswers.state = 'empty';
    rereadOnWake();
    openSvar();
    expect(await within(svar()).findByText('Ingen svar endnu')).toBeTruthy();
    expect(player()?.getAttribute('aria-hidden')).toBeNull();
  });

  it('a follow-up is a card of its own in the session’s stack, newest on top, and one row in »I dag«', async () => {
    mount();
    addonAnswers.followUp = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    await waitFor(() => {
      expect(svar().querySelector('[data-answer-session]')?.getAttribute('data-answer-session')).toBe('2');
    });
    const titles = [...svar().querySelectorAll('[data-answer-card] h2')].map(node => node.textContent);
    expect(titles).toEqual(['Lyset fra Månen er lidt over et sekund om at nå Jorden.',
      'Afstanden varierer, fordi Månens bane ikke er en perfekt cirkel.']);
    // The conversation is one row, named by its first question, »· 2« for its two answers.
    expect(answerRows()).toHaveLength(2);
    expect(view.getByRole('button', {name: `Hvor langt er der til Månen? · 2 svar · ${today(-480)}`}).textContent)
      .toBe(`Hvor langt er der til Månen?· 2${today(-480)}`);
  });

  // The owner's check (27 Nov): several visual answers in one session each keep their own visual.
  it.each([
    [12, 'I dag 11.59'],
    [0, 'I går'],
  ] as const)('a session of three answers stacks three whole cards, newest first at %i:00', async (hour, expected) => {
    // Svar uses the display’s local date. The newest answer is exactly one minute old.
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(new Date(2026, 11, 17, hour));
    mount();
    addonAnswers.session = true;
    rereadOnWake();
    openSvar();
    const view = within(svar());
    const row = await view.findByRole('button', {name: `Skal jeg tage en jakke med? · 3 svar · ${expected}`});
    expect(row.getAttribute('aria-current')).toBe('true');
    const stack = svar().querySelector('[data-answer-session]');
    expect(stack?.getAttribute('data-answer-session')).toBe('3');
    expect(stack?.getAttribute('data-pv-scroll')).toBe('y');
    const cards = [...(stack?.querySelectorAll('[data-answer-card]') ?? [])];
    expect(cards.map(card => card.getAttribute('data-answer-family')))
      .toEqual(['sourced-image', 'fact-card', 'concise']);
    // Each card draws its own answer: the cover's caption and »Åbn afspiller«, the measurement and »Se vejret«, the
    // text answer as its title; none of them is folded into another card's text.
    const [music, weather, text] = cards.map(card => within(card as HTMLElement));
    expect(music?.getByText('Omslag · Spotify')).toBeTruthy();
    expect(music?.getByRole('button', {name: 'Åbn afspiller'})).toBeTruthy();
    expect(weather?.getByText('Temperatur')).toBeTruthy();
    expect(weather?.getByRole('button', {name: 'Se vejret'})).toBeTruthy();
    expect(text?.getByRole('heading', {level: 2}).textContent)
      .toBe('En let jakke er en god idé. Det er 15° nu og bliver køligere i aften.');
    expect(svar().querySelector('[data-follow-up]')).toBeNull();
    // A row opens its own answer: the moon answer replaces the stack, and the session's row is no longer current.
    await userEvent.click(view.getByRole('button', {name: /Hvor langt er der til Månen/}));
    await waitFor(() => {
      expect(svar().querySelector('[data-answer-session]')?.getAttribute('data-answer-session')).toBe('1');
    });
    expect(svar().querySelector('[data-answer-card]')?.getAttribute('data-answer-family')).toBe('fact-card');
    expect(row.getAttribute('aria-current')).toBeNull();
  });

  it('while the add-on builds a visual answer the card waits as »bygges«, then the answer fills it', async () => {
    mount();
    openSvar();
    const view = within(svar());
    await view.findByText('2 svar');
    addonAnswers.pending = true;
    pushAnswers();
    expect(await view.findByRole('status', {name: 'Svaret bygges'})).toBeTruthy();
    addonAnswers.pending = false;
    addonAnswers.live = true;
    pushAnswers();
    await waitFor(() => {
      expect(view.queryByRole('status', {name: 'Svaret bygges'})).toBeNull();
    });
    expect(svar().querySelector('[data-answer-card]')?.getAttribute('data-answer-family')).toBe('fact-card');
  });

  it('the conversation being answered stands live on top of the list and becomes its normal row in place', async () => {
    mount();
    openSvar();
    const view = within(svar());
    await view.findByText('2 svar');
    addonAnswers.pending = true;
    pushAnswers();
    await waitFor(() => {
      expect(answerRows()[0]?.getAttribute('data-live')).toBe('true');
    });
    const row = answerRows()[0];
    if (!row) throw Error('no live row');
    // The live row on top: »Svarer…« with »Nu« and the kit's pending dots at the time's place.
    expect(row.textContent).toContain('Svarer…');
    expect(row.querySelector('[data-answer-live]')?.textContent).toBe('Nu');
    expect(row.querySelector('[data-answer-live] i')).toBeTruthy();
    expect(row.querySelector('time')).toBeNull();
    expect(row.getAttribute('aria-label')).toMatch(/· Nu$/);
    expect(answerRows()).toHaveLength(3);
    // The answer arrives: the same row, now with the answer's own title, still live.
    addonAnswers.pending = false;
    addonAnswers.live = true;
    pushAnswers();
    await waitFor(() => {
      expect(answerRows()[0]?.textContent).toBe('Svar fra PodVoiceNu');
    });
    expect(answerRows()[0]).toBe(row);
    expect(row.getAttribute('data-live')).toBe('true');
    // The answer is done and saved: the same element becomes a normal row with its time.
    addonAnswers.live = false;
    addonAnswers.saved = true;
    pushAnswers();
    await waitFor(() => {
      expect(row.getAttribute('data-live')).toBeNull();
    });
    expect(answerRows()[0]).toBe(row);
    expect(row.querySelector('[data-answer-live]')).toBeNull();
    expect(row.querySelector('time')?.textContent).toMatch(/^I dag /);
    expect(row.textContent).toContain('Hvor varmt er det ude?');
    expect(answerRows()).toHaveLength(3);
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
    }
    // Owner 6 Dec: the room's Voice PE offline is the resting key as ever plus a footnote badge, said to VoiceOver.
    phase('offline');
    await waitFor(() => {
      expect(key().querySelector('[data-svar-footnote="voice-offline"]')).toBeTruthy();
    });
    expect(key().querySelector('[data-svar-dot]')).toBeNull();
    expect(key().getAttribute('aria-label')).toMatch(/^Se tidligere svar · Voice PE (i .+ )?er offline$/);
    phase('rest');
    await waitFor(() => {
      expect(key().querySelector('[data-svar-footnote]')).toBeNull();
    });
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
    await user.click(view.getByRole('button', {name: /^Fold et papirfly/}));
    expect(view.queryByRole('button', {name: 'Papir'})).toBeNull();
    await user.click(await checklist());
    expect(row('Papir').getAttribute('aria-pressed')).toBe('false');
    expect(row('Lim').getAttribute('aria-pressed')).toBe('true');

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
      await user.click(await view.findByRole('button', {name: new RegExp(`^${title.replace('?', '\\?')} · `)}));
      await waitFor(() => {
        expect(svar().querySelector('[data-answer-card]')?.getAttribute('data-answer-family')).toBe(family);
      });
      expect(svar().querySelector('[data-answer-card]')?.textContent).toContain(text);
    }
    const pauses = view.getAllByRole('button', {name: /^En pause uden skærm · /});
    const families = [];
    for (const row of pauses) {
      await user.click(row);
      families.push(svar().querySelector('[data-answer-card]')?.getAttribute('data-answer-family'));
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

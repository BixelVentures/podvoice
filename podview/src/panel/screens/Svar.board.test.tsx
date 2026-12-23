// »Nye svar«: the owner's switch, the picture that is one answer, its keys, and how long it stays. The other test files
// for Svar run with the switch off and are the proof that nothing has changed there.
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {addonAnswers} from '../../lib/ha/fixtures/addon';
import type {SavedRow} from '../../lib/ha/fixtures/addon';
import {fakeProfiles} from '../../lib/ha/fixtures/music';
import boards from '../../lib/ha/fixtures/svar-boards.json';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {resetSpeakers, useSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetNav, useNav} from '../nav';
import type {Answer} from '../../screens/answers/types';
import {Shell} from '../Shell';
import {CHAD, fit, onPath} from '../../ui/SvarScene';
import {svarDay, svarSubject, svarThreads} from './svar-model';
import {amountText, barsOf} from './svar-scene';
import {bestMusic, sameRoom} from './SvarActions';
import {resetSvarUse, stayUntil, TIMER_STAY_MS, touchAnswer, USE_STAY_MS, toldChad, useSvarUse} from './svar-use';

let fake: FakeHass;
const rows = boards as unknown as SavedRow[];
const row = (id: string) => rows.filter(item => (item as unknown as {id: string}).id === id);

function mount(setup?: (own: FakeHass) => void) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => { transport.setHass(hass); });
  }});
  fake = own;
  setup?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => { useNav.getState().push('answers'); });
}
const svar = () => within(screen.getByRole('region', {name: 'Svar', hidden: true}));
const openFirst = async () => {
  await waitFor(() => { expect(document.querySelector('[data-answer-row]')).toBeTruthy(); });
  await userEvent.click(document.querySelector<HTMLElement>('[data-answer-row]') ?? document.body);
};
const starts = () => fake.calls.filter(call => call.service === 'timer_start' || JSON.stringify(call).includes('start'));

describe('the new answers on the wall', () => {
  beforeEach(() => {
    resetNav();
    resetSvarUse();
    queryClient.clear();
    commands.store.setState({wishes: {}});
    addonAnswers.newAnswers = true;
  });
  afterEach(() => {
    cleanup();
    Object.assign(addonAnswers, {newAnswers: false, rows: [], state: 'ready'});
  });

  it('fills the width with one picture, with Chad in it and no column beside it', async () => {
    addonAnswers.rows = row('maanen');
    mount();
    await openFirst();
    const card = await svar().findByRole('article');
    expect(card.dataset.answerFamily).toBe('board');
    expect(card.textContent).toContain('384.400');
    expect(within(card).getByRole('button', {name: 'Tryk for at tale med Chad'})).toBeTruthy();
    expect(screen.queryByRole('complementary', {name: 'Chad'})).toBeNull();
    expect(screen.queryByRole('button', {name: /Fuld skærm/})).toBeNull();
  }, 20_000);

  it('starts nothing by itself; a press starts the timer once and the key then shows it running', async () => {
    addonAnswers.rows = row('blodkogt-aeg');
    mount();
    await openFirst();
    const key = await svar().findByRole('button', {name: /^Start 6 min/});
    expect(starts()).toHaveLength(0);
    await userEvent.click(key);
    await waitFor(() => { expect(svar().queryByRole('button', {name: /^Start 6 min/})).toBeNull(); });
    const [use] = Object.values(useSvarUse.getState().uses);
    expect(use?.timers?.map(timer => timer.seconds)).toEqual([360]);
  }, 20_000);

  it('is taken up again as it was left, first in the list', async () => {
    addonAnswers.rows = [...row('risengrod'), ...row('maanen')];
    mount();
    act(() => { touchAnswer(row('risengrod')[0]?.receiptId ?? '', {step: 1}); });
    expect(await svar().findByRole('heading', {name: 'Det er I i gang med'})).toBeTruthy();
    const resume = await svar().findByRole('button', {name: /^Fortsæt .*Trin 2 af/});
    await userEvent.click(resume);
    expect(await svar().findByRole('button', {name: 'Forrige trin'})).toBeTruthy();
  }, 20_000);

  it('shows what was just used at the top of the list, and else the place it was left', async () => {
    addonAnswers.rows = [...row('maanen'), ...row('risengrod')];
    mount();
    const list = () => svar().findByRole('region', {name: 'Samtaler'});
    const back = async () => { await userEvent.click(screen.getByRole('button', {name: 'Tilbage'})); };
    fireEvent.scroll(await list(), {target: {scrollTop: 180}});
    await openFirst();
    await back();
    expect((await list()).scrollTop).toBe(180);
    await userEvent.click(await svar().findByRole('button', {name: /^Risengrød/}));
    await userEvent.click(await svar().findByRole('button', {name: 'Næste trin'}));
    await back();
    expect((await list()).scrollTop).toBe(0);
  }, 20_000);

  it('shows one step at a time, also when »Næste trin« is pressed quickly', async () => {
    addonAnswers.rows = row('risengrod');
    mount();
    await openFirst();
    await userEvent.click(await svar().findByRole('button', {name: 'Næste trin'}));
    await userEvent.click(svar().getByRole('button', {name: 'Næste trin'}));
    const card = svar().getByRole('article');
    expect(card.querySelectorAll('p[aria-live="polite"]')).toHaveLength(1);
    expect(card.textContent).toContain('Trin 3 af 4');
    expect(card.textContent).not.toContain('Kog 3 dl');
  }, 20_000);

  it('keeps the night sky as it is in the evening look, on the answer and in the list', async () => {
    addonAnswers.rows = [...row('maanen'), ...row('risengrod')];
    mount();
    await waitFor(() => { expect(document.querySelectorAll('[data-answer-row]')).toHaveLength(2); });
    const night = [...document.querySelectorAll('[data-answer-row]')].map(item => !!item.querySelector('[data-daylight]'));
    expect(night).toEqual([true, false]);
    await openFirst();
    expect((await svar().findByText('384.400')).closest('[data-daylight]')).toBeTruthy();
  }, 20_000);

  it('writes a degree as a part of its number', async () => {
    addonAnswers.rows = row('laks');
    mount();
    await openFirst();
    expect(await svar().findByText('50-55°')).toBeTruthy();
    expect(svar().getByText('48°')).toBeTruthy();
  }, 20_000);

  it('says nothing about news that already stands at the top of the list', async () => {
    addonAnswers.rows = row('risengrod');
    mount();
    await svar().findByRole('button', {name: /^Risengrød/});
    const arrives = (...ids: string[]) => {
      act(() => {
        addonAnswers.rows = [...ids.flatMap(row), ...addonAnswers.rows];
        fake.pushAll('podvoice/answers_subscribe');
      });
    };
    arrives('maanen');
    await svar().findByRole('button', {name: /^Månen/});
    expect(svar().queryByRole('button', {name: /Vis nyeste svar/})).toBeNull();
    fireEvent.scroll(svar().getByRole('region', {name: 'Samtaler'}), {target: {scrollTop: 400}});
    arrives('jul');
    expect(await svar().findByRole('button', {name: /Vis nyeste svar · 1 /})).toBeTruthy();
  }, 20_000);

  it('keeps the new look while a new link still waits for the add-on, or finds it stopped', async () => {
    mount();
    await openFirst();
    const chad = () => svar().queryByRole('button', {name: 'Tryk for at tale med Chad'});
    await waitFor(() => { expect(chad()).toBeTruthy(); });
    addonAnswers.state = 'unavailable';
    act(() => { fake.setConnected(false); });
    act(() => {
      fake.setConnected(true);
      transport.resync();
    });
    await act(async () => { await new Promise(done => { setTimeout(done, 300); }); });
    expect(chad()).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: 'Tilbage'}));
    expect(document.querySelector('[data-answer-list] canvas')).toBeTruthy();
  }, 20_000);

  it('is one list of conversations by day: name, conclusion, time, and the answers when there are more', async () => {
    const day = 24 * 60 * 60;
    addonAnswers.rows = [...row('maanen').map(item => ({...item, sessionId: 's-rum'})),
      ...row('vinter').map(item => ({...item, sessionId: 's-rum', ago: 120})),
      ...row('risengrod').map(item => ({...item, ago: 40 * day}))];
    mount();
    expect(await screen.findByRole('heading', {level: 1, name: 'Samtaler'})).toBeTruthy();
    const list = within(await svar().findByRole('region', {name: 'Samtaler'}));
    const [first, second, ...more] = [...document.querySelectorAll<HTMLElement>('[data-answer-row]')];
    expect(more).toHaveLength(0);
    // The conversation has the name of what it began with, and stands where its newest answer does.
    expect(first?.textContent).toMatch(/^Hvorfor er der vinter\?Fordi Jorden hælder væk fra Solen\d\d\.\d\d2 svar$/);
    expect(first?.getAttribute('aria-label')).toMatch(/^Hvorfor er der vinter\?, 2 svar, \d\d\.\d\d$/);
    expect(second?.textContent).toMatch(/^RisengrødDen passer næsten sig selv under låg\d\d\.\d\d$/);
    expect(first?.querySelector('[data-clock-time]')).toBeTruthy();
    expect(list.getAllByRole('heading', {level: 2})).toHaveLength(2);
    expect(list.getByRole('heading', {name: 'I dag'}).closest('section')?.contains(first ?? null)).toBe(true);
  }, 20_000);

  it('says a conclusion once, and names an answer that came without a name', async () => {
    const sources = row('maanen')[0]?.content as {sources: unknown[]};
    addonAnswers.rows = [{...row('maanen')[0], title: 'Svar fra PodVoice', family: 'concise',
      content: {summary: 'Et kort svar.', sources: sources.sources}} as SavedRow];
    mount();
    await svar().findByRole('button', {name: /^Et kort svar\./});
    expect(svar().getAllByText('Et kort svar.')).toHaveLength(1);
    expect(svar().queryByText('Svar fra PodVoice')).toBeNull();
  }, 20_000);

  // The add-on keeps 20 conversations; the 24 pictures are brought in two rounds.
  it.each([[0, 12], [12, 24]])('draws every one of the test answers (%i–%i)', async (from, to) => {
    const part = rows.slice(from, to);
    addonAnswers.rows = part;
    mount();
    await waitFor(() => { expect(document.querySelectorAll('[data-answer-row]')).toHaveLength(part.length); });
    for (const item of part) {
      act(() => { useNav.getState().openAnswer(item.receiptId, false, undefined, true); });
      await waitFor(() => {
        const card = document.querySelector<HTMLElement>('[data-answer-card]:not([inert] *)');
        expect(card?.dataset.answerState).toBe('ready');
        expect(card?.textContent).toContain(item.title);
      });
      // Chad stands in one place on all of them (what lies around him is measured in tests/browser/ha_panel).
      const {left, top, width, height} = document.getElementById('chad-panel-action')?.style ?? {};
      expect([left, top, width, height], String(item.title))
        .toEqual([CHAD.left, CHAD.top, CHAD.width, CHAD.height].map(px => `${String(px)}px`));
    }
  }, 60_000);

  it('keeps both of a guide\'s keys in their places, from the first step to the last', async () => {
    addonAnswers.rows = row('rodvin');
    mount();
    await openFirst();
    const key = (name: string) => svar().getByRole('button', {name});
    await svar().findByRole('button', {name: 'Næste trin'});
    expect(key('Forrige trin')).toHaveProperty('disabled', true);
    for (let step = 1; step < 4; step++) await userEvent.click(key('Næste trin'));
    expect(key('Næste trin')).toHaveProperty('disabled', true);
    expect(key('Forrige trin')).toHaveProperty('disabled', false);
  }, 20_000);
});

describe('»Spil …« and whose Spotify it is', () => {
  beforeEach(() => {
    resetNav();
    resetSvarUse();
    resetSpeakers();
    queryClient.clear();
    commands.store.setState({wishes: {}, outcomes: {}});
    addonAnswers.newAnswers = true;
    addonAnswers.rows = row('filmaften');
  });
  afterEach(() => {
    cleanup();
    Object.assign(addonAnswers, {newAnswers: false, rows: []});
  });
  const called = (service: string) => fake.calls.filter(call => call.service === service);
  const searches = () => called('music_search').filter(call => call.data.kind === 'all');
  // Spotify knows a list for it.
  const quietJazz = (own: FakeHass) => {
    own.handle('podvoice.music_search', data => ({response: {ok: true, kind: 'all', query: data.query, top: null,
      tracks: [], albums: [], artists: [], playlists: [{kind: 'playlist', uri: `spotify:playlist:${'J'.repeat(22)}`,
        name: 'Stille jazz', byline: null, artwork: null}]}}));
  };
  const play = async () => {
    await openFirst();
    await userEvent.click(await svar().findByRole('button', {name: /^Spil stille jazz/}));
  };

  it('starts once in a home with one account', async () => {
    mount(quietJazz);
    await play();
    await waitFor(() => { expect(called('play_media')).toHaveLength(1); });
    expect(searches()).toHaveLength(1);
  }, 20_000);

  it('starts on Nora\'s when she is chosen, and Find musik shows that search again without a new one', async () => {
    mount(own => {
      quietJazz(own);
      fakeProfiles.install(own, {chosen: 'p-nora'});
    });
    await play();
    await waitFor(() => { expect(called('play_media')).toHaveLength(1); });
    expect(useSpeakers.getState().pending?.profile).toBe('p-nora');
    const keys = queryClient.getQueryCache().findAll().map(item => JSON.stringify(item.queryKey));
    expect(keys.filter(key => key.includes('"search","all"'))).toEqual([expect.stringContaining('p-nora')]);
  }, 20_000);

  it('looks again for the new profile when it is switched while the search runs', async () => {
    mount(own => {
      quietJazz(own);
      fakeProfiles.install(own, {});
      const search = own.handlerOf('podvoice.music_search');
      let first = true;
      own.handle('podvoice.music_search', async (...args) => {
        if (first && args[0].kind === 'all') {
          first = false;
          act(() => { fakeProfiles.put(own, {chosen: 'p-nora'}); });
        }
        return await search?.(...args);
      });
    });
    await play();
    await waitFor(() => { expect(called('play_media')).toHaveLength(1); });
    expect(searches()).toHaveLength(2);
    expect(svar().queryByText(/PodConnect har ikke/)).toBeNull();
  }, 20_000);
});

describe('the list of conversations', () => {
  const now = new Date(2026, 11, 23, 0, 20);
  const day = (...parts: [number, number, number, number, number]) => svarDay(new Date(...parts).getTime() / 1000, now);
  it('puts them under I dag, I går, the weekday for a week, else the date', () => {
    expect(day(2026, 11, 23, 0, 5)).toBe('I dag');
    expect(day(2026, 11, 22, 23, 50)).toBe('I går');
    expect(day(2026, 11, 21, 9, 0)).toBe('Mandag');
    expect(day(2026, 11, 17, 9, 0)).toBe('Torsdag');
    expect(day(2026, 11, 16, 9, 0)).toBe('16. december');
    expect(day(2025, 11, 24, 9, 0)).toBe('24. december 2025');
    expect(svarDay(Number.NaN, now)).toBe('Uden dato');
  });

  const answer = (more: Partial<Record<keyof Answer, unknown>>, observedAt = 10) => ({
    id: String(observedAt), observedAt, sessionId: 's', kind: 'concise', title: 'Svar fra PodVoice', content: {summary: ''}, ...more}) as unknown as Answer;
  const name = (...answers: Answer[]) => svarThreads(answers).map(svarSubject)[0]?.name;
  it('names them by the subject, never by PodVoice or by half a sentence', () => {
    expect(name(answer({title: ' Pandekager '}), answer({title: 'Boller'}, 20))).toBe('Pandekager');
    // The first answer has no name of its own: a later one says what it was about.
    expect(name(answer({}), answer({title: 'Månen'}, 20))).toBe('Månen');
    expect(name(answer({title: 'Svar', content: {summary: 'Der er 384.400 km til Månen.'}})))
      .toBe('Der er 384.400 km til Månen.');
    expect(name(answer({kind: 'sport-result', content: {summary: 'Real Madrid 2–1 Girona',
      match: {home: 'Real Madrid', away: 'Girona'}}}))).toBe('Real Madrid mod Girona');
    expect(name(answer({kind: 'fact-card', provenance: {kind: 'ha_weather'}, content: {summary: 'Det er 12 °C'}})))
      .toBe('Vejr');
    expect(name(answer({kind: 'fact-card', provenance: {kind: 'home_result'}, content: {summary: 'Lyset er tændt',
      facts: [{id: 'home:light'}]}}))).toBe('Lys');
    // What the add-on had to cut (120 signs, or three dots) is not a name; its last whole sentence is.
    const long = `Hvad skal vi spise? ${'Der er så meget at vælge imellem '.repeat(5)}`.slice(0, 120);
    expect(name(answer({title: long}))).toBe('Hvad skal vi spise?');
    expect(name(answer({title: 'Hvordan får jeg pletten af…', content: {summary: 'Dup, og gnid ikke'}})))
      .toBe('Dup, og gnid ikke');
    expect(name(answer({}))).toBe('Svar');
  });
});

describe('long Danish words', () => {
  const events = (label: string, detail: string | null) =>
    [1, 2, 3, 4].map(at => ({time: `1${String(at)}.00`, label, detail}));
  it('make a list of a plan, and a table of the bars, that have no room for them', () => {
    expect(onPath(events('Velkomst og gaver', 'I haven'))).toBe(true);
    expect(onPath(events('Speciallægepraksisplanlægning', null))).toBe(false);
    expect(onPath(events('Kage', 'Husk at tage opvaskemaskinetømningen før gæsterne kommer'))).toBe(false);
    const heights = (label: string) => barsOf({kind: 'comparison', columns: ['Højde'],
      rows: ['K2', label, 'Møllehøj', 'Everest'].map((name, at) => ({label: name, values: [`${String(at + 1)} m`]}))});
    expect(heights('Kangchenjunga')).toHaveLength(4);
    expect(heights('Speciallægepraksisplanlægningsstabilisering')).toBeNull();
  });
});

describe('what the family does with an answer', () => {
  it('tells Chad figures and places only, and no timer that has rung', () => {
    const use = {at: 0, portions: 6, timers: [{name: 'Æg', seconds: 360, at: 0}]};
    expect(toldChad(use, 1000)).toEqual({portions: 6, timers: [360]});
    expect(toldChad(use, 361_000)).toEqual({portions: 6});
    expect(toldChad({at: 0}, 0)).toBeUndefined();
  });

  it('keeps the answer while it is in use and while its timer runs, with an upper limit', () => {
    expect(stayUntil({at: 5})).toBe(0);
    expect(stayUntil({at: 5, step: 2})).toBe(5 + USE_STAY_MS);
    expect(stayUntil({at: 0, timers: [{name: 'Grød', seconds: 2700, at: 0}]})).toBe(2_700_000);
    expect(stayUntil({at: 0, timers: [{name: 'Steg', seconds: 30_000, at: 0}]})).toBe(TIMER_STAY_MS);
  });

  it('writes an amount for the hand', () => {
    expect([[.5, 'tsk'], [1.5, 'dl'], [4.5, null], [375, 'g'], [7.5, 'dl'], [2.24, 'dl'], [22.2, 'stk'], [3, null]]
      .map(([amount, unit]) => amountText(amount as number, unit as string | null)))
      .toEqual(['½', '1½', '4½', '375', '7½', '2¼', '22', '3']);
    // Five of a recipe for four: a spoon is measured in quarters, and an egg is at most halved.
    expect([[.625, 'tsk'], [1.875, 'spsk'], [.1, 'tsk'], [3.75, null], [1.25, 'stk']]
      .map(([amount, unit]) => amountText(amount as number, unit as string | null, true)))
      .toEqual(['¾', '2', '¼', '4', '1½']);
    expect(amountText(1 / 3, 'tsk', true)).toBe('⅓');
  });

  it('makes a text smaller instead of breaking a long word', () => {
    const sizes = [[24, 'text-[92px]'], [90, 'text-[52px]'], [600, 'text-[23px]']] as const;
    expect(fit('Tag en pause', sizes, 660)).toBe('text-[92px]');
    expect(fit('Undervisningseksempel', sizes, 660)).toBe('text-[52px]');
    expect(fit('x'.repeat(80), sizes, 660)).toBe('text-[23px]');
  });

  it('knows the room as it is said, and never another one', () => {
    expect(sameRoom('stuen', 'Stue')).toBe(true);
    expect(sameRoom('Køkkenet', 'Køkken')).toBe(true);
    expect(sameRoom('Stue', 'Stue 2')).toBe(false);
    expect(sameRoom('', 'Stue')).toBe(false);
  });

  it('starts the list for a mood, and the thing itself when it was named', () => {
    const item = (name: string) => ({name, uri: name}) as never;
    const found = {top: item('Last Christmas'), playlists: [item('Julehits')], tracks: []} as never;
    expect(bestMusic('julemusik', found)?.name).toBe('Julehits');
    expect(bestMusic('Last Christmas', found)?.name).toBe('Last Christmas');
  });
});

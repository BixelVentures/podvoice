// With »Nye svar« on: how long an open answer stays on the wall. The rule without it is proved in svar-present.test.tsx.
import {act, render} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {addonAnswers} from '../lib/ha/fixtures/addon';
import type {SavedRow} from '../lib/ha/fixtures/addon';
import boards from '../lib/ha/fixtures/svar-boards.json';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {currentScreen, resetNav, useNav} from './nav';
import {IDLE_MS, OPEN_WAIT_MS, resetRestRound, useRest} from './Rest';
import {resetSvarUse, touchAnswer, USE_STAY_MS} from './screens/svar-use';
import {Shell} from './Shell';
import {AUTO_RETURN_MS, BOARD_RETURN_MS, PRESENT_QUIET_MS, resetSvarPresent} from './svar-present';

const eggs = (boards as unknown as SavedRow[]).filter(item => item.id === 'blodkogt-aeg');
const id = eggs[0]?.receiptId ?? '';
const advance = (ms: number) => { act(() => { vi.advanceTimersByTime(ms); }); };
const shown = () => currentScreen(useNav.getState());
const flush = async () => {
  for (let step = 0; step < 6; step++) await act(async () => { await Promise.resolve(); });
};

async function open() {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => { if (own) act(() => { transport.setHass(hass); }); }});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(own.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  advance(10);
  await flush();
  advance(PRESENT_QUIET_MS * 2);
  await flush();
  act(() => { useNav.getState().push('answers'); });
  act(() => { useNav.getState().openAnswer(id); });
  await flush();
  expect(document.querySelector('[data-answer-family="board"]')).toBeTruthy();
}

describe('an open answer with »Nye svar« on', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
    resetNav();
    resetSvarPresent();
    resetSvarUse();
    resetRestRound();
    useRest.setState({active: false, awake: false});
    commands.store.setState({wishes: {}});
    Object.assign(addonAnswers, {newAnswers: true, rows: eggs});
  });
  afterEach(() => {
    Object.assign(addonAnswers, {newAnswers: false, rows: []});
    vi.useRealTimers();
  });

  it('can be read for two minutes, and then goes back by itself', async () => {
    await open();
    advance(AUTO_RETURN_MS * 3);
    expect(shown()).toBe('answers');
    advance(BOARD_RETURN_MS);
    expect(shown()).toBe('home');
  });

  it('stays while its timer runs, also instead of Ro, and Back closes it at once', async () => {
    await open();
    act(() => { touchAnswer(id, {timers: [{name: 'Æg', seconds: 45 * 60, at: Date.now()}]}); });
    advance(IDLE_MS + OPEN_WAIT_MS);
    advance(40 * 60_000);
    expect(shown()).toBe('answers');
    expect(useRest.getState().active).toBe(false);
    // Back leaves the answer for »Tidligere svar«, as today, and that goes back after 20 s.
    act(() => { useNav.getState().back(); });
    expect(useNav.getState().stack.at(-1)?.answer).toBeUndefined();
    advance(AUTO_RETURN_MS + 1000);
    expect(shown()).toBe('home');
  });

  it('lets go when nobody has used it for half an hour', async () => {
    await open();
    act(() => { touchAnswer(id, {ticks: [1]}); });
    advance(USE_STAY_MS - 5000);
    expect(shown()).toBe('answers');
    advance(6000);
    await flush();
    advance(BOARD_RETURN_MS + 1000);
    expect(shown()).toBe('home');
  });
});

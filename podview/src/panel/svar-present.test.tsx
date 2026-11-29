import {act, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {addonAnswers} from '../lib/ha/fixtures/addon';
import {photoAlbum} from '../lib/ha/fixtures/photos';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetTapGuard} from '../ui/tap';
import {currentScreen, resetNav, useNav} from './nav';
import {enterRest, IDLE_MS, OPEN_WAIT_MS, resetRestRound, useRest} from './Rest';
import {useSvarSeen} from './screens/Answers';
import {Shell} from './Shell';
import {AUTO_RETURN_MS, PRESENT_QUIET_MS, PRESENT_WAIT_MS, resetSvarPresent} from './svar-present';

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

const flush = async () => {
  for (let step = 0; step < 6; step++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};
const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const shown = () => currentScreen(useNav.getState());
const resting = () => useRest.getState().active;
// GPT-Live gives an answer now (the fixture's live answer, a new one each time its receipt is new).
const answer = async () => {
  addonAnswers.live = true;
  act(() => {
    fake.pushAll('podvoice/answers_subscribe');
  });
  await flush();
};
const phase = (value: string) => {
  act(() => {
    fake.patch('sensor.podvoice_voice_phase', value, {rooms: {kokken: value}});
  });
};
// Mounted with the saved answers pushed (the page's start: they never open Svar).
async function start() {
  mount();
  advance(10);
  await flush();
  advance(PRESENT_QUIET_MS * 2);
  await flush();
}

describe('a voice answer on the wall', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
    resetNav();
    resetSvarPresent();
    useRest.setState({active: false, awake: false});
    resetRestRound();
    resetTapGuard();
    commands.store.setState({wishes: {}});
    useSvarSeen.setState({seen: null});
    photoAlbum.reset();
  });
  afterEach(() => {
    Object.assign(addonAnswers, {state: 'ready', live: false, followUp: false, forms: false, pending: false,
      session: false});
    vi.useRealTimers();
  });

  it('the answers there at the start never open Svar', async () => {
    addonAnswers.live = true;
    await start();
    advance(PRESENT_WAIT_MS);
    expect(shown()).toBe('home');
  });

  it('a new answer opens Svar by itself over the screen shown; 30 s after the conversation it goes back', async () => {
    await start();
    act(() => {
      useNav.getState().push('weather');
    });
    await answer();
    expect(shown()).toBe('answers');
    expect(screen.getByRole('region', {name: 'Svar', hidden: true}).querySelector('[data-answer-card]'))
      .not.toBeNull();
    advance(AUTO_RETURN_MS - 100);
    expect(shown()).toBe('answers');
    advance(200);
    expect(shown()).toBe('weather');
  });

  it('waits for a second without a touch before it opens', async () => {
    await start();
    fireEvent.pointerDown(document.body, {pointerId: 1});
    fireEvent.pointerUp(document.body, {pointerId: 1});
    await answer();
    expect(shown()).toBe('home');
    advance(PRESENT_QUIET_MS + 60);
    expect(shown()).toBe('answers');
  });

  it('a finger that keeps touching gets 10 s, then the answer waits on the Svar key', async () => {
    await start();
    fireEvent.pointerDown(document.body, {pointerId: 1});
    fireEvent.pointerUp(document.body, {pointerId: 1});
    await answer();
    for (let at = 0; at < PRESENT_WAIT_MS + 1000; at += 500) {
      fireEvent.pointerDown(document.body, {pointerId: 1});
      fireEvent.pointerUp(document.body, {pointerId: 1});
      advance(500);
    }
    advance(PRESENT_QUIET_MS * 3);
    expect(shown()).toBe('home');
    expect(screen.getByRole('button', {name: /^Se tidligere svar/}).getAttribute('data-svar-state')).toBe('ulaest');
  });

  it('Ro gives way to it; it goes back to Ro 30 s later (the night screen at night)', async () => {
    await start();
    act(() => {
      enterRest();
    });
    advance(OPEN_WAIT_MS + 1000);
    expect(resting()).toBe(true);
    await answer();
    expect(resting()).toBe(false);
    expect(shown()).toBe('answers');
    advance(AUTO_RETURN_MS + OPEN_WAIT_MS);
    expect(resting()).toBe(true);
  });

  it('waits while the voice talks: the 30 s start when the conversation is over', async () => {
    await start();
    phase('answering');
    await answer();
    expect(shown()).toBe('answers');
    advance(AUTO_RETURN_MS * 2);
    expect(shown()).toBe('answers');
    phase('followup');
    advance(AUTO_RETURN_MS);
    expect(shown()).toBe('answers');
    phase('rest');
    advance(AUTO_RETURN_MS - 100);
    expect(shown()).toBe('answers');
    advance(200);
    expect(shown()).toBe('home');
  });

  it('a touch keeps Svar until the user leaves it, and Ro still comes over it three minutes later', async () => {
    await start();
    await answer();
    expect(shown()).toBe('answers');
    fireEvent.pointerDown(document.body, {pointerId: 1});
    fireEvent.pointerUp(document.body, {pointerId: 1});
    advance(AUTO_RETURN_MS * 2);
    expect(shown()).toBe('answers');
    expect(resting()).toBe(false);
    advance(IDLE_MS + OPEN_WAIT_MS);
    expect(resting()).toBe(true);
  });

  it('a Svar the user opened never goes back by itself, and never holds Ro back', async () => {
    await start();
    act(() => {
      useNav.getState().push('answers');
    });
    advance(AUTO_RETURN_MS * 2);
    expect(shown()).toBe('answers');
    advance(IDLE_MS + OPEN_WAIT_MS);
    expect(resting()).toBe(true);
  });
});

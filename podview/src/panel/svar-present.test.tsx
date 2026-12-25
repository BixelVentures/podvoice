import {act, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import * as diagnostics from '../lib/diagnostics/faults';
import {useAnswerSession} from '../lib/ha/answers';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {addonAnswers, liveAnswerPush} from '../lib/ha/fixtures/addon';
import {photoAlbum} from '../lib/ha/fixtures/photos';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetTapGuard} from '../ui/tap';
import {currentScreen, resetNav, useNav} from './nav';
import {enterRest, OPEN_WAIT_MS, resetRestRound, useRest} from './Rest';
import {Shell} from './Shell';
import {AUTO_RETURN_MS, PRESENT_FRESH_MS, PRESENT_QUIET_MS, resetSvarPresent} from './svar-present';

let fake: FakeHass;

function mount(setup?: (own: FakeHass) => void) {
  // Only this test's fake feeds the transport (an earlier test's fake may still publish late effects).
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => {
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
// A dialog or sheet on the wall (svar-present asks health.modalOpen).
const opened = () => {
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  return document.body.appendChild(dialog);
};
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
    useRest.setState({active: false});
    resetRestRound();
    resetTapGuard();
    commands.store.setState({wishes: {}});
    photoAlbum.reset();
  });
  afterEach(() => {
    Object.assign(addonAnswers, {state: 'ready', live: false, followUp: false, forms: false, pending: false,
      session: false, saved: false, liveTurn: 1});
    vi.useRealTimers();
  });

  describe('Chad on this wall while the room Voice PE is idle', () => {
    const sessionId = 'talk:1766677889900012345';
    const own = {room: 'kokken', sessionId, until: Infinity};
    afterEach(() => { useAnswerSession.setState(null); vi.restoreAllMocks(); });

    async function pushWallAnswer(live: boolean, saved: boolean) {
      Object.assign(addonAnswers, {live, saved});
      const data = JSON.parse(JSON.stringify(liveAnswerPush()).replaceAll('session-live', sessionId)) as {
        snapshot: {voice: {active: boolean; sessionId: string | null}};
        history: {items: [{threadId?: string}]};
      };
      data.snapshot.voice = {active: false, sessionId: null};
      if (saved) data.history.items[0].threadId = 'talk:previous';
      fake.subscribers.set('podvoice/answers_subscribe', () => data);
      await answer();
    }

    it.each([[true, false], [false, true], [true, true]])(
      'opens the exact local turn once (live %s, saved %s)', async (live, saved) => {
        await start();
        act(() => { useAnswerSession.setState(own); });
        await pushWallAnswer(live, saved);
        expect(useNav.getState().stack.at(-1)?.answer?.id).toBe('e'.repeat(32));
        expect(document.querySelector('[data-answer-card]:not([hidden])')).not.toBeNull();
        act(() => { useNav.getState().home(); });
        await pushWallAnswer(true, true);
        expect(shown()).toBe('home');
      },
    );

    it('distinguishes a dialog holding a local answer back from a failed render', async () => {
      await start();
      const report = vi.spyOn(diagnostics, 'recordFault');
      act(() => { useAnswerSession.setState(own); });
      const dialog = opened();
      await pushWallAnswer(false, true);
      advance(27_000);
      act(() => { useAnswerSession.setState(null); });
      dialog.remove();
      expect(shown()).toBe('home');
      expect(report).toHaveBeenCalledWith('card_display', 'blocked', expect.any(Number), 'answers',
        {stage: 'render', cause: 'dialog_open'});
      expect(report.mock.calls.filter(([action]) => action === 'card_display')).toHaveLength(1);
    });

    it('shows a local follow-up that arrives after speech while reading a previous answer', async () => {
      await start();
      act(() => {
        useNav.getState().push('answers');
        useNav.getState().openAnswer('c'.repeat(32));
        useAnswerSession.setState({...own, until: Date.now() + 5000});
      });
      await pushWallAnswer(false, true);
      expect(useNav.getState().stack.at(-1)?.answer).toMatchObject({id: 'e'.repeat(32), presented: false});
    });

    it('counts delivery separately from a foreground card, without logging its content', async () => {
      await start();
      const report = vi.spyOn(diagnostics, 'recordFault');
      act(() => { useAnswerSession.setState({...own, until: Date.now() + 5000}); });
      await pushWallAnswer(false, true);
      expect(report).toHaveBeenCalledWith('card_received', 'ok', 0, 'answers');
      expect(report.mock.calls.filter(([action]) => action === 'card_rendered')).toHaveLength(0);
      const card = document.querySelector<HTMLElement>('[data-answer-card]:not([hidden])');
      if (!card) throw Error('missing foreground card');
      vi.spyOn(card, 'getClientRects').mockReturnValue([new DOMRect(30, 30, 300, 480)] as unknown as DOMRectList);
      advance(500);
      expect(report).toHaveBeenCalledWith('card_rendered', 'ok', expect.any(Number), 'answers');
    });

    it('records an unreadable card without claiming it was rendered', async () => {
      await start();
      const report = vi.spyOn(diagnostics, 'recordFault');
      act(() => { useAnswerSession.setState(own); });
      await pushWallAnswer(true, true);
      const card = document.querySelector<HTMLElement>('[data-answer-card]:not([hidden])');
      if (!card) throw Error('missing foreground card');
      card.dataset.answerState = 'unreadable';
      vi.spyOn(card, 'getClientRects').mockReturnValue([new DOMRect(30, 30, 300, 480)] as unknown as DOMRectList);
      advance(500);
      expect(report).toHaveBeenCalledWith('card_display', 'unreadable', expect.any(Number), 'answers');
      expect(report.mock.calls.filter(([action]) => action === 'card_rendered')).toHaveLength(0);
    });

    it('never promotes a receipt for another panel, wrong room or expired conversation', async () => {
      await start();
      for (const binding of [{...own, sessionId: 'talk:other'}, {...own, room: 'bad'}, {...own, until: Date.now() - 1}]) {
        act(() => { useAnswerSession.setState(binding); });
        await pushWallAnswer(true, true);
        expect(shown()).toBe('home');
      }
    });

    it('allows the last receipt in transit after natural close; a new session cancels pending display', async () => {
      await start();
      act(() => { useAnswerSession.setState({...own, until: Date.now() + 5000}); });
      const dialog = opened();
      await pushWallAnswer(false, true);
      expect(shown()).toBe('home');
      act(() => { useAnswerSession.setState({...own, sessionId: 'talk:next'}); });
      dialog.remove();
      advance(PRESENT_QUIET_MS + 50);
      expect(shown()).toBe('home');
    });
  });

  it('the answers there at the start never open Svar', async () => {
    addonAnswers.live = true;
    await start();
    advance(PRESENT_FRESH_MS);
    expect(shown()).toBe('home');
  });

  it('presents a fresh live receipt once when its saved copy arrived one push earlier', async () => {
    await start();
    addonAnswers.saved = true;
    act(() => { fake.pushAll('podvoice/answers_subscribe'); });
    await flush();
    expect(shown()).toBe('home');
    await answer();
    expect(useNav.getState().stack.at(-1)?.answer?.id).toBe('e'.repeat(32));
    advance(AUTO_RETURN_MS + 100);
    expect(shown()).toBe('home');
    await answer();
    expect(shown()).toBe('home');
  });

  it('opens a new answer although the saved ones cannot be read; those never open by themselves when they come', async () => {
    let missing = true;
    let own: FakeHass | null = null;
    const push = () => missing ? {...(liveAnswerPush() as object), history: null} : liveAnswerPush();
    mount(created => {
      own = created;
      created.subscribers.set('podvoice/answers_subscribe', push);
    });
    advance(10);
    await flush();
    advance(PRESENT_QUIET_MS * 2);
    await flush();
    expect(own).toBeTruthy();
    expect(shown()).toBe('home');
    await answer();
    expect(shown()).toBe('answers');
    expect(document.querySelector('[data-answer-card]')?.getAttribute('data-answer-id')).toContain('e'.repeat(32));
    advance(AUTO_RETURN_MS + 100);
    expect(shown()).toBe('home');
    missing = false;
    addonAnswers.live = false;
    act(() => { fake.pushAll('podvoice/answers_subscribe'); });
    await flush();
    advance(PRESENT_QUIET_MS * 2);
    await flush();
    expect(shown()).toBe('home');
  });

  it('never promotes a receipt already saved at boot when it is also pushed live', async () => {
    addonAnswers.saved = true;
    await start();
    await answer();
    expect(shown()).toBe('home');
  });

  it('counts time already spent in transit against the two-minute opening window', async () => {
    await start();
    advance(PRESENT_FRESH_MS);
    const dialog = opened();
    const observed = Date.now() - PRESENT_FRESH_MS + 1000;
    fake.subscribers.set('podvoice/answers_subscribe', () => liveAnswerPush(observed));
    await answer();
    advance(2000);
    dialog.remove();
    advance(PRESENT_QUIET_MS);
    expect(shown()).toBe('home');
  });

  it('does not open an empty history after a held answer is withdrawn', async () => {
    await start();
    const dialog = opened();
    await answer();
    addonAnswers.live = false;
    act(() => { fake.pushAll('podvoice/answers_subscribe'); });
    await flush();
    dialog.remove();
    advance(PRESENT_QUIET_MS);
    expect(shown()).toBe('home');
  });

  it('still opens a held receipt when its saved copy follows the end of the live turn', async () => {
    await start();
    const dialog = opened();
    await answer();
    addonAnswers.live = false;
    act(() => { fake.pushAll('podvoice/answers_subscribe'); });
    await flush();
    dialog.remove();
    advance(PRESENT_QUIET_MS);
    expect(shown()).toBe('home');
    addonAnswers.saved = true;
    act(() => { fake.pushAll('podvoice/answers_subscribe'); });
    await flush();
    expect(useNav.getState().stack.at(-1)?.answer?.id).toBe('e'.repeat(32));
  });

  it('a new answer opens Svar by itself over the screen shown; 20 s after the conversation it goes back', async () => {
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

  it('an interrupted touch cannot keep future answers hidden after switching apps', async () => {
    await start();
    fireEvent.pointerDown(document.body, {pointerId: 23, pointerType: 'touch'});
    fireEvent.pointerDown(document.body, {pointerId: 24, pointerType: 'touch'});
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, new Event('pageshow'));
    advance(PRESENT_QUIET_MS + 100);
    await answer();
    expect(shown()).toBe('answers');
  });

  it('a finger that keeps touching holds the answer back; it opens as soon as the finger leaves', async () => {
    await start();
    fireEvent.pointerDown(document.body, {pointerId: 1});
    await answer();
    advance(30_000);
    expect(shown()).toBe('home');
    fireEvent.pointerUp(document.body, {pointerId: 1});
    advance(PRESENT_QUIET_MS + 300);
    expect(shown()).toBe('answers');
  });

  it('an answer held back by an open dialog opens when the dialog closes', async () => {
    await start();
    const dialog = opened();
    await answer();
    advance(60_000);
    expect(shown()).toBe('home');
    dialog.remove();
    advance(PRESENT_QUIET_MS);
    expect(shown()).toBe('answers');
  });

  it('an answer older than 2 min never opens, and the Svar key never gets a dot', async () => {
    await start();
    const dialog = opened();
    await answer();
    advance(PRESENT_FRESH_MS + 1000);
    dialog.remove();
    advance(AUTO_RETURN_MS);
    expect(shown()).toBe('home');
    const key = screen.getByRole('button', {name: /^Se tidligere svar/});
    expect(key.getAttribute('data-svar-state')).toBe('hvile');
    expect(key.querySelector('[data-svar-dot]')).toBeNull();
    expect(key.getAttribute('aria-label')).toBe('Se tidligere svar');
  });

  it('Ro gives way to it; it goes back to Ro 20 s later (the night screen at night)', async () => {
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

  it('waits while the voice talks: the 20 s start when the conversation is over', async () => {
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

  it('a touch during the 20 s starts them again, and Svar still goes back by itself', async () => {
    await start();
    await answer();
    expect(shown()).toBe('answers');
    advance(AUTO_RETURN_MS - 5000);
    fireEvent.pointerDown(document.body, {pointerId: 1});
    fireEvent.pointerUp(document.body, {pointerId: 1});
    advance(AUTO_RETURN_MS - 100);
    expect(shown()).toBe('answers');
    advance(200);
    expect(shown()).toBe('home');
  });

  it('a dialog up when the 20 s end holds Svar; it goes back 20 s after the dialog is gone', async () => {
    await start();
    await answer();
    const dialog = opened();
    advance(AUTO_RETURN_MS * 3);
    expect(shown()).toBe('answers');
    dialog.remove();
    advance(AUTO_RETURN_MS + 100);
    expect(shown()).toBe('home');
  });

  it('a Svar the user opened goes back to the screen under it 20 s after the last touch', async () => {
    await start();
    act(() => {
      useNav.getState().push('weather');
      useNav.getState().push('answers');
    });
    await flush();
    advance(AUTO_RETURN_MS - 100);
    expect(shown()).toBe('answers');
    advance(200);
    expect(shown()).toBe('weather');
    expect(resting()).toBe(false);
  });

  it('a touch on a Svar the user opened starts the 20 s again', async () => {
    await start();
    act(() => {
      useNav.getState().push('answers');
    });
    await flush();
    advance(AUTO_RETURN_MS - 5000);
    fireEvent.pointerDown(document.body, {pointerId: 1});
    fireEvent.pointerUp(document.body, {pointerId: 1});
    advance(AUTO_RETURN_MS - 100);
    expect(shown()).toBe('answers');
    advance(200);
    expect(shown()).toBe('home');
  });

  it('a running conversation holds a Svar the user opened; the 20 s start when it is over', async () => {
    await start();
    act(() => {
      useNav.getState().push('answers');
    });
    await flush();
    phase('listening');
    advance(AUTO_RETURN_MS * 3);
    expect(shown()).toBe('answers');
    phase('rest');
    advance(AUTO_RETURN_MS - 100);
    expect(shown()).toBe('answers');
    advance(200);
    expect(shown()).toBe('home');
  });
});

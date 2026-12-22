import {act, cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {Dialog, Sheet} from '../ui';
import {resetNav} from './nav';
import {Shell} from './Shell';
import {useRest} from './Rest';
import {resetBell} from '../lib/audio/bell';
import {alarmKicker, alarmRinging, BELL_EVERY_MS, BELL_MAX_MS, resetTimerBell, RINGS_ALONE, SOUND_FAILED} from './TimerAlarm';

const EPOCH = 'e'.repeat(32);
let fake: FakeHass;
let finished: Record<string, unknown>[];
let acknowledged: Record<string, unknown>[];
let refuse = false;
let started: Record<string, unknown>[];
let running: Record<string, unknown>[];
// claim_alert calls, and whether another screen already claimed the bell.
let claims: Record<string, unknown>[] = [];
let claimedElsewhere = false;

function mount(over: ReactNode = null) {
  // Only this test's fake feeds the transport (an earlier test's fake may still publish late effects).
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  fake.handle('podvoice.timer_status', () => ({
    response: {ok: true, epoch: EPOCH, endpoint: 'kokken', timers: running, finished, recent: []},
  }));
  fake.handle('podvoice.timer_command_v2', data => {
    if (data.action === 'start') {
      started.push(data);
      return {response: {ok: true, id: 'new'}};
    }
    if (data.action === 'claim_alert') {
      claims.push(data);
      return {response: claimedElsewhere ? {ok: false, error: 'alert_already_claimed'}
        : {ok: true, alert_state: 'requested'}};
    }
    if (data.action !== 'acknowledge_finished') return undefined;
    acknowledged.push(data);
    if (refuse) return {response: {ok: false, error: 'timer_not_found', outcome: 'rejected'}};
    finished = finished.filter(row => row.id !== data.timer_id);
    return {response: {ok: true}};
  });
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(
    <Providers>
      <Shell />
      {over}
    </Providers>,
  );
}

describe('Timer alarm on the panel', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    finished = [
      {id: 'done-1', name: 'Pasta', alert_state: 'ringing', physical_stopped: false, physical_drained: false},
    ];
    acknowledged = [];
    started = [];
    running = [];
    refuse = false;
    resetTimerBell();
    resetBell();
  });

  it('covers the panel when the bridge reports a finished timer, without the add-on', async () => {
    mount();
    const alarm = await screen.findByRole('alertdialog', {name: 'Tiden er gået'});
    expect(alarm.id).toBe('timer-alert');
    expect(alarm.querySelector('#timer-alert-kicker')?.textContent).toBe('Pasta');
    expect(alarm.getAttribute('aria-describedby')?.split(' ')).toContain('timer-alert-kicker');
    expect(within(alarm).getByText('0:00')).toBeTruthy();
    // Focus goes to »Stop alarm« (the old wall's word while it rings); the page under the alarm is never made inert.
    const stop = screen.getByRole('button', {name: /^Stop alarm$/});
    await waitFor(() => {
      expect(document.activeElement).toBe(stop);
    });
    // The answer card's hidden parts are inert by the wall page's design (AnswerCard.tsx); nothing else is.
    // Hidden stack screens are inert (G7 #19); the shown one and the page around it never are.
    expect([...document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center]))')]).toEqual([]);
    // The alarm comes from the integration's timer bridge; no add-on service is involved in it.
    // Pushed over podvoice/timer_subscribe (read once with podvoice/timer_read), never polled as a service.
    expect(fake.ws.some(message => message.type === 'podvoice/timer_subscribe')).toBe(true);
  });

  // An open sheet makes the page outside it inert: the alarm lies over every sheet, so it must stay in reach, take
  // focus, and leave the sheet as it was (happy-dom has no hit testing: tests/browser/ha_panel_actual_e2e.cjs taps it).
  it.each([
    ['a sheet', (closed: () => void, confirmed: () => void) =>
      <Sheet isOpen title="Afspil på" onClose={closed}><button onClick={confirmed}>Stue</button></Sheet>],
    ['a confirmation', (closed: () => void, confirmed: () => void) =>
      <Dialog isOpen title="Lås bilen op?" cancelLabel="Annullér" confirmLabel="Lås op" onCancel={closed}
        onConfirm={confirmed} />],
  ])('rings over %s: the first tap stops it and the sheet stands untouched', async (kind, sheet) => {
    const user = userEvent.setup();
    const closed = vi.fn();
    const confirmed = vi.fn();
    const ringing = finished;
    finished = [];
    mount(sheet(closed, confirmed));
    const behind = await screen.findByRole(kind === 'a sheet' ? 'dialog' : 'alertdialog');
    finished = ringing;
    act(() => {
      fake.pushAll('podvoice/timer_subscribe');
    });
    transport.resync();
    const stop = await screen.findByRole('button', {name: 'Stop alarm'});
    expect(stop.closest('[inert], [aria-hidden=true]')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(stop);
    });
    await user.click(stop);
    await waitFor(() => {
      expect(document.getElementById('timer-alert')).toBeNull();
    });
    expect(acknowledged).toHaveLength(1);
    expect(closed).not.toHaveBeenCalled();
    expect(confirmed).not.toHaveBeenCalled();
    expect(behind.isConnected).toBe(true);
    expect(behind.closest('[inert]')).toBeNull();
  });

  it('two finished timers: the name follows the id that Stop will acknowledge', async () => {
    const user = userEvent.setup();
    finished.push({id: 'done-2', name: 'Brød', alert_state: 'ringing', physical_stopped: false});
    mount();
    const first = await screen.findByRole('alertdialog');
    expect(within(first).getByText('Pasta')).toBeTruthy();
    await user.click(within(first).getByRole('button', {name: 'Stop alarm'}));
    await waitFor(() => {
      expect(within(screen.getByRole('alertdialog')).getByText('Brød')).toBeTruthy();
    });
    expect(acknowledged.map(row => row.timer_id)).toEqual(['done-1']);
  });

  it('one Stop sends one acknowledge_finished and the next read removes the alarm', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', {name: /^Stop alarm$/}));
    expect(acknowledged).toHaveLength(1);
    expect(acknowledged[0]).toMatchObject({endpoint: 'kokken', epoch: EPOCH, action: 'acknowledge_finished',
      timer_id: 'done-1'});
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(acknowledged).toHaveLength(1);
  });

  it('+1 min stops the alarm and starts one minute with the same name, only once the stop was accepted (T3)',
    async () => {
      const user = userEvent.setup();
      mount();
      await user.click(await screen.findByRole('button', {name: '1 minut mere'}));
      await waitFor(() => {
        expect(started).toHaveLength(1);
      });
      expect(acknowledged.map(row => row.timer_id)).toEqual(['done-1']);
      expect(started[0]).toMatchObject({action: 'start', seconds: 60, name: 'Pasta'});
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).toBeNull();
      });
    }, 15_000);

  it('+1 min after a refused stop starts nothing', async () => {
    const user = userEvent.setup();
    refuse = true;
    mount();
    await user.click(await screen.findByRole('button', {name: '1 minut mere'}));
    await waitFor(() => {
      expect(acknowledged).toHaveLength(1);
    });
    expect(await within(screen.getByRole('alertdialog')).findByText('Blev afvist · Timeren findes ikke længere.'))
      .toBeTruthy();
    expect(started).toHaveLength(0);
  });

  it('the kicker names the duration from the start’s receipt and when it rang', async () => {
    finished = [{id: 'done-3', name: '', physical_started: true, physical_stopped: false}];
    mount();
    fake.handle('podvoice.timer_status', () => ({
      response: {ok: true, epoch: EPOCH, endpoint: 'kokken', timers: [], finished,
        recent: [{id: 'done-3', name: '', seconds: 600, accepted_at: 1}]},
    }));
    act(() => {
      fake.pushAll('podvoice/timer_subscribe');
    });
    transport.resync();
    const alarm = await screen.findByRole('alertdialog', {name: 'Tiden er gået'});
    await waitFor(() => {
      expect(alarm.querySelector('#timer-alert-kicker')?.textContent).toMatch(/^Timer · 10 min · ringede \d\d\.\d\d$/);
    });
  });

  it('a refused Stop is shown honestly and never resent', async () => {
    const user = userEvent.setup();
    refuse = true;
    mount();
    await user.click(await screen.findByRole('button', {name: /^Stop alarm$/}));
    const alarm = screen.getByRole('alertdialog');
    expect(await within(alarm).findByText('Blev afvist · Timeren findes ikke længere.')).toBeTruthy();
    expect(acknowledged).toHaveLength(1);
  });

  it('»Luk visning« hides the view without claiming to stop the alarm', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByRole('button', {name: 'Luk visning'}));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(acknowledged).toHaveLength(0);
  });

  it('a physically stopped alarm offers »Færdig« without the stop glyph', async () => {
    finished = [{id: 'done-2', name: '', physical_stopped: true}];
    mount();
    const done = await screen.findByRole('button', {name: 'Færdig'});
    expect(done.querySelector('img')).toBeNull();
  });

  it('shows nothing while no timer has finished', async () => {
    finished = [];
    mount();
    await waitFor(() => {
      // Pushed over podvoice/timer_subscribe (read once with podvoice/timer_read), never polled as a service.
    expect(fake.ws.some(message => message.type === 'podvoice/timer_subscribe')).toBe(true);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('labels follow the bridge row', () => {
    const base = {id: 'a', status: 'done', remaining: 0, deadline: null, duration: null, ownerBootId: EPOCH};
    expect(alarmRinging(base)).toBe(true);
    expect(alarmRinging({...base, physicalDrained: true})).toBe(false);
    expect(alarmKicker(base)).toBe('Timer');
    expect(alarmKicker({...base, name: '  '})).toBe('Timer');
    expect(alarmKicker({...base, name: 'Pasta', duration: 600})).toBe('Pasta · 10 min');
    expect(alarmKicker({...base, duration: 600})).toBe('Timer · 10 min');
    expect(alarmKicker({...base, duration: 600, alerted: true}, new Date(2026, 10, 9, 14, 39).getTime()))
      .toBe('Timer · 10 min · ringede 14.39');
  });
});

// A fake Web Audio: every bell start is recorded with its gain; `state` is what WebKit lets the page do.
class FakeAudioContext {
  static rings: {gain: number; stopped: boolean}[] = [];
  static allowed = true;
  state: AudioContextState = FakeAudioContext.allowed ? 'running' : 'suspended';
  destination = {};
  resume() {
    if (FakeAudioContext.allowed) this.state = 'running';
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({duration: 0.85});
  }
  createGain() {
    const node = {gain: {value: 1}, connect: (next: unknown) => next};
    return node;
  }
  createBufferSource() {
    const ring = {gain: 0, stopped: false};
    return {
      buffer: null,
      connect: (gain: {gain: {value: number}}) => {
        ring.gain = gain.gain.value;
        return gain;
      },
      start: () => {
        FakeAudioContext.rings.push(ring);
      },
      stop: () => {
        ring.stopped = true;
      },
    };
  }
}

describe('the wall’s own timer bell (the old wall’s timer-bell.wav)', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    acknowledged = [];
    started = [];
    refuse = false;
    resetTimerBell();
    resetBell();
    FakeAudioContext.rings = [];
    FakeAudioContext.allowed = true;
    claims = [];
    claimedElsewhere = false;
    // The wall: the Home Assistant Companion app (it claims the bell at once).
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPad) Home Assistant/2026.11.0');
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(new ArrayBuffer(8)))));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // A timer the wall sees running, then ending: the bridge's next read has it finished.
  async function end() {
    running = [{id: 'pasta', name: 'Pasta', seconds_left: 3, state: 'active', duration_seconds: 300}];
    finished = [];
    mount();
    await waitFor(() => {
      expect(fake.ws.some(message => message.type === 'podvoice/timer_subscribe')).toBe(true);
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    running = [];
    finished = [{id: 'pasta', name: 'Pasta', alert_state: 'ringing', physical_stopped: false}];
    act(() => {
      fake.pushAll('podvoice/timer_subscribe');
    });
    transport.resync();
    return screen.findByRole('alertdialog', {name: 'Tiden er gået'});
  }

  it('rings at a modest gain when a timer it saw running ends; »Stop alarm« silences it at once', async () => {
    const user = userEvent.setup();
    await end();
    await waitFor(() => {
      expect(FakeAudioContext.rings).toHaveLength(1);
    });
    expect(FakeAudioContext.rings[0]?.gain).toBeLessThanOrEqual(0.5);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe('assets/audio/timer-bell.wav');
    await user.click(screen.getByRole('button', {name: 'Stop alarm'}));
    expect(FakeAudioContext.rings[0]?.stopped).toBe(true);
    expect(acknowledged).toHaveLength(1);
    await new Promise(resolve => setTimeout(resolve, BELL_EVERY_MS + 200));
    expect(FakeAudioContext.rings).toHaveLength(1);
  }, 10_000);

  it('rings on one screen only: the wall claims the bell; a screen that lost the claim shows the alarm quietly',
    async () => {
    claimedElsewhere = true;
    await end();
    await waitFor(() => {
      expect(claims).toHaveLength(1);
    });
    expect(claims[0]).toMatchObject({action: 'claim_alert', timer_id: 'pasta'});
    expect(String(claims[0]?.sink_id)).toMatch(/^panel:/);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(FakeAudioContext.rings).toHaveLength(0);
    expect(screen.getByRole('alertdialog', {name: 'Tiden er gået'})).toBeTruthy();
  });

  it('the wall rings once it holds the claim', async () => {
    await end();
    await waitFor(() => {
      expect(FakeAudioContext.rings).toHaveLength(1);
    });
    expect(claims).toHaveLength(1);
  });

  it('a timer that ended while Home Assistant was down rings when it is back', async () => {
    finished = [{id: 'missed', name: 'Æg', alert_state: 'pending', physical_stopped: false, missed: true}];
    running = [];
    mount();
    expect(await screen.findByRole('alertdialog', {name: 'Tiden er gået'})).toBeTruthy();
    await waitFor(() => {
      expect(FakeAudioContext.rings).toHaveLength(1);
    });
  });

  it('a finished timer found on opening the page never rings here', async () => {
    finished = [{id: 'old', name: 'Pasta', alert_state: 'ringing', physical_stopped: false}];
    running = [];
    mount();
    expect(await screen.findByRole('alertdialog', {name: 'Tiden er gået'})).toBeTruthy();
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(FakeAudioContext.rings).toHaveLength(0);
  });

  it('a bell that cannot play says so; the alarm stays', async () => {
    FakeAudioContext.allowed = false;
    await end();
    expect(await screen.findByText(SOUND_FAILED, {}, {timeout: 2000})).toBeTruthy();
    expect(FakeAudioContext.rings).toHaveLength(0);
  });

  // Home Assistant goes out of reach while a timer with one second left is known.
  async function loseLink(id: string, state = 'active') {
    running = [{id, name: 'Pasta', seconds_left: 1, state, duration_seconds: 300}];
    finished = [];
    mount();
    await waitFor(() => {
      expect(fake.ws.some(message => message.type === 'podvoice/timer_subscribe')).toBe(true);
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    act(() => { fake.setConnected(false); });
    // Nothing can be fetched any more: the bell is at hand already.
    vi.mocked(fetch).mockImplementation(() => Promise.reject(new Error('offline')));
  }
  const alarmView = () => screen.queryByRole('alertdialog', {name: 'Tiden er gået'});

  it('without Home Assistant the wall rings at 0:00 by itself, says why, and is stopped here; nothing is sent',
    async () => {
      const user = userEvent.setup();
      await loseLink('alone');
      expect(await screen.findByRole('alertdialog', {name: 'Tiden er gået'}, {timeout: 3000})).toBeTruthy();
      expect(screen.getByText(RINGS_ALONE)).toBeTruthy();
      await waitFor(() => { expect(FakeAudioContext.rings).toHaveLength(1); });
      expect(claims).toHaveLength(0);
      const id = 'alone';
      await user.click(screen.getByRole('button', {name: 'Stop alarm'}));
      await waitFor(() => { expect(alarmView()).toBeNull(); });
      expect(FakeAudioContext.rings[0]?.stopped).toBe(true);
      expect(acknowledged).toHaveLength(0);
      // The link is back and the bridge says it finished: heard once already, no second alarm.
      running = [];
      finished = [{id, name: 'Pasta', alert_state: 'ringing', physical_stopped: false}];
      act(() => { fake.setConnected(true); });
      await new Promise(resolve => setTimeout(resolve, 500));
      expect(alarmView()).toBeNull();
      expect(FakeAudioContext.rings).toHaveLength(1);
    }, 15_000);

  it('an alarm still ringing when the link returns stays the same one, and is stopped at the bridge', async () => {
    const user = userEvent.setup();
    await loseLink('alone-back');
    const view = await screen.findByRole('alertdialog', {name: 'Tiden er gået'}, {timeout: 3000});
    const id = 'alone-back';
    running = [];
    finished = [{id, name: 'Pasta', alert_state: 'ringing', physical_stopped: false}];
    act(() => { fake.setConnected(true); });
    await waitFor(() => { expect(screen.queryByText(RINGS_ALONE)).toBeNull(); });
    expect(alarmView()).toBe(view);
    await user.click(screen.getByRole('button', {name: 'Stop alarm'}));
    await waitFor(() => { expect(acknowledged.map(data => data.timer_id)).toEqual([id]); });
  }, 15_000);

  it('a paused timer never rings by itself, and an iPad that refuses sound says so', async () => {
    await loseLink('alone-paused', 'paused');
    await new Promise(resolve => setTimeout(resolve, 1500));
    expect(alarmView()).toBeNull();
    cleanup();
    FakeAudioContext.allowed = false;
    resetBell();
    await loseLink('alone-silent');
    expect(await screen.findByText(`${RINGS_ALONE} ${SOUND_FAILED}`, {}, {timeout: 5000})).toBeTruthy();
  }, 15_000);

  it('rings again every 4 s, and never longer than 5 minutes from its first ring', async () => {
    expect(BELL_EVERY_MS).toBe(4000);
    expect(BELL_MAX_MS).toBe(300_000);
    await end();
    await waitFor(() => {
      expect(FakeAudioContext.rings).toHaveLength(1);
    });
    await waitFor(() => {
      expect(FakeAudioContext.rings).toHaveLength(2);
    }, {timeout: BELL_EVERY_MS + 1000});
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + BELL_MAX_MS);
    await new Promise(resolve => setTimeout(resolve, BELL_EVERY_MS + 300));
    expect(FakeAudioContext.rings).toHaveLength(2);
    vi.restoreAllMocks();
  }, 15_000);

  it('the roast rings although nobody has answered the pasta from six minutes ago', async () => {
    const roast = {id: 'steg', name: 'Steg', seconds_left: 700, state: 'active', duration_seconds: 900};
    running = [{id: 'pasta', name: 'Pasta', seconds_left: 3, state: 'active', duration_seconds: 300}, roast];
    finished = [];
    mount();
    await waitFor(() => {
      expect(fake.ws.some(message => message.type === 'podvoice/timer_subscribe')).toBe(true);
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    const pasta = {id: 'pasta', name: 'Pasta', alert_state: 'requested', physical_stopped: false};
    running = [roast];
    finished = [pasta];
    act(() => { fake.pushAll('podvoice/timer_subscribe'); });
    transport.resync();
    await waitFor(() => { expect(FakeAudioContext.rings).toHaveLength(1); });
    // The pasta rang its five minutes out; the wall is still awake.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + BELL_MAX_MS + 60_000);
    await new Promise(resolve => setTimeout(resolve, BELL_EVERY_MS + 300));
    const before = FakeAudioContext.rings.length;
    running = [];
    finished = [pasta, {...pasta, id: 'steg', name: 'Steg'}];
    act(() => { fake.pushAll('podvoice/timer_subscribe'); });
    transport.resync();
    await new Promise(resolve => setTimeout(resolve, 1500));
    const after = {rings: FakeAudioContext.rings.length > before, claims: claims.map(item => item.timer_id),
      kicker: document.querySelector('#timer-alert-kicker')?.textContent};
    vi.restoreAllMocks();
    expect(after).toEqual({rings: true, claims: ['pasta', 'steg'], kicker: 'Steg'});
  }, 30_000);
});

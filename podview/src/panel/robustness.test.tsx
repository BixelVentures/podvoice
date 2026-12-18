import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {RootBoundary, rootRetryDelay, ScreenBoundary} from './boundary';
import {
  copenhagenClock, DAILY_RELOAD_KEY, frameSummary, installHeartbeat, installIdleHome, installUpkeep,
  micState, reloadForStaleBundle, STALE_RELOAD_KEY,
} from './health';
import {attemptUrl, loadWithRetry, retryDelay} from './loader';
import {RELOAD_EVERY_MS, RELOAD_KEY, RELOAD_STARTUP_MS, reloadAllowed, reloadPage} from './reload';
import {RELOAD_WHY_KEY} from './stall';
import {createWatchdog} from './watchdog';
import {createReporter, errorReport} from './report';
import {createFakeHass} from '../lib/ha/ha-fixture';
import {createHaTransport} from '../lib/ha/transport';
import {createQueryClient} from '../lib/query/client';

let broken = true;
function Fragile({label}: {label: string}) {
  if (broken) throw new Error(`${label} broke`);
  return <p>{label} works</p>;
}

describe('error boundaries', () => {
  afterEach(() => {
    broken = true;
    vi.useRealTimers();
  });

  it('a screen that throws shows »Prøv igen«, reports, and a tap mounts it afresh', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const reports: unknown[] = [];
    const user = userEvent.setup();
    render(
      <>
        <ScreenBoundary name="lights" onReport={report => reports.push(report)}>
          <Fragile label="Lys" />
        </ScreenBoundary>
        <p>Hjem stays</p>
      </>,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Skærmen kunne ikke vises')).toBeTruthy();
    expect(screen.getByText('Hjem stays')).toBeTruthy();
    expect(reports).toEqual([expect.objectContaining({kind: 'boundary', message: 'exception'})]);
    broken = false;
    await user.click(screen.getByRole('button', {name: 'Prøv igen'}));
    expect(screen.getByText('Lys works')).toBeTruthy();
  });

  it('the root boundary remounts the shell by itself after a growing pause', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers();
    const reports: unknown[] = [];
    render(
      <RootBoundary onReport={report => reports.push(report)}>
        <Fragile label="Shell" />
      </RootBoundary>,
    );
    expect(screen.getByText('PodView genstarter visningen …')).toBeTruthy();
    expect(reports).toHaveLength(1);
    broken = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(rootRetryDelay(1));
    });
    expect(screen.getByText('Shell works')).toBeTruthy();
    expect([1, 2, 3, 6, 9].map(rootRetryDelay)).toEqual([1000, 2000, 4000, 30_000, 30_000]);
  });

  it('a remount mounts the children afresh (their state is new)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    let fail = false;
    function Counter() {
      const [count, setCount] = useState(0);
      if (fail) throw new Error('boom');
      return <button type="button" onClick={() => { setCount(count + 1); }}>{`count ${String(count)}`}</button>;
    }
    const view = render(<RootBoundary delay={() => 10}><Counter /></RootBoundary>);
    await user.click(screen.getByRole('button', {name: 'count 0'}));
    expect(screen.getByRole('button', {name: 'count 1'})).toBeTruthy();
    fail = true;
    view.rerender(<RootBoundary delay={() => 10}><Counter /></RootBoundary>);
    fail = false;
    await user.click(screen.getByRole('button', {name: 'Prøv igen nu'}));
    expect(screen.getByRole('button', {name: 'count 0'})).toBeTruthy();
  });
});

describe('heartbeat watchdog', () => {
  function clock() {
    let now = 0;
    let visible = true;
    let tick: () => void = () => undefined;
    const stale = vi.fn();
    const dog = createWatchdog({
      onStale: stale,
      now: () => now,
      visible: () => visible,
      staleMs: 20_000,
      checkMs: 5000,
      setInterval: handler => {
        tick = handler;
        return 1;
      },
      clearInterval: () => undefined,
    });
    dog.start();
    const advance = (ms: number) => {
      for (let step = 0; step < ms; step += 5000) {
        now += 5000;
        tick();
      }
    };
    return {dog, stale, advance, setVisible: (value: boolean) => { visible = value; }, jump: (ms: number) => {
      now += ms;
      tick();
    }};
  }

  it('rebuilds when React stops committing while the page is visible', () => {
    const {dog, stale, advance} = clock();
    for (let i = 0; i < 10; i += 1) {
      advance(5000);
      dog.beat();
    }
    expect(stale).not.toHaveBeenCalled();
    advance(25_000);
    expect(stale).toHaveBeenCalledTimes(1);
    // Once per silence: the clock restarts after a rebuild.
    advance(10_000);
    expect(stale).toHaveBeenCalledTimes(1);
  });

  it('never judges the first minute after start (a slow cold start is busy, not wedged)', () => {
    const {stale, advance} = clock();
    advance(55_000);
    expect(stale).not.toHaveBeenCalled();
    advance(10_000);
    expect(stale).toHaveBeenCalledTimes(1);
  });

  it('never judges a hidden page or one the iPad suspended', () => {
    const {stale, advance, setVisible, jump} = clock();
    setVisible(false);
    advance(60_000);
    expect(stale).not.toHaveBeenCalled();
    setVisible(true);
    jump(10 * 60_000);
    expect(stale).not.toHaveBeenCalled();
    advance(15_000);
    expect(stale).not.toHaveBeenCalled();
  });
});

describe('stale bundle', () => {
  const memory = () => {
    const values = new Map<string, string>();
    return {getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => {
      values.set(key, value);
    }};
  };
  const stale = {expected_bundle: 'new123', stale: true};

  it('reloads once when HA says the wall runs an old bundle and nobody uses it', () => {
    const storage = memory();
    const reload = vi.fn();
    const args = {running: 'old999', storage, reload};
    expect(reloadForStaleBundle({...args, answer: {expected_bundle: 'old999', stale: false}, idle: () => true}))
      .toBe(false);
    // In use: the next beat asks again.
    expect(reloadForStaleBundle({...args, answer: stale, idle: () => false})).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(reloadForStaleBundle({...args, answer: stale, idle: () => true})).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(STALE_RELOAD_KEY)).toBe('new123');
    // The reload still got the old bundle (a cache): no loop.
    expect(reloadForStaleBundle({...args, answer: stale, idle: () => true})).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    // A later, newer bundle may reload once more.
    expect(reloadForStaleBundle({...args, answer: {expected_bundle: 'newer', stale: true}, idle: () => true}))
      .toBe(true);
  });

  it('without storage (private mode) it never reloads', () => {
    const reload = vi.fn();
    expect(reloadForStaleBundle({answer: stale, running: 'old', idle: () => true, storage: null, reload})).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('hands HA\'s answer to each beat on', async () => {
    vi.useFakeTimers();
    try {
      const fake = createFakeHass();
      const source = createHaTransport(createQueryClient());
      source.setHass(fake.hass);
      const answers: unknown[] = [];
      const stop = installHeartbeat({
        info: () => ({bundle: 'old', room: null, screen: 'home'}),
        seconds: () => 60,
        onAnswer: answer => answers.push(answer),
        source,
      });
      await vi.advanceTimersByTimeAsync(1600);
      expect(answers).toEqual([{expected_bundle: null, stale: false}]);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the wall’s upkeep reloads', () => {
  const store = () => {
    const values = new Map<string, string>();
    return {getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => {
      values.set(key, value);
    }};
  };
  // 03.30 in Copenhagen (UTC+1 in November).
  const NIGHT = Date.parse('2026-11-29T02:30:00Z');

  it('reloads once after 04.00, only while it is safe (Ro, untouched, linked, nothing on its way)', () => {
    let at = NIGHT;
    let safe = false;
    const reload = vi.fn();
    const storage = store();
    const upkeep = installUpkeep({safe: () => safe, touchedAt: () => 0, blank: () => false, reload, storage,
      now: () => at, visible: () => true, checkMs: 1_000_000});
    try {
      upkeep.check();
      expect(reload).not.toHaveBeenCalled();
      at = Date.parse('2026-11-29T03:05:00Z');
      expect(copenhagenClock(at)).toEqual({day: '2026-11-29', hour: 4});
      // Someone uses the wall: it waits.
      upkeep.check();
      expect(reload).not.toHaveBeenCalled();
      safe = true;
      upkeep.check();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledWith('daily');
      expect(storage.getItem(DAILY_RELOAD_KEY)).toBe('2026-11-29');
      upkeep.check();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      upkeep.dispose();
    }
  });

  it('a page started after 04.00 waits for tomorrow', () => {
    const reload = vi.fn();
    const upkeep = installUpkeep({safe: () => true, touchedAt: () => 0, blank: () => false, reload, storage: store(),
      now: () => Date.parse('2026-11-29T09:00:00Z'), visible: () => true, checkMs: 1_000_000});
    upkeep.check();
    upkeep.dispose();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a blank screen for 5 s reloads, but never while a finger is on it, and not again within 10 min', () => {
    let at = Date.parse('2026-11-29T09:00:00Z');
    let touched = 0;
    const reload = vi.fn();
    const upkeep = installUpkeep({safe: () => false, touchedAt: () => touched, blank: () => true, reload,
      storage: store(), now: () => at, visible: () => true, checkMs: 1_000_000});
    try {
      upkeep.check();
      at += 4000;
      upkeep.check();
      expect(reload).not.toHaveBeenCalled();
      touched = at;
      at += 2000;
      upkeep.check();
      expect(reload).not.toHaveBeenCalled();
      at += 5000;
      upkeep.check();
      expect(reload).toHaveBeenCalledTimes(1);
      at += 60_000;
      upkeep.check();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      upkeep.dispose();
    }
  });

  it('a root that goes silent again soon after the watchdog rebuilt it reloads the page', () => {
    let at = Date.parse('2026-11-29T09:00:00Z');
    const reload = vi.fn();
    const upkeep = installUpkeep({safe: () => false, touchedAt: () => 0, blank: () => false, reload,
      storage: store(), now: () => at, visible: () => true, checkMs: 1_000_000});
    upkeep.rebuilt();
    expect(reload).not.toHaveBeenCalled();
    at += 30_000;
    upkeep.rebuilt();
    upkeep.dispose();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('the panel reloads HA’s page, never its own iframe', () => {
  // HA writes the panel's iframe (document.write): the iframe's URL is HA's page, and in WebKit its own reload loads
  // all of Home Assistant into the iframe (a page in a page, the wall's freeze). Only the top window is reloaded.
  const page = () => {
    const values = new Map<string, string>();
    const storage = {getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => {
      values.set(key, value);
    }};
    const top = {location: {href: 'https://ha.local/podview', reload: vi.fn()}};
    const frame = {location: {href: 'https://ha.local/podview', reload: vi.fn()}, top, localStorage: storage};
    return {win: frame as unknown as Window, top, frame, storage};
  };
  const started = Date.parse('2026-11-30T07:00:00Z');

  it('reloads the top window, at most once every 10 minutes, and never in the first two minutes', () => {
    const {win, top, frame, storage} = page();
    expect(reloadPage({win, startedAt: started, now: started + 30_000})).toBe(false);
    expect(reloadPage({win, startedAt: started, now: started + RELOAD_STARTUP_MS - 1})).toBe(false);
    expect(top.location.reload).not.toHaveBeenCalled();
    const first = started + RELOAD_STARTUP_MS;
    expect(reloadPage({win, startedAt: started, now: first})).toBe(true);
    expect(top.location.reload).toHaveBeenCalledTimes(1);
    expect(frame.location.reload).not.toHaveBeenCalled();
    expect(storage.getItem(RELOAD_KEY)).toBe(String(first));
    // Why it reloaded, for the next load's flight recorder (stall.ts).
    expect(JSON.parse(storage.getItem(RELOAD_WHY_KEY) ?? '{}')).toEqual({at: first, why: 'panel'});
    // The page that came back (a new start long ago) still waits for the 10 minutes since the last reload.
    expect(reloadAllowed({win, startedAt: 0, now: first + RELOAD_EVERY_MS - 1})).toBe(false);
    expect(reloadPage({win, startedAt: 0, now: first + RELOAD_EVERY_MS})).toBe(true);
    expect(top.location.reload).toHaveBeenCalledTimes(2);
    expect(frame.location.reload).not.toHaveBeenCalled();
  });

  it('keeps the reason it is given (the upkeep\'s, a stale bundle) for the next load', () => {
    const {win, storage} = page();
    reloadPage({win, startedAt: 0, now: started, why: 'upkeep-daily'});
    expect(JSON.parse(storage.getItem(RELOAD_WHY_KEY) ?? '{}')).toEqual({at: started, why: 'upkeep-daily'});
  });

  it('without storage, or without a reachable HA page, nothing reloads', () => {
    const {win, top} = page();
    expect(reloadPage({win, storage: null, startedAt: 0, now: started})).toBe(false);
    const closed = {location: {reload: vi.fn()}, get top(): never {
      throw new Error('cross-origin');
    }, localStorage: page().storage} as unknown as Window;
    expect(reloadPage({win: closed, startedAt: 0, now: started})).toBe(false);
    expect(top.location.reload).not.toHaveBeenCalled();
  });

  it('the upkeep asks the gate before it marks a reload', () => {
    let at = Date.parse('2026-11-29T09:00:00Z');
    let allowed = false;
    const reload = vi.fn();
    const values = new Map<string, string>();
    const upkeep = installUpkeep({safe: () => false, touchedAt: () => 0, blank: () => true, reload, allowed: () => allowed,
      storage: {getItem: key => values.get(key) ?? null, setItem: (key, value) => {
        values.set(key, value);
      }}, now: () => at, visible: () => true, checkMs: 1_000_000});
    try {
      upkeep.check();
      at += 6000;
      upkeep.check();
      expect(reload).not.toHaveBeenCalled();
      expect(values.size).toBe(0);
      allowed = true;
      at += 5000;
      upkeep.check();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      upkeep.dispose();
    }
  });
});

describe('loader', () => {
  it('retries a failed import with backoff and a fresh URL, until it loads', async () => {
    const urls: string[] = [];
    const waits: number[] = [];
    const bundle = new URL('https://ha.local/podvoice_static/frontend/0123456789ab/podview-panel.js');
    let failures = 3;
    await loadWithRetry(
      attempt => {
        urls.push(attemptUrl(bundle, attempt));
        return failures-- > 0 ? Promise.reject(new TypeError('Importing a module script failed.')) : Promise.resolve();
      },
      {wait: ms => { waits.push(ms); return Promise.resolve(); }},
    );
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(urls).toEqual([bundle.href, `${bundle.href}?retry=1`, `${bundle.href}?retry=2`, `${bundle.href}?retry=3`]);
    expect([7, 20].map(retryDelay)).toEqual([30_000, 30_000]);
  });

  it('a wake-up (network back, page shown) retries at once', async () => {
    vi.useFakeTimers();
    let resume: () => void = () => undefined;
    let attempts = 0;
    const done = loadWithRetry(() => (++attempts < 2 ? Promise.reject(new Error('busy')) : Promise.resolve()), {
      wake: next => { resume = next; return () => undefined; },
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toBe(1);
    resume();
    await done;
    expect(attempts).toBe(2);
    vi.useRealTimers();
  });
});

describe('reports to HA', () => {
  function setup() {
    const transport = createHaTransport(createQueryClient());
    const fake = createFakeHass({onChange: hass => { transport.setHass(hass); }});
    transport.setHass(fake.hass);
    let now = 0;
    const context = () => ({bundle: 'abc', room: 'kokken'});
    const reporter = createReporter({source: transport, now: () => now, context});
    return {fake, reporter, step: (ms: number) => { now += ms; }};
  }

  it('removes error text, locations and context before queueing or throttling', () => {
    const {fake, reporter, step} = setup();
    const report = errorReport('error', new TypeError('private'), 'private URL and stack');
    expect(report).toEqual({kind: 'error', message: 'type_error'});
    reporter.report(report);
    reporter.report(errorReport('error', new TypeError('another private message')));
    expect(fake.ws).toEqual([{type: 'podvoice/panel_report', kind: 'error', message: 'type_error', bundle: 'abc'}]);
    reporter.report({kind: 'error', message: 'private', detail: 'private stack'});
    for (const error of [1, {}, new SyntaxError(), new Error(), false, null]) {
      reporter.report(errorReport('error', error));
    }
    expect(fake.ws).toHaveLength(6);
    expect(JSON.stringify(fake.ws)).not.toMatch(/private|kokken/);
    step(61_000);
    reporter.report(report);
    expect(fake.ws).toHaveLength(7);
  });

  it('keeps what happened while HA was away and sends it when the link is back', () => {
    const {fake, reporter} = setup();
    fake.setConnected(false);
    reporter.report({kind: 'remount', message: 'React root rebuilt (watchdog)'});
    expect(fake.ws).toHaveLength(0);
    expect(reporter.pending()).toBe(1);
    fake.setConnected(true);
    reporter.flush();
    expect(fake.ws.map(message => message.kind)).toEqual(['remount']);
  });

  it('folds the frame meter sessions into one line', () => {
    expect(frameSummary([])).toBeNull();
    expect(frameSummary([{kind: 'push', frames: 40, over34: 1, maxFrameMs: 38.2, p95FrameMs: 17.1},
      {kind: 'tap', frames: 10, over34: 0, maxFrameMs: 16.9, p95FrameMs: 16.8}])).toBe(
      '2 touches (push,tap): 50 frames, 1 over 34 ms, worst 38.2 ms, worst p95 17.1 ms');
  });
});

describe('idle return to Hjem', () => {
  it('fires after the configured quiet time; a touch starts it again; 0 turns it off', () => {
    vi.useFakeTimers();
    const idle = vi.fn();
    const stop = installIdleHome({seconds: () => 120, onIdle: idle});
    vi.advanceTimersByTime(100_000);
    window.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(100_000);
    expect(idle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20_000);
    expect(idle).toHaveBeenCalledTimes(1);
    stop();
    const off = installIdleHome({seconds: () => 0, onIdle: idle});
    vi.advanceTimersByTime(10 * 60_000);
    expect(idle).toHaveBeenCalledTimes(1);
    off();
    vi.useRealTimers();
  });

  it('a scroll or the wheel starts it again too; it waits while busy (a dialog, a command) or a finger is down',
    () => {
      vi.useFakeTimers();
      const idle = vi.fn();
      let busy = false;
      const stop = installIdleHome({seconds: () => 120, onIdle: idle, busy: () => busy});
      vi.advanceTimersByTime(100_000);
      document.body.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(100_000);
      window.dispatchEvent(new Event('wheel'));
      vi.advanceTimersByTime(100_000);
      expect(idle).not.toHaveBeenCalled();
      // A »Lås op?« is open: it waits another window, and goes once it is closed.
      busy = true;
      vi.advanceTimersByTime(20_000 + 120_000);
      expect(idle).not.toHaveBeenCalled();
      busy = false;
      vi.advanceTimersByTime(120_000);
      expect(idle).toHaveBeenCalledTimes(1);
      // A finger held down: one more window (a lift the page never heard ends with it).
      window.dispatchEvent(Object.assign(new Event('pointerdown'), {pointerId: 7}));
      vi.advanceTimersByTime(120_000);
      expect(idle).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(120_000);
      expect(idle).toHaveBeenCalledTimes(2);
      stop();
      vi.useRealTimers();
    });
});

describe('HA’s page around the panel', () => {
  it('neither scrolls nor overscrolls while the panel is there, and is put back as it was', async () => {
    const {installHostLock} = await import('./host-lock');
    document.body.style.setProperty('overflow', 'auto');
    try {
      // The panel's iframe: its parent is HA's page (here the test's window).
      const inner = Object.assign(new EventTarget(), {parent: window, document}) as unknown as Window;
      const release = installHostLock(inner);
      expect(document.documentElement.style.getPropertyValue('overscroll-behavior')).toBe('none');
      expect(document.body.style.getPropertyValue('overflow')).toBe('hidden');
      const move = new Event('touchmove', {cancelable: true});
      Object.defineProperty(move, 'touches', {value: [{}]});
      window.dispatchEvent(move);
      expect(move.defaultPrevented).toBe(true);
      release();
      expect(document.body.style.getPropertyValue('overflow')).toBe('auto');
      expect(document.documentElement.style.getPropertyValue('overscroll-behavior')).toBe('');
      // The panel's own page (no HA around it) is left alone.
      installHostLock(window)();
      expect(document.documentElement.style.getPropertyValue('overscroll-behavior')).toBe('');
    } finally {
      document.body.style.removeProperty('overflow');
    }
  });
});

describe('the wall’s microphone probe (6 Dec: a long press on Svar)', () => {
  const win = (secure: boolean, media: unknown, query: () => Promise<{state: string}>) =>
    ({isSecureContext: secure, navigator: {mediaDevices: media, permissions: {query}}}) as unknown as Window;
  const getUserMedia = () => undefined;

  it('says why it could not, or the permission’s state, and never asks', async () => {
    const asked = vi.fn(getUserMedia);
    expect(await micState(win(false, {getUserMedia: asked}, () => Promise.resolve({state: 'granted'}))))
      .toBe('insecure');
    expect(await micState(win(true, undefined, () => Promise.resolve({state: 'granted'})))).toBe('no_api');
    for (const state of ['granted', 'prompt', 'denied'] as const) {
      expect(await micState(win(true, {getUserMedia: asked}, () => Promise.resolve({state})))).toBe(state);
    }
    expect(await micState(win(true, {getUserMedia: asked}, () => Promise.reject(new TypeError('microphone')))))
      .toBe('unknown');
    expect(asked).not.toHaveBeenCalled();
  });
});

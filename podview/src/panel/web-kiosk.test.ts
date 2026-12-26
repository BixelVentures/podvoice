import {afterEach, expect, it, vi} from 'vitest';
import * as faults from '../lib/diagnostics/faults';
import {DAILY_RELOAD_KEY, installUpkeep} from './health';
import {getWebKioskSnapshot, installWebKiosk, setWebKiosk, subscribeWebKiosk} from './web-kiosk';

const cleanup: (() => void)[] = [];

function panel(initial = false) {
  const hass = {kioskMode: initial};
  const ha = Object.assign(document.createElement('home-assistant'), {hass});
  const container = document.createElement('ha-panel-custom');
  document.body.append(ha);
  ha.append(container);
  history.replaceState(null, '', '/podview');
  const sent: boolean[] = [];
  const received = (event: Event) => {
    hass.kioskMode = (event as CustomEvent<{enable: boolean}>).detail.enable;
    sent.push(hass.kioskMode);
  };
  window.addEventListener('hass-kiosk-mode', received);
  cleanup.push(() => {
    window.removeEventListener('hass-kiosk-mode', received);
    ha.remove();
  });
  const attach = () => {
    // Happy DOM disables iframe navigation, so use a connected node with the same tag name.
    const frame = document.createElement('div');
    Object.defineProperty(frame, 'localName', {value: 'iframe'});
    container.append(frame);
    const win = Object.assign(new EventTarget(), {
      frameElement: frame, parent: window, localStorage, document: Object.assign(new EventTarget(), {hidden: false}),
    }) as unknown as Window;
    const stop = installWebKiosk(win);
    cleanup.push(stop);
    return {stop, frame, win};
  };
  return {attach, hass, sent};
}

afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
  history.replaceState(null, '', '/');
  localStorage.clear();
  vi.restoreAllMocks();
});

it('opts in per browser, not on app switching, and returns HA to its prior setting on navigation', () => {
  const {attach, sent} = panel();
  const {win, stop} = attach();
  expect(getWebKioskSnapshot()).toEqual({available: true, enabled: false, wake: 'off'});
  const notify = vi.fn();
  const unsubscribe = subscribeWebKiosk(notify);
  cleanup.push(unsubscribe);
  setWebKiosk(true);
  setWebKiosk(true);
  expect(getWebKioskSnapshot().enabled).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
  for (const type of ['blur', 'visibilitychange', 'focus', 'pageshow']) {
    win.dispatchEvent(new Event(type));
    window.dispatchEvent(new Event(type));
  }
  expect(sent).toEqual([true]);
  history.replaceState(null, '', '/lovelace');
  window.dispatchEvent(new Event('location-changed'));
  expect(sent).toEqual([true, false]);
  setWebKiosk(false);
  history.replaceState(null, '', '/podview/');
  window.dispatchEvent(new Event('popstate'));
  expect(sent).toEqual([true, false, true]);
  stop();
  expect(sent.at(-1)).toBe(false);
  attach();
  expect(sent.at(-1)).toBe(true);
  setWebKiosk(false);
  expect(sent.at(-1)).toBe(false);
  expect(getWebKioskSnapshot()).toEqual({available: true, enabled: false, wake: 'off'});
});

it('leaves existing kiosk and a later Companion kiosk request alone, keeping the local switch usable', () => {
  const {attach, sent, hass} = panel(true);
  const {stop} = attach();
  setWebKiosk(true);
  setWebKiosk(false);
  expect(sent).toEqual([]);
  expect(hass.kioskMode).toBe(true);
  hass.kioskMode = false;
  setWebKiosk(true);
  window.dispatchEvent(new CustomEvent('hass-kiosk-mode', {detail: {enable: true}}));
  setWebKiosk(false);
  stop();
  expect(sent).toEqual([true, true]);
  expect(hass.kioskMode).toBe(true);
});

it('hands over to a replacement frame without flashing the sidebar and releases on detach', async () => {
  const {attach, sent} = panel();
  const first = attach();
  setWebKiosk(true);
  const next = attach();
  first.stop();
  expect(sent).toEqual([true]);
  next.frame.remove();
  await vi.waitFor(() => { expect(sent).toEqual([true, false]); });
  expect(getWebKioskSnapshot().available).toBe(false);
});

it('does not send kiosk events from a regular tab or a different HA route', () => {
  const {attach, sent} = panel();
  cleanup.push(installWebKiosk(window));
  setWebKiosk(true);
  history.replaceState(null, '', '/podview-test');
  attach();
  setWebKiosk(true);
  expect(sent).toEqual([]);
  expect(getWebKioskSnapshot().available).toBe(false);
});

it('keeps the local opt-in when Companion gives the sidebar back', async () => {
  const {attach, sent, hass} = panel(true);
  const {stop} = attach();
  setWebKiosk(true);
  expect(sent).toEqual([]);
  window.dispatchEvent(new CustomEvent('hass-kiosk-mode', {detail: {enable: false}}));
  await Promise.resolve();
  expect(hass.kioskMode).toBe(true);
  expect(sent).toEqual([false, true]);
  stop();
  expect(sent).toEqual([false, true, false]);
});

it('works for the current page if private browsing blocks storage', () => {
  const {attach, sent} = panel();
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  attach();
  setWebKiosk(true);
  setWebKiosk(false);
  expect(sent).toEqual([true, false]);
});

function screenLock() {
  const lock = Object.assign(new EventTarget(), {
    released: false,
    release: vi.fn(() => {
      lock.released = true;
      lock.dispatchEvent(new Event('release'));
      return Promise.resolve();
    }),
  });
  return lock;
}

function mockWakeLock() {
  const request = vi.fn<(kind: string) => Promise<ReturnType<typeof screenLock>>>();
  const original = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
  Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {request}});
  cleanup.push(() => {
    if (original) Object.defineProperty(navigator, 'wakeLock', original);
    else Reflect.deleteProperty(navigator, 'wakeLock');
  });
  return request;
}

const wake = () => getWebKioskSnapshot().wake;

it.each(['held', 'activation'] as const)('defers only daily maintenance on iPad during %s', async state => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPad');
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Home Assistant/2026.12');
  const request = mockWakeLock();
  if (state === 'held') request.mockResolvedValueOnce(screenLock());
  else request.mockRejectedValueOnce(new DOMException('Tap first', 'NotAllowedError'));
  panel().attach();
  let at = Date.parse('2026-12-20T02:55:00Z');
  let blank = false;
  const reload = vi.fn();
  const upkeep = installUpkeep({safe: () => true, touchedAt: () => 0, blank: () => blank, reload,
    storage: localStorage, now: () => at, visible: () => true});
  cleanup.push(upkeep.dispose);
  setWebKiosk(true);
  at += 600_000;
  expect(wake()).toBe('pending');
  upkeep.check();
  expect(reload).not.toHaveBeenCalled();
  await vi.waitFor(() => { expect(wake()).toBe(state); });
  upkeep.check();
  expect(reload).not.toHaveBeenCalled();
  expect(localStorage.getItem(DAILY_RELOAD_KEY)).toBeNull();
  blank = true;
  upkeep.check();
  at += 5000;
  upkeep.check();
  expect(reload.mock.calls).toEqual([['blank']]);
  blank = false;
  setWebKiosk(false);
  upkeep.check();
  expect(reload).toHaveBeenLastCalledWith('daily');
});

it('still performs daily maintenance on a desktop kiosk with a held lock', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0');
  mockWakeLock().mockResolvedValueOnce(screenLock());
  panel().attach();
  setWebKiosk(true);
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  let at = Date.parse('2026-12-20T02:55:00Z');
  const reload = vi.fn();
  const upkeep = installUpkeep({safe: () => true, touchedAt: () => 0, blank: () => false, reload,
    storage: localStorage, now: () => at, visible: () => true});
  cleanup.push(upkeep.dispose);
  at += 600_000;
  upkeep.check();
  expect(reload.mock.calls).toEqual([['daily']]);
});

it('holds the screen only for the visible opted-in panel, including after app return and navigation', async () => {
  const request = mockWakeLock();
  const locks = [screenLock(), screenLock(), screenLock(), screenLock()] as const;
  for (const lock of locks) request.mockResolvedValueOnce(lock);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const {attach, sent} = panel();
  const {stop} = attach();
  expect(request).not.toHaveBeenCalled();
  setWebKiosk(true);
  expect(request).toHaveBeenCalledWith('screen');
  expect(wake()).toBe('pending');
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  expect(locks[0].release).toHaveBeenCalledTimes(1);
  expect(wake()).toBe('off');
  expect(sent).toEqual([true]);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  window.dispatchEvent(new Event('pageshow'));
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  expect(request).toHaveBeenCalledTimes(2);
  history.replaceState(null, '', '/lovelace');
  window.dispatchEvent(new Event('location-changed'));
  expect(locks[1].release).toHaveBeenCalledTimes(1);
  expect(wake()).toBe('off');
  history.replaceState(null, '', '/podview');
  window.dispatchEvent(new Event('popstate'));
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  setWebKiosk(false);
  expect(locks[2].release).toHaveBeenCalledTimes(1);
  expect(wake()).toBe('off');
  setWebKiosk(true);
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  stop();
  window.dispatchEvent(new Event('focus'));
  expect(locks[3].release).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(4);
  expect(wake()).toBe('off');
});

it('reports a rejected or revoked lock without a request loop and retries on return', async () => {
  const request = mockWakeLock();
  const lock = screenLock();
  request.mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce(lock);
  panel().attach();
  setWebKiosk(true);
  await vi.waitFor(() => { expect(wake()).toBe('unavailable'); });
  window.dispatchEvent(new Event('location-changed'));
  expect(request).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  await lock.release();
  expect(wake()).toBe('unavailable');
  window.dispatchEvent(new Event('location-changed'));
  expect(request).toHaveBeenCalledTimes(2);
  expect(getWebKioskSnapshot().enabled).toBe(true);
});

it('discards a late grant after cleanup, even when the new panel is already visible', async () => {
  const request = mockWakeLock();
  const late = screenLock();
  let grant!: (lock: typeof late) => void;
  request.mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
  const {attach} = panel();
  const {stop} = attach();
  setWebKiosk(true);
  window.dispatchEvent(new Event('focus'));
  expect(request).toHaveBeenCalledTimes(1);
  stop();
  request.mockResolvedValueOnce(screenLock());
  attach();
  grant(late);
  await vi.waitFor(() => { expect(late.release).toHaveBeenCalledTimes(1); });
  expect(wake()).toBe('held');
});

it('reports an unsupported host without disabling kiosk', () => {
  mockWakeLock();
  Object.defineProperty(navigator, 'wakeLock', {value: undefined});
  const {attach, sent} = panel();
  attach();
  setWebKiosk(true);
  expect(wake()).toBe('unavailable');
  expect(sent).toEqual([true]);
});

it('waits out a pending request across a lock and reopens exactly once on return', async () => {
  const request = mockWakeLock();
  const stale = screenLock();
  let grant!: (lock: typeof stale) => void;
  request.mockReturnValueOnce(new Promise(resolve => { grant = resolve; })).mockResolvedValueOnce(screenLock());
  const {win} = panel().attach();
  setWebKiosk(true);
  win.dispatchEvent(new Event('pagehide'));
  expect(wake()).toBe('off');
  win.dispatchEvent(new Event('pageshow'));
  window.dispatchEvent(new Event('focus'));
  expect(wake()).toBe('pending');
  expect(request).toHaveBeenCalledTimes(1);
  grant(stale);
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  expect(stale.release).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
});

function interact(win: Window, type = 'pointerup') {
  const event = Object.defineProperty(new Event(type, {cancelable: true}), 'isTrusted', {value: true});
  win.document.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
}

it('recovers a cold WebKit denial on the first real touch without taking the touch from Ro', async () => {
  const lock = screenLock();
  const request = mockWakeLock().mockRejectedValueOnce(new DOMException('Gesture', 'NotAllowedError'))
    .mockResolvedValueOnce(lock);
  localStorage.setItem('podview.web-kiosk.v1', '1');
  const {win, stop} = panel().attach();
  await vi.waitFor(() => { expect(wake()).toBe('activation'); });
  win.document.dispatchEvent(new Event('pointerup'));
  window.dispatchEvent(new Event('location-changed'));
  expect(request).toHaveBeenCalledTimes(1);
  const open = vi.fn();
  win.document.addEventListener('pointerup', open);
  interact(win);
  expect(open).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
  interact(win, 'touchend');
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  expect(request).toHaveBeenCalledTimes(2);
  stop();
  interact(win);
  expect(lock.release).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([
  ['AbortError', 'wake_unavailable'],
  ['NotAllowedError', 'wake_denied'],
] as const)('reports %s after activation and clears the right fault on recovery', async (error, fault) => {
  vi.useFakeTimers();
  try {
    const report = vi.spyOn(faults, 'recordDeviceFault');
    const request = mockWakeLock().mockRejectedValueOnce(new DOMException('Gesture', 'NotAllowedError'))
      .mockRejectedValueOnce(new DOMException('Failed', error)).mockResolvedValueOnce(screenLock());
    const {win} = panel().attach();
    setWebKiosk(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(report).toHaveBeenLastCalledWith('wake_activation_needed');
    interact(win);
    await vi.advanceTimersByTimeAsync(1);
    expect(report).toHaveBeenLastCalledWith(fault);
    expect(wake()).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(600);
    if (error === 'NotAllowedError') {
      expect(request).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(3000);
      interact(win);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(request).toHaveBeenCalledTimes(3);
    expect(wake()).toBe('held');
    expect(report).toHaveBeenCalledWith(fault, false);
    expect(report).toHaveBeenCalledWith('wake_activation_needed', false);
  } finally { vi.useRealTimers(); }
});

it('does not keep asking on each press after a real denial or a revoked lock', async () => {
  const request = mockWakeLock().mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
  const {win} = panel().attach();
  setWebKiosk(true);
  await vi.waitFor(() => { expect(wake()).toBe('activation'); });
  interact(win, 'keydown');
  await vi.waitFor(() => { expect(wake()).toBe('unavailable'); });
  interact(win);
  interact(win, 'click');
  expect(request).toHaveBeenCalledTimes(2);
});

it('resumes fullscreen on drawer close and recovers a lost lock while visible', async () => {
  vi.useFakeTimers();
  try {
    const lock = screenLock();
    const request = mockWakeLock().mockResolvedValueOnce(lock).mockResolvedValueOnce(screenLock());
    const {hass, attach} = panel();
    attach();
    setWebKiosk(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(wake()).toBe('held');
    hass.kioskMode = false;
    document.dispatchEvent(new Event('hass-drawer-closed'));
    await vi.advanceTimersByTimeAsync(1);
    expect(hass.kioskMode).toBe(true);
    await lock.release();
    await vi.advanceTimersByTimeAsync(601);
    expect(wake()).toBe('held');
    expect(request).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('recovers once when HA checks a released lock before its release event arrives', async () => {
  vi.useFakeTimers();
  try {
    const lock = screenLock();
    const request = mockWakeLock().mockResolvedValueOnce(lock).mockResolvedValueOnce(screenLock());
    panel().attach();
    setWebKiosk(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(wake()).toBe('held');
    lock.released = true;
    window.dispatchEvent(new Event('location-changed'));
    expect(wake()).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(601);
    expect(wake()).toBe('held');
    lock.dispatchEvent(new Event('release'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(wake()).toBe('held');
    expect(request).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('bounds a stuck request and ignores its late result after recovery', async () => {
  vi.useFakeTimers();
  try {
    const late = screenLock();
    let grant!: (lock: typeof late) => void;
    const request = mockWakeLock().mockReturnValueOnce(new Promise(resolve => { grant = resolve; }))
      .mockResolvedValueOnce(screenLock());
    panel().attach();
    setWebKiosk(true);
    await vi.advanceTimersByTimeAsync(5101);
    expect(wake()).toBe('held');
    grant(late);
    await vi.advanceTimersByTimeAsync(1);
    expect(late.released).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(wake()).toBe('held');
  } finally { vi.useRealTimers(); }
});

it.each([false, true])('uses the first touch during a pending automatic request (prior activation %s)', async active => {
  const prior = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
  Object.defineProperty(navigator, 'userActivation', {configurable: true, value: {isActive: active}});
  cleanup.push(() => {
    if (prior) Object.defineProperty(navigator, 'userActivation', prior);
    else Reflect.deleteProperty(navigator, 'userActivation');
  });
  const lock = screenLock();
  let decline!: (error: Error) => void;
  const request = mockWakeLock().mockReturnValueOnce(new Promise((_, reject) => { decline = reject; }))
    .mockResolvedValueOnce(lock);
  localStorage.setItem('podview.web-kiosk.v1', '1');
  const {win, stop} = panel().attach();
  expect(wake()).toBe('pending');
  win.document.dispatchEvent(new Event('pointerup'));
  expect(request).toHaveBeenCalledTimes(1);
  const open = vi.fn();
  win.document.addEventListener('pointerup', open);
  interact(win);
  interact(win, 'touchend');
  interact(win, 'click');
  expect(open).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(2);
  decline(new DOMException('Gesture', 'NotAllowedError'));
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  expect(request).toHaveBeenCalledTimes(2);
  stop();
  expect(lock.release).toHaveBeenCalledTimes(1);
});

it('accepts a new touch after app switching and releases the previous visit’s late grant', async () => {
  const late = screenLock();
  const current = screenLock();
  let grant!: (lock: typeof late) => void;
  const request = mockWakeLock().mockRejectedValueOnce(new DOMException('Gesture', 'NotAllowedError'))
    .mockReturnValueOnce(new Promise(resolve => { grant = resolve; })).mockResolvedValueOnce(current);
  const {win, stop} = panel().attach();
  setWebKiosk(true);
  await vi.waitFor(() => { expect(wake()).toBe('activation'); });
  interact(win);
  expect(request).toHaveBeenCalledTimes(2);
  win.dispatchEvent(new Event('pagehide'));
  interact(win);
  expect(wake()).toBe('off');
  win.dispatchEvent(new Event('pageshow'));
  interact(win);
  expect(request).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => { expect(wake()).toBe('held'); });
  grant(late);
  await vi.waitFor(() => { expect(late.released).toBe(true); });
  expect(current.released).toBe(false);
  stop();
  expect(current.released).toBe(true);
});

it.each(['pagehide', 'visibilitychange'])('allows the first touch after %s despite a recent denial', async event => {
  const prior = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.useFakeTimers();
  try {
    const denied = new DOMException('Denied', 'NotAllowedError');
    const request = mockWakeLock().mockRejectedValueOnce(denied).mockRejectedValueOnce(denied)
      .mockRejectedValueOnce(denied).mockResolvedValueOnce(screenLock());
    const {win} = panel().attach();
    setWebKiosk(true);
    await vi.advanceTimersByTimeAsync(1);
    interact(win);
    await vi.advanceTimersByTimeAsync(1);
    expect(wake()).toBe('unavailable');
    if (event === 'pagehide') win.dispatchEvent(new Event(event));
    else {
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event(event));
    }
    await vi.advanceTimersByTimeAsync(900);
    Object.defineProperty(navigator, 'userActivation', {configurable: true, value: {isActive: true}});
    if (event === 'pagehide') win.dispatchEvent(new Event('pageshow'));
    else {
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event(event));
    }
    await vi.advanceTimersByTimeAsync(1);
    expect(wake()).toBe('unavailable');
    interact(win);
    await vi.advanceTimersByTimeAsync(1);
    expect(wake()).toBe('held');
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    if (prior) Object.defineProperty(navigator, 'userActivation', prior);
    else Reflect.deleteProperty(navigator, 'userActivation');
    vi.useRealTimers();
  }
});

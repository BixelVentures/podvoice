import {afterEach, expect, it, vi} from 'vitest';
import {installScrollGuard} from '../ui/scroll-guard';
import {installHostLock} from './host-lock';

const cleanup: (() => void)[] = [];

function panel() {
  // The runner disables iframe navigation. Use independent window and document event targets.
  const frame = document.createElement('div');
  document.body.append(frame);
  const doc = Object.assign(new EventTarget(), {hidden: false});
  const win = Object.assign(new EventTarget(), {parent: window, document: doc, frameElement: frame}) as
    unknown as Window;
  cleanup.push(() => { frame.remove(); });
  return {frame, win};
}

function touch(target: Window, type = 'touchmove', y = 20, fingers = 1) {
  const event = new Event(type, {cancelable: true});
  Object.defineProperty(event, 'touches', {value: Array.from({length: fingers}, () => ({clientX: 0, clientY: y}))});
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
  vi.restoreAllMocks();
  document.body.style.removeProperty('overflow');
  document.documentElement.style.removeProperty('overscroll-behavior');
});

it('releases HA on pagehide without a disconnect and restores the guard exactly once when visible again', () => {
  const {win} = panel();
  document.body.style.setProperty('overflow', 'auto', 'important');
  const stop = installHostLock(win);
  cleanup.push(stop);
  expect(touch(window)).toBe(true);
  expect(touch(window, 'touchmove', 20, 2)).toBe(false);
  for (let n = 0; n < 3; n++) {
    win.dispatchEvent(new Event('pagehide'));
    expect(document.body.style.overflow).toBe('auto');
    expect(touch(window)).toBe(false);
    win.document.dispatchEvent(new Event('visibilitychange'));
    expect(touch(window)).toBe(false);
    win.dispatchEvent(new Event('pageshow'));
    win.dispatchEvent(new Event('pageshow'));
    expect(touch(window)).toBe(true);
  }
  stop();
  win.dispatchEvent(new Event('pageshow'));
  expect(touch(window)).toBe(false);
  expect(document.body.style.overflow).toBe('auto');
  expect(document.body.style.getPropertyPriority('overflow')).toBe('important');
});

it('releases on app background and preserves HA changes made before foreground', () => {
  const {win} = panel();
  const hidden = (value: boolean) => Object.assign(win.document, {hidden: value});
  cleanup.push(installHostLock(win));
  hidden(true);
  win.document.dispatchEvent(new Event('visibilitychange'));
  expect(touch(window)).toBe(false);
  document.body.style.setProperty('overflow', 'scroll');
  hidden(false);
  win.document.dispatchEvent(new Event('visibilitychange'));
  expect(touch(window)).toBe(true);
  win.dispatchEvent(new Event('pagehide'));
  expect(document.body.style.overflow).toBe('scroll');
});

it('an older iframe disconnecting cannot restore or strand the newer iframe’s HA lock', () => {
  const first = panel(), second = panel();
  document.body.style.setProperty('overflow', 'auto');
  const leave = installHostLock(first.win);
  const stop = installHostLock(second.win);
  cleanup.push(leave, stop);
  leave();
  expect(document.body.style.overflow).toBe('hidden');
  expect(touch(window)).toBe(true);
  stop();
  expect(document.body.style.overflow).toBe('auto');
  expect(touch(window)).toBe(false);
});

it.each(['pagehide', 'touchcancel', 'touchend'])('a blocked gesture does not outlive %s', event => {
  const {win} = panel();
  installScrollGuard(win);
  touch(win, 'touchstart', 0);
  expect(touch(win)).toBe(true);
  win.dispatchEvent(new Event(event));
  expect(touch(win)).toBe(false);
});

it('a frame removed before its disconnect callback can no longer prevent touches in HA', () => {
  const {win, frame} = panel();
  cleanup.push(installHostLock(win));
  frame.remove();
  expect(touch(window)).toBe(false);
  expect(document.body.style.overflow).not.toBe('hidden');
  win.dispatchEvent(new Event('pageshow'));
  expect(touch(window)).toBe(false);
});

it('leaves HA scrollable when it keeps a hidden panel mounted and does not overwrite a new host style', () => {
  const {frame, win} = panel();
  const stop = installHostLock(win);
  cleanup.push(stop);
  frame.hidden = true;
  expect(touch(window)).toBe(false);
  frame.hidden = false;
  win.dispatchEvent(new Event('pageshow'));
  expect(touch(window)).toBe(true);
  document.body.style.setProperty('overflow', 'scroll');
  stop();
  expect(document.body.style.overflow).toBe('scroll');
});

it('releases the parent when HA collapses the iframe without pagehide, and disconnects the observer', () => {
  const {win} = panel();
  let resize: (width: number) => void = () => { throw new Error('Missing ResizeObserver'); };
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: (entries: {contentRect: {width: number; height: number}}[]) => void) {
      resize = width => { callback([{contentRect: {width, height: 744}}]); };
    }
    observe = vi.fn();
    disconnect = disconnect;
  });
  try {
    const stop = installHostLock(win);
    cleanup.push(stop);
    resize(0);
    expect(touch(window)).toBe(false);
    resize(1120);
    expect(touch(window)).toBe(true);
    stop();
    expect(disconnect).toHaveBeenCalledTimes(1);
    resize(1120);
    expect(touch(window)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ['iPad', 'iPad', 5],
  ['desktop-mode iPad', 'MacIntel', 5],
  ['iPad user agent', '', 1],
] as const)('keeps both scroll guards free of blocking touch listeners on a modern %s', (_, platform, points) => {
  const {win, frame} = panel();
  Object.assign(win, {
    navigator: {platform, userAgent: platform ? 'AppleWebKit' : 'iPad AppleWebKit', maxTouchPoints: points},
    CSS: {supports: (name: string, value: string) => name === 'overscroll-behavior' && value === 'none'},
  });
  const outside = vi.spyOn(window, 'addEventListener');
  const inside = vi.spyOn(win, 'addEventListener');
  installScrollGuard(win);
  cleanup.push(installHostLock(win));
  for (let n = 0; n < 2; n++) {
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.getPropertyValue('overscroll-behavior')).toBe('none');
    touch(win, 'touchstart', 0);
    expect(touch(win)).toBe(false);
    expect(touch(window)).toBe(false);
    win.dispatchEvent(new Event('pagehide'));
    expect(document.body.style.overflow).not.toBe('hidden');
    win.dispatchEvent(new Event('pageshow'));
  }
  for (const [type, , options] of [...inside.mock.calls, ...outside.mock.calls]) {
    if (type === 'touchmove' || type === 'touchstart') expect(options).toMatchObject({passive: true});
  }
  frame.remove();
  expect(touch(window)).toBe(false);
  expect(document.body.style.overflow).not.toBe('hidden');
});

it.each([
  ['older iPad', 'iPad', 5, false],
  ['desktop Mac', 'MacIntel', 0, true],
  ['other touch device', 'Linux', 5, true],
] as const)('retains the edge guard in the panel and host on an %s', (_, platform, points, supported) => {
  const {win} = panel();
  Object.assign(win, {
    navigator: {platform, userAgent: 'AppleWebKit', maxTouchPoints: points},
    CSS: {supports: () => supported},
  });
  installScrollGuard(win);
  cleanup.push(installHostLock(win));
  touch(win, 'touchstart', 0);
  expect(touch(win)).toBe(true);
  expect(touch(window)).toBe(true);
});

import {afterEach, expect, it, vi} from 'vitest';
import {installScrollGuard} from '../ui/scroll-guard';
import {installHostLock} from './host-lock';

const cleanup: (() => void)[] = [];

function panel() {
  // The runner disables iframe navigation. Use independent window and document event targets.
  const frame = document.createElement('div');
  document.body.append(frame);
  const doc = Object.assign(new EventTarget(), {hidden: false, documentElement: document.createElement('html')});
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
  vi.unstubAllGlobals();
  document.body.style.removeProperty('overflow');
  document.documentElement.style.removeProperty('overscroll-behavior');
  document.body.style.removeProperty('min-height');
  document.documentElement.style.removeProperty('min-height');
});

function wall(userAgent = 'Home Assistant/2026.12', touches = 5) {
  const {win, frame} = panel();
  const host = document.createElement('ha-panel-custom');
  document.body.append(host);
  host.append(frame);
  cleanup.push(() => { host.remove(); });
  Object.assign(win, {
    navigator: {platform: 'MacIntel', userAgent, maxTouchPoints: touches},
    CSS: {supports: () => true},
  });
  vi.stubGlobal('innerWidth', 1373);
  vi.stubGlobal('innerHeight', 954);
  const bounds = vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1373, 954));
  return {win, bounds, frame};
}

const edge = () => document.querySelector<HTMLElement>('[data-podview-system-edge]');

it('keeps the kiosk edge across a fractional bottom gap, but never over a shorter HA panel', () => {
  const {win, bounds} = wall();
  bounds.mockReturnValue(new DOMRect(0, 0, 1373, 947.984));
  cleanup.push(installHostLock(win));
  expect(document.body.style.minHeight).toBe('954px');
  expect(edge()).not.toBeNull();
  bounds.mockReturnValue(new DOMRect(0, 0, 1373, 914));
  window.dispatchEvent(new Event('resize'));
  expect(edge()).toBeNull();
  expect(document.body.style.minHeight).toBe('');
});

it('does not pull the gesture origin out from under an app switch and repairs a lost edge on host return', () => {
  const {win, frame} = wall();
  cleanup.push(installHostLock(win));
  const first = edge();
  expect(first).not.toBeNull();
  Object.assign(win.document, {hidden: true});
  win.document.dispatchEvent(new Event('visibilitychange'));
  expect(edge()).toBe(first);
  first?.remove();
  Object.assign(win.document, {hidden: false});
  window.dispatchEvent(new Event('focus'));
  expect(edge()).not.toBeNull();
  expect(edge()).not.toBe(first);
  frame.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(edge()).toBeNull();
  frame.hidden = false;
  window.dispatchEvent(new Event('pageshow'));
  expect(edge()).not.toBeNull();
  frame.remove();
  window.dispatchEvent(new Event('focus'));
  expect(edge()).toBeNull();
});

it('gives only visible Ro its 40 pt gesture margin, scaled inside the cards, without replacing the edge', async () => {
  const {win, bounds} = wall();
  const root = win.document.documentElement;
  cleanup.push(installHostLock(win));
  const first = edge();
  expect(first?.style.height).toBe('18px');
  root.setAttribute('data-pv-rest', '');
  await vi.waitFor(() => { expect(edge()?.style.height).toBe('40px'); });
  vi.stubGlobal('innerWidth', 590);
  vi.stubGlobal('innerHeight', 410);
  bounds.mockReturnValue(new DOMRect(0, 0, 590, 410));
  window.dispatchEvent(new Event('resize'));
  expect(edge()?.style.height).toBe('20px');
  root.removeAttribute('data-pv-rest');
  await vi.waitFor(() => { expect(edge()?.style.height).toBe('12px'); });
  expect(edge()).toBe(first);
});

it('does not let focus or delayed Ro updates in a replaced frame steal the new host edge', async () => {
  const first = wall(), replacement = wall();
  cleanup.push(installHostLock(first.win), installHostLock(replacement.win));
  const current = edge();
  first.win.document.documentElement.setAttribute('data-pv-rest', '');
  window.dispatchEvent(new Event('focus'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(edge()).toBe(current);
  expect(edge()?.style.height).toBe('18px');
});

it('keeps HA as tall as the fullscreen Companion iframe after app return, rotation and a second app switch', () => {
  const {win, bounds} = wall();
  const html = document.documentElement;
  const body = document.body;
  html.style.setProperty('min-height', '100vh', 'important');
  const stop = installHostLock(win);
  cleanup.push(stop);
  win.dispatchEvent(new Event('pagehide'));
  expect(html.style.minHeight).toBe('100vh');
  expect(body.style.minHeight).toBe('');
  // On the iPad, HA's 100vh has shrunk by 6px while innerHeight and the 100dvh iframe are unchanged.
  for (const node of [html, body]) {
    vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1373, 947.984));
  }
  const gap = () => window.innerHeight - Math.min(...[html, body].map(node =>
    Math.max(node.getBoundingClientRect().height, node.style.minHeight.endsWith('px')
      ? parseFloat(node.style.minHeight) : 0)));
  expect(gap()).toBeCloseTo(6.016);
  win.dispatchEvent(new Event('pageshow'));
  expect(gap()).toBe(0);
  expect(html.style.minHeight).toBe('954px');
  expect(body.style.minHeight).toBe('954px');
  vi.stubGlobal('innerHeight', 820);
  bounds.mockReturnValue(new DOMRect(0, 0, 1373, 820));
  window.dispatchEvent(new Event('resize'));
  expect(html.style.minHeight).toBe('820px');
  expect(body.style.minHeight).toBe('820px');
  win.dispatchEvent(new Event('pagehide'));
  expect(html.style.minHeight).toBe('100vh');
  expect(html.style.getPropertyPriority('min-height')).toBe('important');
  win.dispatchEvent(new Event('pageshow'));
  expect(body.style.minHeight).toBe('820px');
  body.style.minHeight = '99vh';
  stop();
  window.dispatchEvent(new Event('resize'));
  expect(body.style.minHeight).toBe('99vh');
  expect(html.style.minHeight).toBe('100vh');
});

it('removes the height floor when the panel no longer fills HA and restores it when fullscreen returns', () => {
  const {win, bounds} = wall();
  cleanup.push(installHostLock(win));
  expect(document.body.style.minHeight).toBe('954px');
  bounds.mockReturnValue(new DOMRect(32, 0, 1341, 954));
  window.dispatchEvent(new Event('resize'));
  expect(document.body.style.minHeight).toBe('');
  bounds.mockReturnValue(new DOMRect(0, 56, 1373, 898));
  window.dispatchEvent(new Event('resize'));
  expect(document.documentElement.style.minHeight).toBe('');
  bounds.mockReturnValue(new DOMRect(0, 0, 1373, 954));
  window.dispatchEvent(new Event('resize'));
  expect(document.body.style.minHeight).toBe('954px');
});

it.each([['AppleWebKit', 5], ['Home Assistant/2026.12', 0]] as const)(
  'does not size a regular HA browser or desktop (%s, %i touches)', (ua, touches) => {
    const {win, bounds} = wall(ua, touches);
    cleanup.push(installHostLock(win));
    window.dispatchEvent(new Event('resize'));
    expect(document.body.style.minHeight).toBe('');
    expect(bounds).not.toHaveBeenCalled();
  },
);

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

it('reserves one transparent swipe origin only while a full-screen iPad HA panel owns the host', () => {
  const edges = () => document.querySelectorAll<HTMLElement>('[data-podview-system-edge]');
  for (const {win} of [wall('Safari'), wall('Home Assistant/2026.12', 0)]) {
    const stop = installHostLock(win);
    expect(edges()).toHaveLength(0);
    stop();
  }
  const {win, bounds} = wall();
  const stop = installHostLock(win);
  cleanup.push(stop);
  for (let i = 0; i < 3; i++) {
    expect(edges()).toHaveLength(1);
    expect(edges()[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(edges()[0]?.style.background).toBe('transparent');
    win.dispatchEvent(new Event('pagehide'));
    expect(edges()).toHaveLength(0);
    win.dispatchEvent(new Event('pageshow'));
  }
  bounds.mockReturnValue(new DOMRect(0, 56, 1373, 898));
  window.dispatchEvent(new Event('resize'));
  expect(edges()).toHaveLength(0);
  bounds.mockReturnValue(new DOMRect(0, 0, 1373, 954));
  window.dispatchEvent(new Event('resize'));
  expect(edges()).toHaveLength(1);
  const replacement = installHostLock(wall().win);
  cleanup.push(replacement);
  stop();
  expect(edges()).toHaveLength(1);
  replacement();
  expect(edges()).toHaveLength(0);
});

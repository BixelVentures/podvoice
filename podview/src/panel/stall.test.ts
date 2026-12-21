import {afterEach, describe, expect, it, vi} from 'vitest';
import * as faults from '../lib/diagnostics/faults';
import {ALIVE_KEY, installStallRecorder, noteRebuild, RELOAD_WHY_KEY} from './stall';

const source = {
  current: () => ({auth: {data: {access_token: 'token'}}}),
  connected: () => true,
} as never;

const memory = () => {
  const data = new Map<string, string>();
  return {getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => {
    data.set(key, value);
  }, removeItem: (key: string) => {
    data.delete(key);
  }, data} as unknown as Storage & {data: Map<string, string>};
};

describe('the wall flight recorder', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a session that ended without a clean exit is reported once on the next load, with its last breadcrumb', () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.spyOn(window, 'fetch').mockImplementation(fetch);
    const storage = memory();
    storage.setItem(ALIVE_KEY, JSON.stringify({at: Date.now() - 60_000, crumb: {screen: 'home', rest: true}}));
    const stop = installStallRecorder({win: window, storage, source,
      crumb: () => ({screen: 'home', rest: false, bundle: 'b', wishes: 0})});
    vi.advanceTimersByTime(5000);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/podvoice/panel_stall');
    const body = JSON.parse(init.body as string) as {kind: string; crumb: {rest: boolean}};
    expect(body.kind).toBe('died');
    expect(body.crumb.rest).toBe(true);
    // It is alive again: the mark is written while it runs and cleared at a clean exit.
    expect(storage.getItem(ALIVE_KEY)).not.toBeNull();
    stop();
    expect(storage.getItem(ALIVE_KEY)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a page that reloaded itself says why on the next load, once', () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.spyOn(window, 'fetch').mockImplementation(fetch);
    const storage = memory();
    storage.setItem(RELOAD_WHY_KEY, JSON.stringify({at: Date.now() - 3000, why: 'upkeep-daily'}));
    const stop = installStallRecorder({win: window, storage, source,
      crumb: () => ({screen: 'home', rest: false, bundle: 'b', wishes: 0})});
    vi.advanceTimersByTime(5000);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({kind: 'reloaded', ageMs: 3000, why: 'upkeep-daily'});
    expect(storage.getItem(RELOAD_WHY_KEY)).toBeNull();
    stop();
  });

  it('each beat counts the touches on the panel and on HA\'s page, the last return to the front and rebuilds', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')));
    const storage = memory();
    // HA's page around the panel's iframe (same origin).
    const host = new EventTarget() as EventTarget & {document: {title: string}; performance: {now: () => number;
      getEntriesByType: () => {type: string}[]}};
    Object.assign(host, {document: {title: 'Home Assistant'}, performance: {now: () => 90_000,
      getEntriesByType: () => [{type: 'reload'}]}});
    const win = Object.create(window, {parent: {value: host}, top: {value: host}}) as Window;
    Object.defineProperty(win, 'addEventListener', {value: window.addEventListener.bind(window)});
    Object.defineProperty(win, 'removeEventListener', {value: window.removeEventListener.bind(window)});
    const stop = installStallRecorder({win, storage, source,
      crumb: () => ({screen: 'home', rest: false, bundle: 'b', wishes: 0})});
    window.dispatchEvent(new Event('pointerdown'));
    host.dispatchEvent(new Event('pointerdown'));
    host.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(2000);
    window.dispatchEvent(new Event('pageshow'));
    noteRebuild();
    vi.advanceTimersByTime(5000);
    const alive = (JSON.parse(storage.getItem(ALIVE_KEY) ?? '{}') as {crumb: Record<string, unknown>}).crumb;
    expect(alive).toMatchObject({taps: 1, hostTaps: 2, shownAgoS: 4, topUpS: 90, topNav: 'reload', nested: false,
      rebuilds: 1});
    stop();
  });

  it('rearms the worker on wake before resync, without waiting for a DOM scan or another timer', () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const messages: {crumb: Record<string, unknown>}[] = [];
    vi.stubGlobal('Worker', class {
      postMessage(message: {crumb: Record<string, unknown>}) { messages.push(message); }
      terminate() { /* no background work */ }
    });
    const storage = memory();
    const onResync = vi.fn(() => messages.at(-1)?.crumb.visible);
    document.addEventListener('visibilitychange', onResync);
    const stop = installStallRecorder({win: window, storage, source,
      crumb: () => ({screen: 'home', rest: true, bundle: 'b', wishes: 0})});
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(12_000);
      const scan = vi.spyOn(document, 'getElementsByTagName');
      state.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(onResync).toHaveLastReturnedWith(true);
      expect(messages.at(-1)?.crumb).toMatchObject({visible: true, rest: true, shownAgoS: 0});
      expect(JSON.parse(storage.getItem(ALIVE_KEY) ?? '{}')).toMatchObject({crumb: {visible: true, shownAgoS: 0}});
      expect(scan).not.toHaveBeenCalled();
      window.dispatchEvent(new Event('pagehide'));
      vi.advanceTimersByTime(6000);
      expect(messages.at(-1)?.crumb.visible).toBe(false);
      expect(storage.getItem(ALIVE_KEY)).toBeNull();
      window.dispatchEvent(new Event('pageshow'));
      expect(messages.at(-1)?.crumb.visible).toBe(true);
    } finally {
      stop();
      document.removeEventListener('visibilitychange', onResync);
      vi.unstubAllGlobals();
    }
  });

  it('keeps the one-second watchdog, samples idle resources on saves and stops sampling under another app', () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const storage = memory();
    const waits = vi.fn();
    const census = vi.spyOn(document, 'querySelectorAll');
    const scans = () => census.mock.calls.filter(([selector]) => selector === 'img[src]').length;
    let rest = false;
    const stop = installStallRecorder({win: window, storage, source, onFrameWait: waits,
      crumb: () => ({screen: 'home', rest, bundle: 'b', wishes: 0})});
    try {
      vi.advanceTimersByTime(6000);
      expect(waits).toHaveBeenCalledTimes(6);
      expect(scans()).toBe(2);
      rest = true;
      vi.advanceTimersByTime(1000);
      expect(scans()).toBe(3);
      window.dispatchEvent(new Event('pointerdown'));
      vi.advanceTimersByTime(1000);
      expect(scans()).toBe(4);
      state.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      const hidden = storage.getItem(ALIVE_KEY);
      expect(JSON.parse(hidden ?? '{}')).toMatchObject({crumb: {visible: false, rest: true, taps: 1}});
      vi.advanceTimersByTime(60_000);
      expect(storage.getItem(ALIVE_KEY)).toBe(hidden);
      expect(scans()).toBe(4);
      state.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(scans()).toBe(4);
      vi.advanceTimersByTime(1000);
      expect(scans()).toBe(5);
    } finally { stop(); }
  });

  it('records the first visible frame after the app returns once, excluding sleep and cold load', () => {
    vi.useFakeTimers();
    const note = vi.spyOn(faults, 'recordFault');
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
    const stop = installStallRecorder({win: window, storage: memory(), source,
      crumb: () => ({screen: 'home', rest: true, bundle: 'b', wishes: 0})});
    try {
      window.dispatchEvent(new Event('pageshow'));
      frames[0]?.(0);
      state.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(60_000);
      state.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      vi.advanceTimersByTime(750);
      for (const frame of frames) frame(0);
      expect(note).toHaveBeenCalledExactlyOnceWith('resume_frame', 'slow', 750);
    } finally { stop(); }
  });

  it('counts only visible frame time and still catches a real freeze after returning', () => {
    vi.useFakeTimers();
    let state: DocumentVisibilityState = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    const waits: number[] = [];
    const onFrameWait = vi.fn();
    vi.stubGlobal('Worker', class {
      postMessage({crumb}: {crumb: {visible: boolean; frameWaitMs: number}}) {
        if (crumb.visible) waits.push(crumb.frameWaitMs);
      }
      terminate() { /* no background work */ }
    });
    const stop = installStallRecorder({win: window, storage: memory(), source, onFrameWait,
      crumb: () => ({screen: 'home', rest: false, bundle: 'b', wishes: 0})});
    try {
      vi.advanceTimersByTime(1000);
      state = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(12_000);
      state = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(1000);
      expect(waits).toEqual([0, 0, 1000]);
      expect(onFrameWait).toHaveBeenLastCalledWith(1000);
      expect(cancel).toHaveBeenCalledWith(1);
      expect(frames).toHaveLength(2);
      frames[0]?.(0); // A late callback from before suspension cannot clear the new measurement.
      vi.advanceTimersByTime(4000);
      expect(waits.at(-1)).toBe(5000);
      expect(onFrameWait).toHaveBeenLastCalledWith(5000);
      frames[1]?.(0);
      vi.advanceTimersByTime(1000);
      expect(waits.at(-1)).toBe(0);
      expect(onFrameWait).toHaveBeenLastCalledWith(0);
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
    expect(cancel).toHaveBeenCalledWith(3);
  });

  it('each beat says what holds memory: canvases and their pixels, pictures with a source, storage, a frame wait',
    () => {
      vi.useFakeTimers();
      vi.spyOn(window, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')));
      const frames: FrameRequestCallback[] = [];
      let drawing = false;
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
        if (drawing) callback(0);
        else frames.push(callback);
        return frames.length;
      });
      const canvas = document.createElement('canvas');
      canvas.width = 148;
      canvas.height = 103;
      const image = document.createElement('img');
      image.src = 'photo.jpg';
      document.body.append(canvas, image, document.createElement('img'));
      const storage = memory();
      storage.setItem('podview.ro.seen', 'x'.repeat(2048));
      Object.defineProperty(storage, 'length', {get: () => storage.data.size});
      Object.defineProperty(storage, 'key', {value: (index: number) => [...storage.data.keys()][index] ?? null});
      const stop = installStallRecorder({win: window, storage, source,
        crumb: () => ({screen: 'home', rest: true, bundle: 'b', wishes: 0})});
      vi.advanceTimersByTime(6000);
      const alive = () => (JSON.parse(storage.getItem(ALIVE_KEY) ?? '{}') as {crumb: Record<string, unknown>}).crumb;
      expect(alive()).toMatchObject({imgs: 2, imgSrc: 1, canvases: 1, canvasKpx: 15});
      expect(alive().storageKb).toBeGreaterThanOrEqual(4);
      // One frame asked for, never drawn: the wait grows with each beat.
      expect(frames).toHaveLength(1);
      expect(alive().frameWaitMs).toBe(5000);
      drawing = true;
      frames[0]?.(0);
      vi.advanceTimersByTime(5000);
      expect(alive().frameWaitMs).toBe(0);
      stop();
      canvas.remove();
      image.remove();
      document.body.querySelector('img')?.remove();
    });
});

describe('the flight recorder token', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('is renewed ahead of its end (HA renews it only on demand), at most once a minute', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')));
    const auth = {data: {access_token: 'old', expires: Date.now() + 10 * 60_000},
      refreshAccessToken: vi.fn(() => {
        auth.data = {access_token: 'new', expires: Date.now() + 30 * 60_000};
        return Promise.resolve();
      })};
    const live = {current: () => ({auth}), connected: () => true} as never;
    const stop = installStallRecorder({win: window, storage: memory(), source: live,
      crumb: () => ({screen: 'home', rest: true, bundle: 'b', wishes: 0})});
    vi.advanceTimersByTime(7 * 60_000);
    expect(auth.refreshAccessToken).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60_000);
    expect(auth.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(auth.data.access_token).toBe('new');
    stop();
  });
});

describe('the flight recorder worker', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('never treats hiding as recovery, and detects a blocked first second after a wake', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      () => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetch);
    try {
      await import('./stall-worker');
      const send = (type: string, visible: boolean) => {
        self.onmessage?.(new MessageEvent('message', {data: {type, token: 'token', crumb: {visible}}}));
      };
      send('beat', true);
      vi.advanceTimersByTime(5000);
      expect(fetch).toHaveBeenCalledTimes(1);
      send('beat', false);
      vi.advanceTimersByTime(12_000);
      expect(fetch).toHaveBeenCalledTimes(1);
      send('visibility', true);
      vi.advanceTimersByTime(4999);
      expect(fetch).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetch.mock.calls[1]?.[1]?.body as string)).toMatchObject({kind: 'stall', gapMs: 5000});
      send('visibility', false);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a page that beats but draws no frame for 5 s is reported as a stall once, and its recovery after', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      () => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetch);
    await import('./stall-worker');
    const beat = (frameWaitMs: number) => {
      self.onmessage?.(new MessageEvent('message', {data: {type: 'beat', token: 'token',
        crumb: {screen: 'home', visible: true, frameWaitMs}}}));
    };
    beat(0);
    beat(2000);
    expect(fetch).not.toHaveBeenCalled();
    beat(5000);
    beat(6000);
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = (call: number) => JSON.parse(fetch.mock.calls[call]?.[1]?.body as string) as
      {kind: string; gapMs?: number; crumb: {frameWaitMs: number}};
    expect(body(0)).toMatchObject({kind: 'stall', gapMs: 5000, crumb: {frameWaitMs: 5000}});
    beat(0);
    expect(body(1).kind).toBe('recovered');
    vi.unstubAllGlobals();
  });
});

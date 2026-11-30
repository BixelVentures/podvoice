// The wall's flight recorder (owner, 30 Nov: »HA fryser igen igen«): every second the page hands a small breadcrumb
// to a Web Worker (stall-worker.ts): the screen, Ro, the last tap and how long ago, the DOM's size, the HA link. A main
// thread that stops for 5 s is reported to HA by the worker; a page that was killed (no clean exit) reports its last
// breadcrumb on the next load. HA logs each report and shows the last on »PodView væg online« (panel_stall.py).
import type {HaTransport} from '../lib/ha/transport';
import {transport as appTransport} from '../lib/ha/transport';

export const ALIVE_KEY = 'podview.alive';
const BEAT_MS = 1000;
const ALIVE_MS = 5000;

export interface Crumb {
  screen: string;
  rest: boolean;
  bundle: string;
  wishes: number;
}

interface Auth {
  data?: {access_token?: string};
  accessToken?: string;
}
const tokenOf = (source: HaTransport) => {
  const auth = (source.current() as {auth?: Auth} | null)?.auth;
  return auth?.data?.access_token ?? auth?.accessToken ?? '';
};

export function installStallRecorder({
  win,
  crumb,
  source = appTransport,
  storage,
}: {
  win: Window;
  crumb: () => Crumb;
  source?: HaTransport;
  storage: Storage | null;
}): () => void {
  const started = win.performance.now();
  let tap = '';
  let tapAt = 0;
  let longTaskMs = 0;
  const onTap = (event: Event) => {
    const target = event.target instanceof Element ? event.target.closest('[aria-label], button, a, [role]') : null;
    tap = (target?.getAttribute('aria-label') ?? target?.textContent ?? '').trim().slice(0, 80);
    tapAt = win.performance.now();
  };
  win.addEventListener('pointerdown', onTap, {capture: true, passive: true});
  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTaskMs = Math.max(longTaskMs, Math.round(entry.duration));
    });
    observer.observe({type: 'longtask', buffered: false});
  } catch {
    // WebKit has no long-task timing: the worker's gap is the measure there.
  }
  const breadcrumb = () => {
    const now = win.performance.now();
    const doc = win.document;
    const memory = (win.performance as {memory?: {usedJSHeapSize?: number}}).memory;
    return {
      ...crumb(),
      tap,
      tapAgoS: tapAt ? Math.round((now - tapAt) / 1000) : -1,
      dom: doc.getElementsByTagName('*').length,
      imgs: doc.querySelectorAll('img').length,
      connected: source.connected(),
      uptimeS: Math.round((now - started) / 1000),
      visible: doc.visibilityState === 'visible',
      ...(memory?.usedJSHeapSize ? {heapMb: Math.round(memory.usedJSHeapSize / 1e6)} : {}),
      longTaskMs,
    };
  };
  const report = (body: Record<string, unknown>) => {
    const token = tokenOf(source);
    if (!token) return;
    void win.fetch('/api/podvoice/panel_stall', {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => undefined);
  };
  // The last session ended without a clean exit (the app was killed, or WebKit dropped the page): say so once.
  let previous: string | null = null;
  try {
    previous = storage?.getItem(ALIVE_KEY) ?? null;
    storage?.removeItem(ALIVE_KEY);
  } catch {
    previous = null;
  }
  const died = previous ? (() => {
    try {
      const parsed = JSON.parse(previous) as {at: number; crumb: Record<string, unknown>};
      return {kind: 'died', ageMs: Math.max(0, Date.now() - parsed.at), crumb: parsed.crumb};
    } catch {
      return null;
    }
  })() : null;
  const diedTimer = died ? win.setTimeout(() => {
    report(died);
  }, 5000) : undefined;
  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./stall-worker.ts', import.meta.url), {type: 'module'});
  } catch {
    worker = null;
  }
  let lastAlive = 0;
  const beat = win.setInterval(() => {
    const current = breadcrumb();
    worker?.postMessage({type: 'beat', token: tokenOf(source), crumb: current});
    longTaskMs = 0;
    if (Date.now() - lastAlive >= ALIVE_MS) {
      lastAlive = Date.now();
      try {
        storage?.setItem(ALIVE_KEY, JSON.stringify({at: lastAlive, crumb: current}));
      } catch {
        // Without storage a killed page is not reported; stalls still are.
      }
    }
  }, BEAT_MS);
  // A clean exit (a reload, HA navigating away, the app closing the page) is not a death.
  const clean = () => {
    try {
      storage?.removeItem(ALIVE_KEY);
    } catch {
      // Nothing to clear.
    }
  };
  const hidden = () => {
    if (win.document.visibilityState !== 'visible') worker?.postMessage({type: 'beat', token: tokenOf(source),
      crumb: {...breadcrumb(), visible: false}});
  };
  win.addEventListener('pagehide', clean);
  win.document.addEventListener('visibilitychange', hidden);
  return () => {
    win.clearInterval(beat);
    if (diedTimer !== undefined) win.clearTimeout(diedTimer);
    win.removeEventListener('pointerdown', onTap, {capture: true});
    win.removeEventListener('pagehide', clean);
    win.document.removeEventListener('visibilitychange', hidden);
    observer?.disconnect();
    worker?.terminate();
    clean();
  };
}

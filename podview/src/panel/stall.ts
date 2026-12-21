// The wall's flight recorder (owner, 30 Nov: »HA fryser igen igen«): every second the page hands a small breadcrumb
// to a Web Worker (stall-worker.ts): the screen, Ro, the last tap and how long ago, the DOM's size, the HA link. A main
// thread that stops for 5 s is reported to HA by the worker; a page that was killed (no clean exit) reports its last
// breadcrumb on the next load. HA logs each report and shows the last on »PodView væg online« (panel_stall.py).
import {recordFault} from '../lib/diagnostics/faults';
import type {HaTransport} from '../lib/ha/transport';
import {transport as appTransport} from '../lib/ha/transport';

export const ALIVE_KEY = 'podview.alive';
// Why the page reloaded itself (reload.ts writes it just before): the next load reports it once.
export const RELOAD_WHY_KEY = 'podview.reload-why';
const BEAT_MS = 1000;
const ALIVE_MS = 5000;

export interface Crumb {
  screen: string;
  rest: boolean;
  bundle: string;
  wishes: number;
}

interface Auth {
  data?: {access_token?: string; expires?: number};
  accessToken?: string;
  refreshAccessToken?: () => Promise<unknown>;
}
// The React root rebuilt by the watchdog in this page (element.tsx): on every beat.
let rebuilds = 0;
export function noteRebuild() {
  rebuilds += 1;
}

// HA's page around the panel's iframe, when the panel may reach it (same origin): its window, how it was opened
// (navigate, reload, back_forward) and its age. A panel whose parent is not the top window runs in an HA page inside
// another page's iframe (reload.ts: the page in a page).
function hostOf(win: Window): {host: Window | null; nested: boolean} {
  try {
    const host = win.parent === win ? null : win.parent;
    return {host: host && typeof host.document.title === 'string' ? host : null, nested: win.top !== win.parent};
  } catch {
    return {host: null, nested: false};
  }
}
function navigationOf(host: Window | null): string {
  try {
    const entry = host?.performance.getEntriesByType('navigation')[0] as {type?: unknown} | undefined;
    return typeof entry?.type === 'string' ? entry.type : '';
  } catch {
    return '';
  }
}

const authOf = (source: HaTransport) => (source.current() as {auth?: Auth} | null)?.auth;
const tokenOf = (source: HaTransport) => {
  const auth = authOf(source);
  return auth?.data?.access_token ?? auth?.accessToken ?? '';
};
// HA's access token lasts 30 minutes and the frontend renews it only when it needs it (a reconnect, a fetch); the
// wall's websocket stays open for hours, so the worker's report would carry a dead token and HA would refuse it (only
// the »died« report, sent right after a fresh load, ever got through). The token is renewed ahead of its end, at most
// once a minute.
export const TOKEN_AHEAD_MS = 120_000;
function renewer(source: HaTransport) {
  let asked = -Infinity;
  return () => {
    const auth = authOf(source);
    const expires = auth?.data?.expires;
    if (typeof expires !== 'number' || typeof auth?.refreshAccessToken !== 'function') return;
    const now = Date.now();
    if (expires - TOKEN_AHEAD_MS > now || now - asked < 60_000) return;
    asked = now;
    auth.refreshAccessToken().catch(() => undefined);
  };
}

export function installStallRecorder({
  win,
  crumb,
  source = appTransport,
  onFrameWait,
  storage,
}: {
  win: Window;
  crumb: () => Crumb;
  source?: HaTransport;
  onFrameWait?: (ms: number) => void;
  storage: Storage | null;
}): () => void {
  const started = win.performance.now();
  let tap = '';
  let tapAt = 0;
  let longTaskMs = 0;
  // Touches that reach the panel, and touches that land on HA's page instead (outside the panel's iframe): a wall
  // that »does not answer« with no touch counted on either never got the touches at all (the app, not the page).
  let taps = 0;
  let hostTaps = 0;
  const onTap = (event: Event) => {
    taps += 1;
    const target = event.target instanceof Element ? event.target.closest('[aria-label], button, a, [role]') : null;
    // A button's label can contain a song title, task or spoken answer.
    tap = target ? 'control' : 'surface';
    tapAt = win.performance.now();
  };
  win.addEventListener('pointerdown', onTap, {capture: true, passive: true});
  const countHostTap = () => {
    hostTaps += 1;
  };
  const {host, nested} = hostOf(win);
  host?.addEventListener('pointerdown', countHostTap, {capture: true, passive: true});
  const topNav = navigationOf(host);
  // When the page was last shown again (the app back in front): -1 while it has been shown since its start.
  let shownAt = -1;
  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) longTaskMs = Math.max(longTaskMs, Math.round(entry.duration));
    });
    observer.observe({type: 'longtask', buffered: false});
  } catch {
    // WebKit has no long-task timing: the worker's gap is the measure there.
  }
  // A frame asked for at a beat and still not drawn: the page runs but paints nothing (a frozen screen). One request
  // per beat, never a running loop.
  // Hidden pages need not draw. Never let time in the background count towards a visible frame stall.
  let frame: {at: number; id: number} | null = null;
  const cancelFrame = () => {
    if (frame) win.cancelAnimationFrame(frame.id);
    frame = null;
  };
  // A first frame is evidence that WebKit scheduled a paint, not proof of touch or HA connectivity.
  let left = false;
  let resumedAt: number | null = null;
  const askFrame = () => {
    if (frame || typeof win.requestAnimationFrame !== 'function') return;
    const pending = {at: win.performance.now(), id: 0};
    frame = pending;
    pending.id = win.requestAnimationFrame(() => {
      if (frame !== pending) return;
      frame = null;
      if (resumedAt !== null && win.document.visibilityState === 'visible') {
        const elapsed = win.performance.now() - resumedAt;
        resumedAt = null;
        recordFault('resume_frame', elapsed >= 500 ? 'slow' : 'ok', elapsed);
      }
    });
  };
  // Counted every 30 s at most: the strings it reads are the page's largest.
  let stored = {at: -Infinity, kb: 0};
  const storageKb = () => {
    const now = win.performance.now();
    if (now - stored.at < 30_000) return stored.kb;
    stored = {at: now, kb: countStorage()};
    return stored.kb;
  };
  const countStorage = () => {
    try {
      let chars = 0;
      for (let i = 0; i < (storage?.length ?? 0); i++) {
        const key = storage?.key(i) ?? '';
        chars += key.length + (storage?.getItem(key)?.length ?? 0);
      }
      return Math.round((chars * 2) / 1024);
    } catch {
      return -1;
    }
  };
  const snapshot = (visible: boolean) => {
    const now = win.performance.now();
    return {
      ...crumb(),
      tap,
      tapAgoS: tapAt ? Math.round((now - tapAt) / 1000) : -1,
      frameWaitMs: frame ? Math.round(now - frame.at) : 0,
      connected: source.connected(),
      uptimeS: Math.round((now - started) / 1000),
      visible,
      longTaskMs,
      taps,
      hostTaps,
      shownAgoS: shownAt < 0 ? -1 : Math.round((now - shownAt) / 1000),
      topUpS: host ? Math.round(host.performance.now() / 1000) : -1,
      topNav,
      nested,
      rebuilds,
    };
  };
  const census = () => {
    const doc = win.document;
    const memory = (win.performance as {memory?: {usedJSHeapSize?: number}}).memory;
    // What holds memory on the wall (2 Dec, a WebView killed on Ro): canvases and their pixels, pictures with a
    // source, running animations (each a layer), and what the page keeps in localStorage.
    const canvases = Array.from(doc.getElementsByTagName('canvas'));
    return {
      dom: doc.getElementsByTagName('*').length,
      imgs: doc.querySelectorAll('img').length,
      imgSrc: doc.querySelectorAll('img[src]').length,
      canvases: canvases.length,
      canvasKpx: Math.round(canvases.reduce((sum, canvas) => sum + canvas.width * canvas.height, 0) / 1000),
      anims: typeof doc.getAnimations === 'function' ? doc.getAnimations().length : -1,
      storageKb: storageKb(),
      ...(memory?.usedJSHeapSize ? {heapMb: Math.round(memory.usedJSHeapSize / 1e6)} : {}),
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
  // The last session reloaded itself (reload.ts): why, reported once with the death check (never both: a reload is a
  // clean exit, so it leaves no alive mark).
  let why: string | null = null;
  try {
    why = storage?.getItem(RELOAD_WHY_KEY) ?? null;
    storage?.removeItem(RELOAD_WHY_KEY);
  } catch {
    why = null;
  }
  const reloaded = why ? (() => {
    try {
      const parsed = JSON.parse(why) as {at: number; why: unknown};
      const reason = typeof parsed.why === 'string' ? parsed.why.slice(0, 32) : 'panel';
      return {kind: 'reloaded', ageMs: Math.max(0, Date.now() - parsed.at), why: reason};
    } catch {
      return null;
    }
  })() : null;
  // A reload that never got its clean exit (the page died on the way) is the death, with the reload's reason.
  const firstReport = died ? {...died, ...(reloaded ? {why: reloaded.why} : {})} : reloaded;
  const diedTimer = firstReport ? win.setTimeout(() => {
    report(firstReport);
  }, 5000) : undefined;
  let worker: Worker | null = null;
  try {
    worker = new Worker(new URL('./stall-worker.ts', import.meta.url), {type: 'module'});
  } catch {
    worker = null;
  }
  let pageHidden = false;
  let lastAlive = 0;
  const save = (current: ReturnType<typeof snapshot>) => {
    try {
      storage?.setItem(ALIVE_KEY, JSON.stringify({at: Date.now(), crumb: current}));
    } catch {
      // Without storage a killed page is not reported; stalls still are.
    }
  };
  const renew = renewer(source);
  // Keep the frame watchdog exact every second. In idle time only rescan the DOM on the five-second
  // storage beat. Refresh earlier on a screen change, interaction or sign of trouble.
  let lastBeat: ReturnType<typeof snapshot> | null = null;
  let resources: ReturnType<typeof census> | null = null;
  const beat = () => {
    if (pageHidden || win.document.visibilityState !== 'visible') return;
    renew();
    const current = snapshot(true);
    const persist = Date.now() - lastAlive >= ALIVE_MS;
    if (!resources || persist || lastBeat?.screen !== current.screen || lastBeat.rest !== current.rest ||
      lastBeat.taps !== taps || lastBeat.hostTaps !== hostTaps || longTaskMs || current.frameWaitMs) {
      resources = census();
    }
    lastBeat = current;
    askFrame();
    const data = {...current, ...resources};
    worker?.postMessage({type: 'beat', token: tokenOf(source), crumb: data});
    longTaskMs = 0;
    if (persist) {
      lastAlive = Date.now();
      save(data);
    }
    onFrameWait?.(current.frameWaitMs);
  };
  let timer: number | undefined;
  const run = (visible: boolean) => {
    if (visible && timer === undefined) timer = win.setInterval(beat, BEAT_MS);
    if (!visible) {
      win.clearInterval(timer);
      timer = undefined;
      lastBeat = null;
      longTaskMs = 0;
    }
  };
  // A clean exit (a reload, HA navigating away, the app closing the page) is not a death.
  const clean = () => {
    cancelFrame();
    try {
      storage?.removeItem(ALIVE_KEY);
    } catch {
      // Nothing to clear.
    }
  };
  // Arm the worker before the first foreground resync can block JS. No DOM census or storage scan on wake.
  const visibility = (visible: boolean) => {
    cancelFrame();
    if (visible) {
      shownAt = win.performance.now();
      if (left) resumedAt = shownAt;
    } else resumedAt = null;
    left = !visible;
    run(visible);
    const current = snapshot(visible);
    worker?.postMessage({type: 'visibility', token: tokenOf(source), crumb: current});
    if (!pageHidden) save(current);
    if (visible) askFrame();
    onFrameWait?.(0);
  };
  const shown = () => {
    const visible = win.document.visibilityState === 'visible';
    if (visible) pageHidden = false;
    visibility(visible);
  };
  const hide = () => {
    pageHidden = true;
    visibility(false);
    clean();
  };
  run(win.document.visibilityState === 'visible');
  win.addEventListener('pagehide', hide, true);
  win.document.addEventListener('visibilitychange', shown, true);
  win.addEventListener('pageshow', shown, true);
  return () => {
    run(false);
    if (diedTimer !== undefined) win.clearTimeout(diedTimer);
    win.removeEventListener('pointerdown', onTap, {capture: true});
    host?.removeEventListener('pointerdown', countHostTap, {capture: true});
    win.document.removeEventListener('visibilitychange', shown, true);
    win.removeEventListener('pageshow', shown, true);
    win.removeEventListener('pagehide', hide, true);
    observer?.disconnect();
    worker?.terminate();
    clean();
    onFrameWait?.(0);
  };
}

// The wall iPad sleeps. When the page is shown again (visibilitychange → visible, or a pageshow from the
// back-forward cache) the transport re-reads everything from HA's current `hass`, and reads HA does not push
// (forecasts, timers) are asked again. Nothing is replayed: a wish that was in flight stays as it is. A wake fires
// both events (and often a page shown twice in a row): they are one resync, never a second round of every read
// within RESYNC_QUIET_MS.
import type {HaTransport} from './transport';
import {transport as appTransport} from './transport';

export const RESYNC_QUIET_MS = 1500;

export function installResync(source: HaTransport = appTransport, win: Window = globalThis.window,
  now: () => number = () => win.performance.now()): () => void {
  const doc = win.document;
  let last = -Infinity;
  const resync = () => {
    const at = now();
    if (at - last < RESYNC_QUIET_MS) return;
    last = at;
    source.resync();
  };
  // Companion can resume HA's document without sending the same event to its custom iframe.
  // Only listen to a same-origin parent. A short focus change inside HA is not a sleep cycle.
  let parent: Window | null = null;
  let blurred: number | null = null;
  const blur = () => { blurred ??= now(); };
  const visible = () => {
    blurred = null;
    if (doc.visibilityState === 'visible') resync();
  };
  const focus = () => {
    const away = blurred !== null && now() - blurred >= RESYNC_QUIET_MS;
    blurred = null;
    // A visible desktop window keeps receiving HA pushes while unfocused. Don't invalidate its speaker
    // placement just because another window was in front. iPad (even in desktop mode) can resume with
    // focus alone. Real visibility changes, pageshow and broken links still take the full recovery path.
    if (away && (win.navigator.maxTouchPoints !== 0 || !source.connected())) visible();
  };
  const hostVisible = () => {
    if (!parent?.document.hidden) visible();
  };
  try {
    if (win.parent !== win) {
      win.parent.document.addEventListener('visibilitychange', hostVisible);
      parent = win.parent;
    }
  } catch { /* Cross-origin hosts cannot be observed. */ }
  const windows = parent ? [win, parent] : [win];
  for (const target of windows) {
    target.addEventListener('blur', blur);
    target.addEventListener('focus', focus);
    target.addEventListener('pageshow', visible);
  }
  doc.addEventListener('visibilitychange', visible);
  return () => {
    doc.removeEventListener('visibilitychange', visible);
    parent?.document.removeEventListener('visibilitychange', hostVisible);
    for (const target of windows) {
      target.removeEventListener('blur', blur);
      target.removeEventListener('focus', focus);
      target.removeEventListener('pageshow', visible);
    }
  };
}

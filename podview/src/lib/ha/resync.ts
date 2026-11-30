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
  const visible = () => {
    if (doc.visibilityState === 'visible') resync();
  };
  doc.addEventListener('visibilitychange', visible);
  win.addEventListener('pageshow', resync);
  return () => {
    doc.removeEventListener('visibilitychange', visible);
    win.removeEventListener('pageshow', resync);
  };
}

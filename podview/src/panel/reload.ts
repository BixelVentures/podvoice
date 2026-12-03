// The one way the panel reloads itself (the upkeep's daily and recovery reloads, a stale bundle after an update).
//
// Home Assistant writes the panel's iframe with document.write (ha-panel-custom, embed_iframe), so the iframe's own
// URL is HA's page (/podview). In WebKit (the wall's Companion app) the iframe's location.reload() loads that URL
// into the iframe: all of Home Assistant boots again inside the panel's iframe and opens PodView inside it, a page in
// a page, until the app stops answering and must be restarted (Chromium loads about:blank instead, so a Mac never
// shows it). The panel therefore reloads HA's own page, the top window, never its iframe.
//
// A reload can never loop: none in the first two minutes after the page started, and at most one every 10 minutes,
// kept in localStorage (it outlives the app being closed); without storage there is no guard and nothing reloads.
import {RELOAD_WHY_KEY} from './stall';

export const RELOAD_KEY = 'podview.last-reload';
export const RELOAD_EVERY_MS = 10 * 60_000;
export const RELOAD_STARTUP_MS = 2 * 60_000;

// When this document started (the module is evaluated once per page load).
const PAGE_STARTED = Date.now();

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** The panel's lasting storage (localStorage, else sessionStorage), or null in a private mode that refuses both. */
export function lastingStore(win: Window): Store | null {
  for (const read of [() => win.localStorage, () => win.sessionStorage]) {
    try {
      return read();
    } catch {
      // Refused: try the next.
    }
  }
  return null;
}

// HA's page: the top window when the panel may reach it (same origin, as HA's iframe is), else null.
function topWindow(win: Window): Window | null {
  try {
    const top = win.top ?? win;
    // Reading the href throws for a cross-origin top: then there is nothing the panel may reload.
    return typeof top.location.href === 'string' ? top : null;
  } catch {
    return null;
  }
}

export interface ReloadGate {
  win: Window;
  /** Why (»daily«, »recovery«, »stale-bundle«): kept for the next load's flight recorder (stall.ts). */
  why?: string;
  storage?: Store | null;
  now?: number;
  startedAt?: number;
}

/** Whether a reload would be allowed now (no side effects). */
export function reloadAllowed({win, storage = lastingStore(win), now = Date.now(), startedAt = PAGE_STARTED}:
  ReloadGate): boolean {
  if (now - startedAt < RELOAD_STARTUP_MS || !storage || !topWindow(win)) return false;
  try {
    const last = Number(storage.getItem(RELOAD_KEY));
    return !(Number.isFinite(last) && last > 0 && now - last < RELOAD_EVERY_MS && last <= now);
  } catch {
    return false;
  }
}

/** Reloads HA's page (the top window) when allowed; the guard is written first. Returns whether it reloaded. */
export function reloadPage(gate: ReloadGate): boolean {
  const {win, storage = lastingStore(win), now = Date.now(), why = ''} = gate;
  if (!reloadAllowed({...gate, storage, now})) return false;
  const top = topWindow(win);
  if (!top || !storage) return false;
  try {
    storage.setItem(RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  try {
    storage.setItem(RELOAD_WHY_KEY, JSON.stringify({at: now, why: why || 'panel'}));
  } catch {
    // The reload goes ahead; the next load only does not say why.
  }
  top.location.reload();
  return true;
}

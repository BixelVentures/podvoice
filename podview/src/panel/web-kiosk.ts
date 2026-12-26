// HA's sidebar-mixin handles this event in the parent window. It changes that frontend only,
// never Companion's native kiosk, HA's saved sidebar preference or another open tab.
import {recordDeviceFault} from '../lib/diagnostics/faults';

const eventName = 'hass-kiosk-mode';
const key = 'podview.web-kiosk.v1';
const owner = Symbol.for(key);
type Host = Window & {[owner]?: () => boolean};
type App = HTMLElement & {hass?: {kioskMode?: boolean}};
type Wake = 'off' | 'pending' | 'held' | 'activation' | 'unavailable';

const listeners = new Set<() => void>();
let snapshot: {available: boolean; enabled: boolean; wake: Wake} = {available: false, enabled: false, wake: 'off'};
let change: ((enabled: boolean) => void) | undefined;

export function getWebKioskSnapshot() {
  return snapshot;
}

export function subscribeWebKiosk(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setWebKiosk(enabled: boolean) {
  change?.(enabled);
}

function publish(available: boolean, enabled: boolean, wake: Wake) {
  if (snapshot.available === available && snapshot.enabled === enabled && snapshot.wake === wake) return;
  snapshot = {available, enabled, wake};
  for (const listener of listeners) listener();
}

// Request on HA's top document. The browser may refuse, revoke, or finish granting a lock
// after its page has gone away. WebKit can require transient activation on a fresh document.
// A failed automatic request gets one attempt in a real input event, never a polling loop.
function screenWake(host: Window, needed: () => boolean, changed: () => void) {
  let state: Wake = 'off';
  let sentinel: WakeLockSentinel | undefined;
  let requesting: 'auto' | 'activated' | false = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let recoveries = 0;
  let heldAt = 0;
  function recover() {
    if (!needed() || retry || recoveries >= 2) return;
    recoveries++;
    retry = setTimeout(() => {
      retry = undefined;
      if (needed() && !sentinel && !requesting && state === 'unavailable') {
        state = 'off';
        changed();
      }
    }, recoveries === 1 ? 600 : 2500);
  }
  let generation = 0;
  function lost() {
    sentinel = undefined;
    state = 'unavailable';
    if (needed()) {
      if (Date.now() - heldAt > 30000) recoveries = 0;
      recordDeviceFault('wake_lost');
      recover();
    }
  }
  function revoked() {
    lost();
    changed();
  }
  function drop(lock: WakeLockSentinel) {
    lock.removeEventListener('release', revoked);
    if (!lock.released) void lock.release().catch(() => undefined);
  }
  async function request(api: WakeLock, ticket: number, gesture: boolean) {
    // WebKit can still report activation from an earlier tap when HA opens the panel.
    // Only a request started by our input handler has used the new gesture.
    const activated = gesture || !!(host.navigator as Partial<Navigator>).userActivation?.isActive;
    requesting = gesture ? 'activated' : 'auto';
    // A suspended WebKit request can outlive its document. Never let it block the next foreground.
    deadline = setTimeout(() => {
      generation++;
      deadline = undefined;
      requesting = false;
      if (!needed()) return;
      state = 'unavailable';
      recordDeviceFault('wake_unavailable');
      recover();
      changed();
    }, 4500);
    const timer = deadline;
    try {
      const lock = await api.request('screen');
      if (ticket !== generation || !needed()) {
        drop(lock);
      } else if (lock.released) {
        state = 'unavailable';
        recordDeviceFault('wake_lost');
        recover();
      } else {
        sentinel = lock;
        heldAt = Date.now();
        recordDeviceFault('wake_unavailable', false);
        recordDeviceFault('wake_lost', false);
        recordDeviceFault('wake_denied', false);
        recordDeviceFault('wake_activation_needed', false);
        lock.addEventListener('release', revoked, {once: true});
        state = 'held';
      }
    } catch (error) {
      // The exception is from the top window, so instanceof across frames is unreliable.
      if (ticket === generation) {
        const denied = error && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError';
        state = denied && !activated ? 'activation' : 'unavailable';
        if (needed()) {
          if (denied) {
            recordDeviceFault(state === 'activation' ? 'wake_activation_needed' : 'wake_denied');
          } else {
            recordDeviceFault('wake_unavailable');
            recover();
          }
        }
      }
    } finally {
      if (deadline === timer) {
        clearTimeout(deadline);
        requesting = false;
        changed();
      }
    }
  }
  return (resume = false, gesture = false): Wake => {
    if (!needed()) {
      if (state !== 'off') generation++;
      // A pending request from the previous visit cannot use the next visit's touch.
      if (requesting) requesting = 'auto';
      clearTimeout(retry);
      retry = undefined;
      recoveries = 0;
      state = 'off';
      if (sentinel) drop(sentinel);
      sentinel = undefined;
      return state;
    }
    if (sentinel?.released) {
      // HA can check the lock before the release event. Recover here and ignore the old lock's late event.
      drop(sentinel);
      lost();
    }
    if (state === 'activation' && !gesture && !resume) return state;
    if (!sentinel && (state !== 'unavailable' || resume || gesture)) {
      const api = (host.navigator as Partial<Navigator>).wakeLock;
      if (typeof api?.request !== 'function') {
        recordDeviceFault('wake_unavailable');
        state = 'unavailable';
        return state;
      }
      state = 'pending';
      // A late automatic denial must not waste the user's first touch. Only supersede
      // the automatic request. The rest of the same gesture joins the activated request.
      if (requesting === 'auto' && gesture) {
        clearTimeout(deadline);
        generation++;
        requesting = false;
      }
      if (!requesting) void request(api, generation, gesture);
    }
    return state;
  };
}

export function installWebKiosk(win: Window = window): () => void {
  const host: Host = win.parent;
  const frame = win.frameElement;
  const panel = frame?.parentElement;
  if (host === win || frame?.localName !== 'iframe' || panel?.localName !== 'ha-panel-custom' ||
    !frame.isConnected || frame.ownerDocument !== host.document) return () => undefined;
  const app = host.document.querySelector<App>('home-assistant');
  if (!app || typeof app.hass?.kioskMode !== 'boolean') return () => undefined;

  let enabled = false;
  try {
    enabled = win.localStorage.getItem(key) === '1';
  } catch {
    // Private browsing can still use the switch for this visit.
  }
  // HA can create the new iframe before detaching its predecessor. Transfer the original
  // ownership rather than interpreting our own earlier request as Companion's setting.
  let owns = host[owner]?.() ?? false;
  let stopped = false;
  let sending: Event | undefined;
  function send(enable: boolean) {
    sending = new CustomEvent(eventName, {detail: {enable}});
    host.dispatchEvent(sending);
    sending = undefined;
  }
  function release() {
    if (!owns) return;
    owns = false;
    if (app?.hass?.kioskMode === true) send(false);
  }
  const here = () => frame.isConnected && !frame.closest('[hidden]') &&
    /^\/podview(?:\/|$)/.test(host.location.pathname);
  let away = false;
  const wake = screenWake(host, () => !stopped && enabled && !away && !host.document.hidden &&
    !win.document.hidden && here(), update);
  let lastGesture = -Infinity;
  function update(resume = false) {
    if (stopped) return;
    const state = wake(resume);
    // Only throttle within one visible visit. A quick app switch can fit inside the 3 s cooldown.
    if (state === 'off') lastGesture = -Infinity;
    publish(here(), enabled, state);
  }
  // Touch activation is available at pointerup/touchend. Listen inside PodView in capture
  // so even a control that stops propagation keeps its own action. No gesture is consumed.
  const inputs = ['pointerup', 'touchend', 'click', 'keydown'];
  const activate = (event: Event) => {
    if (stopped || !enabled || !event.isTrusted || !here()) return;
    if (snapshot.wake !== 'activation' && snapshot.wake !== 'unavailable' && snapshot.wake !== 'pending') return;
    if (snapshot.wake === 'unavailable' && Date.now() - lastGesture < 3000) return;
    if ('key' in event && event.key === 'Escape') return;
    lastGesture = Date.now();
    publish(true, enabled, wake(false, true));
  };
  const resume = () => {
    away = false;
    update(true);
    sync();
  };
  const hide = () => { away = true; update(); };
  function sync() {
    if (stopped) return;
    const active = here();
    update();
    if (!active || !enabled) release();
    else if (app?.hass?.kioskMode === false) {
      owns = true;
      send(true);
    }
  }
  function external(event: Event) {
    if (event === sending) return;
    // Companion may take over even if kiosk was already on. Never undo that request.
    owns = false;
    if ((event as CustomEvent<{enable?: boolean} | null>).detail?.enable === false) queueMicrotask(sync);
  }
  change = next => {
    if (!here() || enabled === next) return;
    enabled = next;
    try {
      win.localStorage.setItem(key, enabled ? '1' : '0');
    } catch {
      // Keep the choice in this frame.
    }
    sync();
  };
  // A tab or app switch does not leave PodView. Only HA navigation, parking or detaching it does.
  const observer = new MutationObserver(sync);
  observer.observe(frame, {attributeFilter: ['hidden']});
  observer.observe(panel, {childList: true, attributeFilter: ['hidden']});
  if (panel.parentNode) observer.observe(panel.parentNode, {childList: true});
  for (const page of [host, win]) {
    for (const input of inputs) page.document.addEventListener(input, activate, {capture: true, passive: true});
  }
  // HA can give its sidebar back while a drawer is visible. Recheck only after it closes.
  const drawerClosed = () => { queueMicrotask(sync); };
  host.document.addEventListener('hass-drawer-closed', drawerClosed, true);
  host.addEventListener(eventName, external);
  host.addEventListener('location-changed', sync);
  host.addEventListener('popstate', sync);
  host.addEventListener('focus', resume);
  for (const page of [host, win]) {
    page.document.addEventListener('visibilitychange', resume);
    page.addEventListener('pageshow', resume);
    page.addEventListener('pagehide', hide);
  }
  const stop = (transfer = false) => {
    if (stopped) return false;
    stopped = true;
    observer.disconnect();
    for (const page of [host, win]) {
      for (const input of inputs) page.document.removeEventListener(input, activate, true);
    }
    host.document.removeEventListener('hass-drawer-closed', drawerClosed, true);
    host.removeEventListener(eventName, external);
    host.removeEventListener('location-changed', sync);
    host.removeEventListener('popstate', sync);
    host.removeEventListener('focus', resume);
    for (const page of [host, win]) {
      page.document.removeEventListener('visibilitychange', resume);
      page.removeEventListener('pageshow', resume);
      page.removeEventListener('pagehide', hide);
    }
    wake();
    Reflect.deleteProperty(host, owner);
    change = undefined;
    if (!transfer) release();
    publish(false, false, 'off');
    return owns;
  };
  host[owner] = () => stop(true);
  sync();
  return () => { stop(); };
}

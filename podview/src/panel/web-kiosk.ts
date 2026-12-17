// HA's sidebar-mixin handles this event in the parent window. It changes that frontend only,
// never Companion's native kiosk, HA's saved sidebar preference or another open tab.
const eventName = 'hass-kiosk-mode';
const key = 'podview.web-kiosk.v1';
const owner = Symbol.for(key);
type Host = Window & {[owner]?: () => boolean};
type App = HTMLElement & {hass?: {kioskMode?: boolean}};

const listeners = new Set<() => void>();
let snapshot = {available: false, enabled: false};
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

function publish(available: boolean, enabled: boolean) {
  if (snapshot.available === available && snapshot.enabled === enabled) return;
  snapshot = {available, enabled};
  for (const listener of listeners) listener();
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
  function sync() {
    if (stopped) return;
    const active = here();
    publish(active, enabled);
    if (!active || !enabled) release();
    else if (!owns && app?.hass?.kioskMode === false) {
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
  host.addEventListener(eventName, external);
  host.addEventListener('location-changed', sync);
  host.addEventListener('popstate', sync);
  const stop = (transfer = false) => {
    if (stopped) return false;
    stopped = true;
    observer.disconnect();
    host.removeEventListener(eventName, external);
    host.removeEventListener('location-changed', sync);
    host.removeEventListener('popstate', sync);
    Reflect.deleteProperty(host, owner);
    change = undefined;
    if (!transfer) release();
    publish(false, false);
    return owns;
  };
  host[owner] = () => stop(true);
  sync();
  return () => { stop(); };
}

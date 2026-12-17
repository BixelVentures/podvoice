// HA's own page around the panel. With embed_iframe the panel's iframe sits in HA's frontend, whose document can still
// rubber-band and, at its top, pull the Companion app's refresh control: on the wall the whole page moved under a
// finger (owner, 30 Nov). While PodView is shown, HA's html and body (same origin, so the panel may) neither scroll nor
// overscroll. The panel uses the same guard policy in both documents. Everything is restored when it leaves.
import {cssOverscrollOnly} from '../ui/scroll-guard';

// After an iPad app switch, HA's 100vh can shrink to 948px while both the window and PodView's
// 100dvh frame still reach 954px. The resulting strip is outside PodView. Leave room for HA's
// header and sidebar whenever the frame does not occupy the whole window.
function fullscreenHeight(host: Window, frame: Element): string {
  const box = frame.getBoundingClientRect();
  const {innerWidth, innerHeight} = host;
  return innerHeight > 0 && Math.abs(box.top) < 1 && Math.abs(box.left) < 1 &&
    Math.abs(box.width - innerWidth) < 1 && Math.abs(box.height - innerHeight) < 1
    ? `${String(innerHeight)}px` : '';
}

function hostWindow(win: Window): Window | null {
  try {
    const parent = win.parent;
    if (parent === win) return null;
    // Reading the document throws for a cross-origin parent: then there is nothing the panel may touch.
    return typeof parent.document.title === 'string' ? parent : null;
  } catch {
    return null;
  }
}

// Start the system swipe in HA, outside the embedded document. In Companion kiosk a cancelled
// bottom swipe originating in the iframe can leave the page without any subsequent touches.
// Stay inside the canvas bottom padding (24/1180), with no paint, focus or gesture handlers.
function systemEdge(doc: Document) {
  const edge = doc.createElement('div');
  edge.setAttribute('data-podview-system-edge', '');
  edge.setAttribute('aria-hidden', 'true');
  edge.style.cssText = 'position:fixed;inset:auto 0 0;height:min(18px,2vw);z-index:2147483647;' +
    'pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none;background:transparent';
  doc.body.appendChild(edge);
  return edge;
}

// HA may attach the replacement iframe before disconnecting its predecessor. The owner has to live
// on their shared document: module-local state is private to each iframe.
const owner = Symbol.for('podview.host-lock');
type HostDocument = Document & {[owner]?: () => void};

export function installHostLock(win: Window = window): () => void {
  const host = hostWindow(win);
  if (!host) return () => undefined;
  const doc: HostDocument = host.document;
  const frame = win.frameElement;
  const inner = win.document;
  // On modern iPads, keep only a passive detach check. CSS still locks HA's viewport.
  const passive = cssOverscrollOnly(win);
  const wall = passive && win.navigator.userAgent.includes('Home Assistant/') &&
    frame?.parentElement?.localName === 'ha-panel-custom';
  let height = '';
  let away = false;
  let collapsed = false;
  let release: (() => void) | undefined;

  function visible() {
    return !away && !collapsed && !inner.hidden && (!frame || (frame.isConnected && !frame.closest('[hidden]')));
  }
  function sync() {
    if (!visible()) {
      release?.();
      return;
    }
    if (!host) return;
    const next = wall ? fullscreenHeight(host, frame) : '';
    if (release && height === next) return;
    doc[owner]?.();
    height = next;
    const edge = height ? systemEdge(doc) : null;
    const elements = [doc.documentElement, doc.body];
    const styles = {overflow: 'hidden', 'overscroll-behavior': 'none', ...(height ? {'min-height': height} : {})};
    const kept = elements.flatMap(node => Object.entries(styles).map(([name, locked]) => ({
      node, name, value: node.style.getPropertyValue(name), priority: node.style.getPropertyPriority(name),
      locked,
    })));
    for (const {node, name, locked} of kept) node.style.setProperty(name, locked, 'important');
    const hold = (event: TouchEvent) => {
      // HA can park the iframe without dispatching a pagehide. Never swallow the first move outside it.
      if (frame && (!frame.isConnected || frame.closest('[hidden]'))) {
        release?.();
        return;
      }
      if (!passive && event.cancelable && event.touches.length === 1) event.preventDefault();
    };
    host.addEventListener('touchmove', hold, {passive, capture: true});
    if (wall) host.addEventListener('resize', sync);
    release = () => {
      edge?.remove();
      if (wall) host.removeEventListener('resize', sync);
      host.removeEventListener('touchmove', hold, {capture: true});
      for (const {node, name, value, priority, locked} of kept) {
        if (node.style.getPropertyValue(name) !== locked || node.style.getPropertyPriority(name) !== 'important')
          continue;
        if (value) node.style.setProperty(name, value, priority);
        else node.style.removeProperty(name);
      }
      Reflect.deleteProperty(doc, owner);
      release = undefined;
    };
    doc[owner] = release;
  }
  const hide = () => { away = true; release?.(); };
  const show = () => { away = false; sync(); };
  win.addEventListener('pagehide', hide);
  win.addEventListener('pageshow', show);
  inner.addEventListener('visibilitychange', sync);
  // A page switch inside HA can hide the frame with CSS without changing document.visibilityState.
  const Observer = doc.defaultView?.ResizeObserver;
  const observer = frame && Observer ? new Observer(([entry]) => {
    if (!entry) return;
    collapsed = !entry.contentRect.width || !entry.contentRect.height;
    sync();
  }) : null;
  if (frame) observer?.observe(frame);
  sync();
  return () => {
    observer?.disconnect();
    win.removeEventListener('pagehide', hide);
    win.removeEventListener('pageshow', show);
    inner.removeEventListener('visibilitychange', sync);
    hide();
  };
}

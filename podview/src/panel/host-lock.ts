// HA's own page around the panel. With embed_iframe the panel's iframe sits in HA's frontend, whose document can still
// rubber-band and, at its top, pull the Companion app's refresh control: on the wall the whole page moved under a
// finger (owner, 30 Nov). While PodView is shown, HA's html and body (same origin, so the panel may) neither scroll nor
// overscroll. The panel uses the same guard policy in both documents. Everything is restored when it leaves.
import {stageGeometry, STAGE_MARGIN} from '../lib/ui/stage';
import {EDGE_PT} from '../ui/rest-gesture';
import {cssOverscrollOnly} from '../ui/scroll-guard';

// Companion can return with 947.984px for 100vh and 954px for the window. Only allow the
// measured discrepancy at the bottom. A visible HA header or sidebar still owns its space.
function fullscreen(host: Window, frame: Element, root: HTMLElement) {
  const box = frame.getBoundingClientRect();
  const {innerWidth, innerHeight} = host;
  const gap = innerHeight - box.bottom;
  if (box.height <= 0 || box.width <= 0 || Math.abs(box.top) >= 1 || Math.abs(box.left) >= 1 ||
    Math.abs(box.width - innerWidth) >= 1 || Math.abs(gap) > 7) return null;
  // Only Ro reserves the full home gesture. Its cards sit 40 stage units above the bottom.
  // Cap both margins at their scaled size and account for a frame extending below the window.
  const rest = root.hasAttribute('data-pv-rest');
  const fit = stageGeometry(box.width, box.height).scale;
  const scale = Math.min(fit, parseFloat(root.style.getPropertyValue('--pv-stage-scale')) || fit);
  const margin = (rest ? EDGE_PT : STAGE_MARGIN) * scale + Math.min(gap, 0);
  const depth = Math.max(0, Math.floor(Math.min(rest ? EDGE_PT : 18, margin)));
  return {height: `${String(innerHeight)}px`, depth: `${String(depth)}px`};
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
// Stay inside the canvas bottom padding, with no paint, focus or gesture handlers.
function systemEdge(doc: Document) {
  const edge = doc.createElement('div');
  edge.setAttribute('data-podview-system-edge', '');
  edge.setAttribute('aria-hidden', 'true');
  edge.style.cssText = 'position:fixed;inset:auto 0 0;z-index:2147483647;' +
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
  let edge: HTMLElement | null = null;
  let floors: {node: HTMLElement; locked: string}[] = [];
  let claimed = false;
  let away = false;
  let collapsed = false;
  let release: (() => void) | undefined;

  function visible() {
    return !away && !collapsed && (wall || !inner.hidden) &&
      (!frame || (frame.isConnected && !frame.closest('[hidden]')));
  }
  function sync() {
    if (!visible()) {
      release?.();
      return;
    }
    if (!host) return;
    // Keep the original target through cancellation of the system swipe. WebKit may report
    // intermediate dimensions while hidden. A real navigation still releases on pagehide.
    if (wall && (inner.hidden || doc.hidden)) return;
    // Both frames can receive HA focus. A replaced frame must not take ownership back.
    if (claimed && !release && doc[owner]) return;
    const size = wall ? fullscreen(host, frame, inner.documentElement) : null;
    if (release && !!edge === !!size) {
      if (edge && size) {
        if (edge.parentNode !== doc.body) {
          edge.remove();
          edge = systemEdge(doc);
        }
        if (edge.style.height !== size.depth) edge.style.height = size.depth;
        for (const floor of floors) {
          if (floor.locked === size.height || floor.node.style.minHeight !== floor.locked) continue;
          floor.locked = size.height;
          floor.node.style.setProperty('min-height', size.height, 'important');
        }
      }
      return;
    }
    doc[owner]?.();
    edge = size ? systemEdge(doc) : null;
    if (edge && size) edge.style.height = size.depth;
    const elements = [doc.documentElement, doc.body];
    const styles = {overflow: 'hidden', 'overscroll-behavior': 'none', ...(size ? {'min-height': size.height} : {})};
    const kept = elements.flatMap(node => Object.entries(styles).map(([name, locked]) => ({
      node, name, value: node.style.getPropertyValue(name), priority: node.style.getPropertyPriority(name),
      locked,
    })));
    floors = kept.filter(({name}) => name === 'min-height');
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
    release = () => {
      edge?.remove();
      edge = null;
      floors = [];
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
    claimed = true;
  }
  const hide = () => { away = true; release?.(); };
  const show = () => { away = false; sync(); };
  win.addEventListener('pagehide', hide);
  win.addEventListener('pageshow', show);
  inner.addEventListener('visibilitychange', sync);
  const changes = wall ? new MutationObserver(records => {
    if (records.some(record => record.type === 'attributes' || (edge && !edge.isConnected))) sync();
  }) : null;
  if (wall) {
    changes?.observe(inner.documentElement, {attributeFilter: ['data-pv-rest', 'style']});
    changes?.observe(doc.body, {childList: true});
    changes?.observe(frame, {attributeFilter: ['hidden']});
    host.addEventListener('resize', sync);
    host.visualViewport?.addEventListener('resize', sync);
    host.addEventListener('focus', sync);
    host.addEventListener('pageshow', sync);
    doc.addEventListener('visibilitychange', sync);
    win.addEventListener('pv-safe-area', sync);
  }
  // A page switch inside HA can hide the frame with CSS without changing document.visibilityState.
  const Observer = doc.defaultView?.ResizeObserver;
  const observer = frame && Observer ? new Observer(([entry]) => {
    if (!entry || (wall && (inner.hidden || doc.hidden))) return;
    collapsed = !entry.contentRect.width || !entry.contentRect.height;
    sync();
  }) : null;
  if (frame) observer?.observe(frame);
  sync();
  return () => {
    observer?.disconnect();
    changes?.disconnect();
    if (wall) {
      host.removeEventListener('resize', sync);
      host.visualViewport?.removeEventListener('resize', sync);
      host.removeEventListener('focus', sync);
      host.removeEventListener('pageshow', sync);
      doc.removeEventListener('visibilitychange', sync);
      win.removeEventListener('pv-safe-area', sync);
    }
    win.removeEventListener('pagehide', hide);
    win.removeEventListener('pageshow', show);
    inner.removeEventListener('visibilitychange', sync);
    hide();
  };
}

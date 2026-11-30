// HA's own page around the panel. With embed_iframe the panel's iframe sits in HA's frontend, whose document can still
// rubber-band and, at its top, pull the Companion app's refresh control: on the wall the whole page moved under a
// finger (owner, 30 Nov). While PodView is shown, HA's html and body (same origin, so the panel may) neither scroll nor
// overscroll, and a touch that reaches HA's page outside the panel moves nothing (the panel's own document has its scroll
// guard, ui/scroll-guard.ts). Everything is put back as it was when the panel leaves.
const STYLES = ['overflow', 'overscroll-behavior'] as const;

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

export function installHostLock(win: Window = window): () => void {
  const host = hostWindow(win);
  if (!host) return () => undefined;
  const doc = host.document;
  const elements: HTMLElement[] = [doc.documentElement, doc.body];
  const kept = elements.map(node => STYLES.map(name => [name, node.style.getPropertyValue(name),
    node.style.getPropertyPriority(name)] as const));
  for (const node of elements) {
    node.style.setProperty('overflow', 'hidden', 'important');
    node.style.setProperty('overscroll-behavior', 'none', 'important');
  }
  // A move that starts on HA's page (outside the panel's iframe) is never a scroll there.
  const hold = (event: TouchEvent) => {
    if (event.cancelable && event.touches.length === 1) event.preventDefault();
  };
  host.addEventListener('touchmove', hold, {passive: false, capture: true});
  return () => {
    host.removeEventListener('touchmove', hold, {capture: true});
    elements.forEach((node, index) => {
      for (const [name, value, priority] of kept[index] ?? []) {
        if (value) node.style.setProperty(name, value, priority);
        else node.style.removeProperty(name);
      }
    });
  };
}

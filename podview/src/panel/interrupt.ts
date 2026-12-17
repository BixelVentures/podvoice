// A transition or drag belongs to the current foreground session. Companion can suspend
// just the HA host without delivering a matching event to the panel's iframe. Finishing
// an already settled transition or discarding an already cancelled gesture is a no-op.
export function onPanelInterrupt(interrupt: () => void, win: Window = window): () => void {
  const targets = [win];
  try {
    const host = win.parent;
    if (host !== win && host.document !== win.document) targets.push(host);
  } catch { /* Cross-origin embedding only exposes the panel itself. */ }
  const cleanups = targets.map(target => {
    const doc = target.document;
    doc.addEventListener('visibilitychange', interrupt);
    target.addEventListener('pagehide', interrupt);
    target.addEventListener('pageshow', interrupt);
    return () => {
      doc.removeEventListener('visibilitychange', interrupt);
      target.removeEventListener('pagehide', interrupt);
      target.removeEventListener('pageshow', interrupt);
    };
  });
  return () => { for (const remove of cleanups) remove(); };
}

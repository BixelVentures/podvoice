// The stage never moves under a finger (owner, 27 Nov: »no pull-to-refresh and no overscroll bounce; the whole
// PodView stage is fixed«). html and body already say overscroll-behavior: none, but WKWebView (HA Companion) still
// rubber-bands a touch no scroller takes, and hands a pull at a list's top on to the page (pull-to-refresh). So one
// non-passive touchmove listener per window (except on modern iPads) holds moves no scroller can take in its
// direction: a list scrolls as long as it has room, and past its edge nothing moves at all. A control that owns its
// drag (a slider, Cover Flow: touch-action none) is not a scroll and is left alone; so is a pinch.
const installed = new WeakSet<Window>();

// WebKit #306598: an active touchmove listener can leave iOS waiting forever for a gesture reply.
// On iPad, including desktop mode, let the stage and HA host contain overscroll in CSS instead.
// A native edge bounce may still occur in Companion. Losing touch throughout the app is worse.
export function cssOverscrollOnly(win: {navigator?: Navigator; CSS?: Partial<Pick<typeof CSS, 'supports'>>}): boolean {
  const nav = win.navigator;
  if (!nav || !(nav.platform === 'iPad' || nav.userAgent.includes('iPad') ||
    (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1))) return false;
  return win.CSS?.supports?.('overscroll-behavior', 'none') === true;
}

/** Whether `node` can still scroll for a finger moving by (dx, dy) (a finger moving down scrolls towards the top). */
export function canScroll(node: Element, dx: number, dy: number, win: Window): boolean {
  const style = win.getComputedStyle(node);
  if (Math.abs(dy) >= Math.abs(dx)) {
    if (!/auto|scroll/.test(style.overflowY) || node.scrollHeight <= node.clientHeight + 1) return false;
    return dy > 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight - 1;
  }
  if (!/auto|scroll/.test(style.overflowX) || node.scrollWidth <= node.clientWidth + 1) return false;
  const left = Math.abs(node.scrollLeft);
  return dx > 0 ? left > 0 : left + node.clientWidth < node.scrollWidth - 1;
}

/** Whether a touch moving by (dx, dy) over `target` is taken by something under it (a scroller with room left, or a
 *  control that owns the gesture). */
export function takesMove(target: Element | null, dx: number, dy: number, win: Window): boolean {
  for (let node = target; node && node !== win.document.documentElement; node = node.parentElement) {
    if (node.closest('input,textarea,[contenteditable]:not([contenteditable="false"])') === node) return true;
    if (win.getComputedStyle(node).touchAction === 'none') return true;
    if (canScroll(node, dx, dy, win)) return true;
  }
  return false;
}

export function installScrollGuard(win: Window = window): void {
  if (installed.has(win) || cssOverscrollOnly(win)) return;
  installed.add(win);
  // One decision per touch, on its first move: a scroll that has started is the browser's (its later moves cannot be
  // cancelled anyway), and a held touch stays held, so a list is never read again frame by frame.
  let from: {x: number; y: number} | null = null;
  let held = false;
  const release = () => {
    from = null;
    held = false;
  };
  // WebKit can put the app away mid-gesture, without delivering its final touchend.
  win.addEventListener('touchend', release, {passive: true, capture: true});
  win.addEventListener('touchcancel', release, {passive: true, capture: true});
  win.addEventListener('pagehide', release);
  win.document.addEventListener('visibilitychange', release);
  win.addEventListener('touchstart', event => {
    const touch = event.touches[0];
    from = event.touches.length === 1 && touch ? {x: touch.clientX, y: touch.clientY} : null;
    held = false;
  }, {passive: true, capture: true});
  win.addEventListener('touchmove', event => {
    if (held && event.cancelable) {
      event.preventDefault();
      return;
    }
    const touch = event.touches[0];
    if (!from || !touch || event.touches.length !== 1 || !event.cancelable) return;
    const dx = touch.clientX - from.x;
    const dy = touch.clientY - from.y;
    if (!dx && !dy) return;
    from = null;
    if (!takesMove(event.target instanceof Element ? event.target : null, dx, dy, win)) {
      held = true;
      event.preventDefault();
    }
  }, {passive: false, capture: true});
}

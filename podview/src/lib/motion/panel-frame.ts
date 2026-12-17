// Motion queues one batch at a time and will not schedule another until that callback runs.
// Keep just this paint request replaceable across a suspended WebView. Never patch the window's
// scheduler or reissue application work (touches, reads or commands).
let pending: {callback: FrameRequestCallback; id: number} | null = null;

export function requestMotionFrame(callback: FrameRequestCallback): number {
  const ticket = {callback, id: 0};
  pending = ticket;
  ticket.id = window.requestAnimationFrame(time => {
    if (pending !== ticket) return;
    pending = null;
    callback(time);
  });
  return ticket.id;
}

// A late callback for the cancelled ticket cannot advance the next batch.
export function resumeMotionFrame() {
  if (!pending) return;
  window.cancelAnimationFrame(pending.id);
  requestMotionFrame(pending.callback);
}

// The wall's flight recorder, off the main thread (stall.ts feeds it). A page whose main thread stops feeding it for
// STALL_MS while it was visible is stalled: the worker posts the last breadcrumb to HA itself (a worker keeps running
// while the page's JavaScript is stuck). A page that still beats but has drawn no frame for STALL_MS (`frameWaitMs`:
// the screen is frozen while its JavaScript runs) is stalled too. When the feed or the frames come back it posts how
// long the stall lasted.
const STALL_MS = 5000;

interface Beat {
  type: 'beat' | 'visibility';
  token: string;
  crumb: Record<string, unknown> & {visible?: boolean; frameWaitMs?: number};
}

let last = Date.now();
let crumb: Beat['crumb'] = {};
let token = '';
let stalledSince = 0;

function send(body: Record<string, unknown>) {
  if (!token) return;
  void fetch('/api/podvoice/panel_stall', {
    method: 'POST',
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
    body: JSON.stringify(body),
    keepalive: true,
  }).catch(() => undefined);
}

const frozen = (beat: Beat['crumb']) => beat.visible !== false && (beat.frameWaitMs ?? 0) >= STALL_MS;

self.onmessage = (event: MessageEvent<Partial<Beat> | null>) => {
  if (event.data?.type !== 'beat' && event.data?.type !== 'visibility') return;
  const now = Date.now();
  const next = event.data.crumb ?? {};
  if (event.data.token) token = event.data.token;
  last = now;
  // A visibility boundary restarts the clock. Neither hiding nor returning proves the screen recovered.
  if (next.visible === false || event.data.type === 'visibility') {
    stalledSince = 0;
    crumb = next;
    return;
  }
  if (frozen(next)) {
    // The script beats but nothing is drawn: reported once, as a stall, with the beat that says so.
    crumb = next;
    if (!stalledSince) {
      stalledSince = now - (next.frameWaitMs ?? 0);
      send({kind: 'stall', gapMs: next.frameWaitMs ?? 0, crumb});
    }
    return;
  }
  if (stalledSince) send({kind: 'recovered', stalledMs: now - stalledSince, crumb: next});
  stalledSince = 0;
  crumb = next;
};

setInterval(() => {
  const gap = Date.now() - last;
  if (stalledSince || gap < STALL_MS || crumb.visible === false) return;
  stalledSince = last;
  send({kind: 'stall', gapMs: gap, crumb});
}, 1000);

// A module (the page starts it as one; the tests import it).
export {};

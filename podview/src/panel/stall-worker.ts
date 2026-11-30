// The wall's flight recorder, off the main thread (stall.ts feeds it). A page whose main thread stops feeding it for
// STALL_MS while it was visible is stalled: the worker posts the last breadcrumb to HA itself (a worker keeps running
// while the page's JavaScript is stuck). When the feed comes back it posts how long the stall lasted.
const STALL_MS = 5000;

interface Beat {
  type: 'beat';
  token: string;
  crumb: Record<string, unknown> & {visible?: boolean};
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

self.onmessage = (event: MessageEvent<Partial<Beat> | null>) => {
  if (event.data?.type !== 'beat') return;
  const now = Date.now();
  if (stalledSince) send({kind: 'recovered', stalledMs: now - stalledSince, crumb});
  stalledSince = 0;
  last = now;
  crumb = event.data.crumb ?? {};
  if (event.data.token) token = event.data.token;
};

setInterval(() => {
  const gap = Date.now() - last;
  if (stalledSince || gap < STALL_MS || crumb.visible === false) return;
  stalledSince = last;
  send({kind: 'stall', gapMs: gap, crumb});
}, 1000);

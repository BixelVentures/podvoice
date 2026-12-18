import {QueryObserver} from '@tanstack/react-query';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createQueryClient} from '../query/client';
import {recordFault} from './faults';
import {installReadDiagnostics} from './reads';

vi.mock('./faults', () => ({recordFault: vi.fn()}));

const client = createQueryClient();
const layer = document.createElement('div');
const stops: (() => void)[] = [];
const fault = vi.mocked(recordFault);

beforeEach(() => {
  fault.mockClear();
  layer.dataset.place = 'center';
  layer.dataset.screen = 'find';
  document.body.append(layer);
  stops.push(installReadDiagnostics(client));
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  client.clear();
  layer.replaceChildren();
  layer.remove();
});

function watch(parts: unknown[], retry = 0, enabled = true) {
  const queryKey = ['ha', 'read', ...parts];
  const read = vi.fn<() => Promise<unknown>>().mockResolvedValue({ok: true});
  const observer = new QueryObserver(client, {
    queryKey, queryFn: read, retry, retryDelay: 0, enabled, initialData: {ok: true},
  });
  stops.push(observer.subscribe(() => undefined));
  return {read, refresh: () => observer.refetch(), push: (data: unknown) => client.setQueryData(queryKey, data)};
}

it('reports one terminal failure after retries, then a confirmed recovery for that exact query only', async () => {
  const search = watch(['find', 'search', 'all', 'private question'], 2);
  search.read.mockRejectedValue(new Error('private message'));
  await search.refresh();
  expect(search.read).toHaveBeenCalledTimes(3);
  expect(fault.mock.calls).toEqual([['search', 'error', expect.any(Number)]]);
  search.push({ok: true});
  await watch(['find', 'search', 'all', 'another question']).refresh();
  expect(fault).toHaveBeenCalledTimes(1);
  search.read.mockResolvedValue({ok: true});
  await search.refresh();
  await search.refresh();
  expect(fault.mock.calls).toEqual([
    ['search', 'error', expect.any(Number)], ['search', 'recovered', expect.any(Number)],
  ]);
});

it('ignores prewarm, an aborted read, unobserved reads, tasks, unknown keys and events after disposal', async () => {
  const queue = watch(['queue', 'private room', 'private song', 1]);
  queue.read.mockRejectedValue(new Error('timeout'));
  await queue.refresh();
  layer.append(Object.assign(document.createElement('div'), {id: 'queue'}));
  queue.read.mockImplementationOnce(() => new Promise(() => undefined));
  const pending = queue.refresh();
  await client.cancelQueries();
  await pending;
  await client.query({queryKey: ['ha', 'read', 'queue', 'unused'], queryFn: () => Promise.reject(new Error())})
    .catch(() => undefined);
  layer.replaceChildren();
  layer.dataset.screen = 'home';
  for (const key of [['find', 'moods'], ['find', 'picks'], ['tasks'], ['private'], ['find', 'private']]) {
    const hidden = watch(key);
    hidden.read.mockRejectedValue(new Error('timeout'));
    await hidden.refresh();
  }
  stops[0]?.();
  layer.dataset.screen = 'find';
  layer.append(Object.assign(document.createElement('div'), {id: 'queue'}));
  await queue.refresh();
  expect(fault).not.toHaveBeenCalled();
});

it.each([
  ['find', ['queue', 'private', 'private', 1], 'timeout', 'queue_read', 'timeout'],
  ['find', ['find', 'picks'], 'account_unavailable', 'picks', 'login'],
  ['find', ['shelf', 'recently_played'], 'rate_limited', 'library', 'rate_limited'],
  ['robot', ['robot-cleaning', 'private', 1], 'not_connected', 'robot', 'offline'],
  ['vehicle', ['vehicle-history', 'private', 1], 'unreadable', 'vehicle_history', 'unreadable'],
] as const)('maps a visible %s failure to a closed category', async (screen, key, reason, action, code) => {
  layer.dataset.screen = screen;
  if (key[0] === 'queue') layer.append(Object.assign(document.createElement('div'), {id: 'queue'}));
  const query = watch([...key]);
  query.read.mockRejectedValue(Object.assign(new Error('private'), {code: reason}));
  await query.refresh();
  expect(fault.mock.calls).toEqual([[action, code, expect.any(Number)]]);
});

it('recognizes failed replies, but pending weather and optimistic recipe writes cannot signal recovery', async () => {
  layer.dataset.screen = 'weather';
  const advice = watch(['weather_advice', 1]);
  advice.read.mockResolvedValueOnce({status: 'unavailable'}).mockResolvedValueOnce({status: 'pending'})
    .mockResolvedValueOnce({status: 'ready'});
  await advice.refresh();
  await advice.refresh();
  expect(fault).toHaveBeenCalledTimes(1);
  await advice.refresh();
  layer.dataset.screen = 'recipes';
  const recipes = watch(['recipes', 1]);
  recipes.read.mockResolvedValueOnce({ok: false, error: 'service_unavailable'});
  await recipes.refresh();
  recipes.push({ok: true});
  expect(fault.mock.calls.map(call => call.slice(0, 2))).toEqual([
    ['weather', 'unavailable'], ['weather', 'recovered'], ['recipes', 'unavailable'],
  ]);
});

it('counts only visible, observed answer pushes and a real correction, without retaining their text', () => {
  const answers = watch(['answers', 'private room', 1], 0, false);
  answers.push({ok: false, error: 'unreadable'});
  expect(fault).not.toHaveBeenCalled();
  layer.dataset.screen = 'answers';
  answers.push({ok: false, error: 'unreadable'});
  answers.push({ok: true, answers: ['private answer']});
  expect(fault.mock.calls.map(call => call.slice(0, 2))).toEqual([
    ['answers', 'unreadable'], ['answers', 'recovered'],
  ]);
});

it('reports the HA link only on visible transitions after grace, never for initial offline or background loss', () => {
  const link = (connected: boolean, lostAt: number | null = null) =>
    client.setQueryData(['ha', 'link'], {connected, generation: 1, lostAt});
  link(false);
  link(true);
  link(true, Date.now()); // grace is owned by the transport
  link(true);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  try {
    link(false, Date.now());
    hidden.mockReturnValue(false);
    link(true);
    expect(fault).not.toHaveBeenCalled();
    link(false, Date.now() - 3000);
    link(false, Date.now() - 3000);
    link(true);
    link(true);
    expect(fault.mock.calls.map(call => call.slice(0, 2))).toEqual([['link', 'offline'], ['link', 'recovered']]);
  } finally {
    hidden.mockRestore();
  }
});

it('distinguishes an active timer failure from the hidden photo album until Ro is visible', async () => {
  const photos = watch(['photos']);
  const timer = watch(['timers', 'private endpoint']);
  layer.dataset.screen = 'timers';
  photos.read.mockRejectedValue(new Error('timeout'));
  await photos.refresh();
  timer.push({status: {ok: false, error: 'addon_unavailable'}});
  timer.push({status: {ok: true, timers: []}});
  layer.dataset.rest = 'day';
  try {
    await photos.refresh();
    timer.push({status: {ok: false, error: 'addon_unavailable'}});
  } finally {
    delete layer.dataset.rest;
  }
  expect(fault.mock.calls.map(call => call.slice(0, 2))).toEqual([
    ['timer', 'unavailable'], ['timer', 'recovered'], ['photos', 'timeout'],
  ]);
});

it('separates status and history failures and their recoveries from vehicle actions', async () => {
  layer.dataset.screen = 'vehicle';
  const car = watch(['vehicle', 1], 0, false);
  const history = watch(['vehicle-history', 'private', 1, 5]);
  car.push({ok: false, error: 'unknown'});
  history.read.mockResolvedValueOnce({status: 'unknown'}).mockResolvedValueOnce({status: 'observed'});
  await history.refresh();
  car.push({vehicles: []});
  await history.refresh();
  expect(fault.mock.calls.map(call => call.slice(0, 2))).toEqual([
    ['vehicle_status', 'unknown'], ['vehicle_history', 'unknown'],
    ['vehicle_status', 'recovered'], ['vehicle_history', 'recovered'],
  ]);
});

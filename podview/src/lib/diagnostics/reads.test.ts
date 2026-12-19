import {InfiniteQueryObserver, QueryObserver} from '@tanstack/react-query';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {createFakeHass} from '../ha/ha-fixture';
import {callService, createHaTransport} from '../ha/transport';
import {readRecipeCatalog} from '../ha/recipes';
import {queryFailure} from './cause';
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
  const failure = ['search', 'error', expect.any(Number), undefined, {stage: 'read', cause: 'exception'}];
  expect(fault.mock.calls).toEqual([failure]);
  search.push({ok: true});
  await watch(['find', 'search', 'all', 'another question']).refresh();
  expect(fault).toHaveBeenCalledTimes(1);
  search.read.mockResolvedValue({ok: true});
  await search.refresh();
  await search.refresh();
  expect(fault.mock.calls).toEqual([
    failure, ['search', 'recovered', expect.any(Number)],
  ]);
});

it('ignores prewarm, cancelled or hidden reads, tasks and events after disposal', async () => {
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
  for (const key of [['find', 'moods'], ['find', 'picks'], ['tasks'], ['find', 'private']]) {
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
  const cause = code === 'timeout' ? 'timeout' : code === 'offline' ? 'offline' :
    code === 'unreadable' ? 'validation' : 'ha_other';
  expect(fault.mock.calls).toEqual([
    [action, code, expect.any(Number), undefined, {stage: 'read', cause}],
  ]);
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

it('separates unrecognised exceptions from failed results without query keys or response values', async () => {
  layer.dataset.screen = 'recipes';
  const query = watch(['recipes', 'private-id']);
  query.read.mockRejectedValueOnce(new TypeError('private token'))
    .mockResolvedValueOnce({ok: false, error: 'private detail'});
  await query.refresh();
  await query.refresh();
  expect(fault.mock.calls).toEqual([
    ['recipes', 'error', expect.any(Number), undefined, {stage: 'read', cause: 'type_error'}],
    ['recipes', 'error', expect.any(Number), undefined, {stage: 'read_reply', cause: 'text'}],
  ]);
});

it('keeps only the cause of an unfamiliar HA error through a query wrapper', async () => {
  layer.dataset.screen = 'radio';
  const transport = createHaTransport(client);
  const fake = createFakeHass({onChange: transport.setHass});
  transport.setHass(fake.hass);
  fake.handle('podvoice.radio_state', () =>
    Promise.reject(Object.assign(new Error('private token'), {code: 'private code'})));
  const query = watch(['radio', 'private-id']);
  query.read.mockImplementationOnce(async () => {
    const result = await callService({domain: 'podvoice', service: 'radio_state'}, transport);
    if (!result.ok) throw queryFailure(result);
    return result;
  });
  await query.refresh();
  expect(fault.mock.calls).toEqual([
    ['radio_read', 'error', expect.any(Number), undefined, {stage: 'read', cause: 'ha_other'}],
  ]);
});

it('groups future active reads without their keys and excludes hidden screens and prewarm', async () => {
  const unknown = watch(['private topic', 'private search']);
  unknown.read.mockRejectedValue(new SyntaxError('private'));
  layer.dataset.place = 'left';
  await unknown.refresh();
  layer.dataset.place = 'center';
  const inactive = watch(['private inactive'], 0, false);
  inactive.read.mockRejectedValue(new Error('private'));
  await inactive.refresh();
  await unknown.refresh();
  unknown.read.mockResolvedValueOnce({ok: true});
  await unknown.refresh();
  expect(fault.mock.calls).toEqual([
    ['read', 'error', expect.any(Number), undefined, {stage: 'read', cause: 'syntax_error'}],
    ['read', 'recovered', expect.any(Number)],
  ]);
});

it('counts collection and next-page failures in the detail, with no URI or page cursor', async () => {
  const host = Object.assign(document.createElement('div'), {id: 'find-view'});
  host.append(Object.assign(document.createElement('div'), {hidden: true}));
  layer.append(host);
  const read = vi.fn<() => Promise<unknown>>().mockRejectedValueOnce(new Error('private'))
    .mockResolvedValueOnce({items: []}).mockRejectedValueOnce(new RangeError('private'));
  const observer = new InfiniteQueryObserver(client, {
    queryKey: ['ha', 'read', 'find', 'collection', 'spotify:playlist:private'],
    queryFn: read, retry: 0, initialPageParam: 0, getNextPageParam: () => 55,
  });
  stops.push(observer.subscribe(() => undefined));
  await observer.refetch();
  await observer.refetch();
  await observer.fetchNextPage();
  expect(fault.mock.calls).toEqual([
    ['library', 'error', expect.any(Number), undefined, {stage: 'read', cause: 'exception'}],
    ['library', 'recovered', expect.any(Number)],
    ['library', 'error', expect.any(Number), undefined, {stage: 'read_page', cause: 'range_error'}],
  ]);
});

it('keeps recipe read failures distinct through the catalog cache without logging the HA message', async () => {
  layer.dataset.screen = 'home';
  const transport = createHaTransport(client);
  const query = watch(['recipes', 1]);
  query.read.mockImplementation(() => readRecipeCatalog(transport));
  await query.refresh();
  const fake = createFakeHass({onChange: transport.setHass});
  transport.setHass(fake.hass);
  for (const code of [3, 'timeout', 'not_allowed']) {
    fake.handle('podvoice.recipes_snapshot', () =>
      Promise.reject(Object.assign(new Error('private catalog'), {code})));
    await query.refresh();
  }
  fake.handle('podvoice.recipes_snapshot', () => ({response: {private: true}}));
  await query.refresh();
  fake.handle('podvoice.recipes_snapshot', () => ({response: {
    ok: false, error: 'private catalog', trace: {stage: 'read', cause: 'network'},
  }}));
  await query.refresh();
  fake.handle('podvoice.recipes_snapshot', () => ({response: {ok: true, recipes: []}}));
  await query.refresh();
  const entry = (code: string, stage: string, cause: string): unknown[] =>
    ['recipes', code, expect.any(Number), undefined, {stage, cause}];
  expect(fault.mock.calls).toEqual([
    entry('not_sent', 'read', 'offline'),
    entry('unknown', 'read', 'network'),
    entry('timeout', 'read', 'timeout'),
    entry('rejected', 'read', 'permission'),
    entry('unreadable', 'read_reply', 'validation'),
    entry('error', 'read_reply', 'text'),
    ['recipes', 'recovered', expect.any(Number)],
  ]);
  expect(fake.calls.filter(call => call.service === 'recipes_snapshot')).toHaveLength(6);
});

it.each(['home', 'find'])('records failed AI refresh on %s even with previous covers, then recovery', async screen => {
  layer.dataset.screen = screen;
  layer.innerHTML = '<button data-kind="musik"></button>';
  const picks = watch(['find', 'picks', 'today', 'private']);
  picks.read.mockResolvedValueOnce({shelves: [{title: 'private'}], picksError: 'ai_failed'});
  await picks.refresh();
  await picks.refresh();
  expect(fault.mock.calls.map(args => args.slice(0, 2))).toEqual([['picks', 'error'], ['picks', 'recovered']]);
  expect(JSON.stringify(fault.mock.calls)).not.toContain('private');
});

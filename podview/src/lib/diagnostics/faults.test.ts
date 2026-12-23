import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {Hass} from '../ha/hass';
import {installFaults, recordDeviceFault, recordFault} from './faults';

const bundle = '8fc4e44c4f47';
const callWS = vi.fn<Hass['callWS']>();
const callService = vi.fn<Hass['callService']>();
const current = () => ({callWS, callService, states: {}});
let online = true;
const source = {current, connected: () => online};
const open = (version = bundle) =>
  installFaults({win: window, source, context: () => ({screen: 'find', bundle: version})});
let sender: ReturnType<typeof open> | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  online = true;
  callWS.mockReset().mockResolvedValue({stored: true});
});

afterEach(() => {
  sender?.dispose();
  sender = undefined;
  localStorage.clear();
  vi.useRealTimers();
  expect(callService).not.toHaveBeenCalled();
});

it('counts next and previous separately and still accepts queued legacy skips', async () => {
  sender = open();
  for (const action of ['skip', 'skip_next', 'skip_previous', 'skip_private']) recordFault(action, 'unconfirmed');
  await vi.advanceTimersByTimeAsync(11_000);
  expect(callWS.mock.calls[0]?.[0]).toMatchObject({
    rows: [{action: 'skip'}, {action: 'skip_next'}, {action: 'skip_previous'}],
  });
});

it('aggregates before limiting, accepts only known fields and detaches on disposal', async () => {
  recordFault('start', 'unknown');
  sender = open();
  for (let n = 1; n <= 50; n++) recordFault('start', 'unknown', n);
  recordFault('start', 'ok', 140);
  recordFault('start', 'private-text');
  recordFault('private-text', 'error');
  recordFault('ro_close', 'slow', 232.7, 'rest');
  expect(callWS).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  const {batch, at, ...body} = callWS.mock.calls[0]?.[0] ?? {};
  expect(batch).toMatch(/^[a-f0-9]{32}$/);
  expect(at).toBeTypeOf('number');
  expect(body).toEqual({
    type: 'podvoice/panel_faults', bundle,
    rows: [
      {screen: 'find', action: 'start', code: 'unknown', count: 50, max_ms: 50},
      {screen: 'find', action: 'start', code: 'ok', count: 1, max_ms: 140},
      {screen: 'rest', action: 'ro_close', code: 'slow', count: 1, max_ms: 233},
    ],
  });
  sender.dispose();
  recordFault('start', 'error');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(0);
});

it('keeps the original time and version through sleep, disconnect and upgrade, excluding test browsers', async () => {
  online = false;
  sender = open();
  const at = Math.floor(Date.now() / 1000);
  recordFault('queue_add', 'offline');
  window.dispatchEvent(new Event('pagehide'));
  expect(localStorage.length).toBeGreaterThan(0);
  sender.dispose();
  online = true;
  localStorage.setItem('podview.test', '1');
  sender = open();
  recordFault('queue_add', 'ok');
  sender.flush();
  expect(callWS).not.toHaveBeenCalled();
  sender.dispose();
  localStorage.removeItem('podview.test');
  vi.advanceTimersByTime(60_000);
  sender = open('aabbccddeeff');
  sender.flush();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  expect(callWS.mock.calls[0]?.[0]).toMatchObject({at, bundle, rows: [{action: 'queue_add', code: 'offline'}]});
  expect(localStorage.length).toBe(0);
});

it('sends the exact same batch after a lost ACK, even after restart, without mixing in later actions', async () => {
  callWS.mockRejectedValueOnce(new Error('disconnected'));
  sender = open();
  recordFault('navigation', 'slow');
  sender.flush();
  await vi.advanceTimersByTimeAsync(5);
  const first = callWS.mock.calls[0]?.[0];
  expect(first).toBeDefined();
  recordFault('navigation', 'slow');
  sender.flush();
  expect(callWS).toHaveBeenCalledTimes(1);
  sender.dispose();
  sender = open();
  await vi.advanceTimersByTimeAsync(40_000);
  expect(callWS).toHaveBeenCalledTimes(3);
  expect(callWS.mock.calls[1]?.[0]).toEqual(first);
  expect(callWS.mock.calls[2]?.[0].batch).not.toEqual(first?.batch);
  expect(localStorage.length).toBe(0);
});

it('times out hung receipts, backs off on refusal and only removes acknowledged batches', async () => {
  callWS.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValueOnce({stored: false});
  sender = open();
  recordFault('volume', 'timeout');
  sender.flush();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(callWS).toHaveBeenCalledTimes(3);
  expect(callWS.mock.calls[0]).toEqual(callWS.mock.calls[1]);
  expect(callWS.mock.calls[1]).toEqual(callWS.mock.calls[2]);
  expect(localStorage.length).toBe(0);
});

it('discards obsolete or modified offline data, including unexpected fields', async () => {
  online = false;
  sender = open();
  recordFault('play', 'unknown');
  sender.dispose();
  const key = localStorage.key(0) ?? '';
  const raw = localStorage.getItem(key) ?? '';
  expect(raw).toContain('"play"');
  localStorage.setItem(key, raw.replace('"play"', '"play","text":"private"'));
  sender = open();
  recordFault('move', 'unknown');
  sender.dispose();
  online = true;
  sender = open();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(callWS.mock.calls)).not.toContain('private');
  sender.dispose();
  online = false;
  sender = open();
  recordFault('start', 'timeout');
  sender.dispose();
  vi.advanceTimersByTime(86_401_000);
  online = true;
  sender = open();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(0);
});

it('bounds both rows and offline storage while retaining the newest results', async () => {
  online = false;
  sender = open();
  for (let index = 0; index < 16; index++) {
    recordFault('play', 'unknown', index);
    sender.flush();
  }
  for (const action of ['start', 'move', 'skip', 'queue_add', 'play', 'volume']) {
    for (const code of ['unknown', 'timeout', 'unavailable', 'offline', 'not_sent', 'ok']) {
      recordFault(action, code);
    }
  }
  sender.flush();
  expect(localStorage.length).toBe(16);
  expect(callWS).not.toHaveBeenCalled();
  online = true;
  sender.flush();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(callWS).toHaveBeenCalledTimes(16);
  expect(callWS.mock.calls[0]?.[0]).toMatchObject({rows: [{max_ms: 2}]});
  expect(callWS.mock.calls.at(-2)?.[0].rows).toHaveLength(32);
  expect(callWS.mock.calls.at(-1)?.[0].rows).toHaveLength(4);
  expect(localStorage.length).toBe(0);
});

it('falls back to memory when local storage is unavailable', async () => {
  const storage = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw Error('private'); });
  try {
    sender = open();
    recordFault('render', 'error', Infinity, 'not-an-approved-screen');
    await vi.advanceTimersByTimeAsync(11_000);
    expect(callWS.mock.calls[0]?.[0]).toMatchObject({rows: [{screen: 'other', max_ms: 0}]});
  } finally {
    storage.mockRestore();
  }
});

it('batches iPad return counters without event details', async () => {
  sender = open();
  const actions = ['ipad_return', 'ipad_touch', 'ipad_pointer', 'ipad_click', 'ipad_host_pointer'];
  for (const action of actions) recordFault(action, 'ok');
  await vi.advanceTimersByTimeAsync(11_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  expect(callWS.mock.calls[0]?.[0].rows).toEqual(actions.map(action => ({
    screen: 'find', action, code: 'ok', count: 1, max_ms: 0,
  })));
});

it('accepts only closed vehicle diagnostics, including legacy batches', async () => {
  sender = open();
  const actions = ['vehicle', 'vehicle_status', 'vehicle_history', 'vehicle_prepare', 'vehicle_climate_on',
    'vehicle_climate_off', 'vehicle_temperature', 'vehicle_lock', 'vehicle_unlock', 'vehicle_trunk',
    'vehicle_driver_seat', 'vehicle_passenger_seat', 'vehicle_defrost_on', 'vehicle_defrost_off'];
  for (const action of actions) recordFault(action, 'unknown', 0, 'vehicle');
  recordFault('vehicle_climate_on', 'unknown_service', 0, 'vehicle');
  recordFault('vehicle_climate_on', 'unknown_low_soc', 0, 'vehicle');
  recordFault('vehicle_private', 'unknown', 0, 'vehicle');
  recordFault('vehicle_climate_on', 'unknown_private', 0, 'vehicle');
  await vi.advanceTimersByTimeAsync(11_000);
  expect(callWS.mock.calls[0]?.[0].rows).toEqual([
    ...actions.map(action => ({screen: 'vehicle', action, code: 'unknown', count: 1, max_ms: 0})),
    {screen: 'vehicle', action: 'vehicle_climate_on', code: 'unknown_service', count: 1, max_ms: 0},
    {screen: 'vehicle', action: 'vehicle_climate_on', code: 'unknown_low_soc', count: 1, max_ms: 0},
  ]);
});

it('separates structural failures, never accepting arbitrary values or additional fields', async () => {
  sender = open();
  const detail = {stage: 'read', cause: 'object'} as const;
  recordFault('recipes', 'error', 5, undefined, detail);
  recordFault('recipes', 'error', 6, undefined, detail);
  recordFault('recipes', 'error', 7, undefined, {...detail, cause: 'type_error'});
  recordFault('recipes', 'error', 8, undefined, {...detail, cause: 'private'} as unknown as typeof detail);
  const hostile = {...detail, token: 'private'};
  recordFault('recipes', 'error', 9, undefined, hostile);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(callWS.mock.calls[0]?.[0].rows).toEqual([
    {screen: 'find', action: 'recipes', code: 'error', count: 2, max_ms: 6, stage: 'read', cause: 'object'},
    {screen: 'find', action: 'recipes', code: 'error', count: 1, max_ms: 7, stage: 'read', cause: 'type_error'},
  ]);
});

it('logs only evidenced device edges, coalescing repeats without carrying device state into a new panel', async () => {
  sender = open();
  recordDeviceFault('wake_lost', false);
  recordDeviceFault('private token' as 'wake_lost');
  recordDeviceFault('wake_lost');
  for (let n = 0; n < 100; ++n) recordDeviceFault('wake_lost');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(callWS).toHaveBeenCalledTimes(1);
  expect(callWS.mock.calls[0]?.[0].rows).toEqual([
    {screen: 'find', action: 'wake_lost', code: 'unavailable', count: 1, max_ms: 0},
  ]);
  recordDeviceFault('wake_lost', false);
  recordDeviceFault('wake_lost', false);
  recordDeviceFault('volume_restore_failed');
  sender.flush();
  expect(callWS.mock.calls[1]?.[0].rows).toEqual([
    {screen: 'find', action: 'wake_lost', code: 'recovered', count: 1, max_ms: 0},
    {screen: 'find', action: 'volume_restore_failed', code: 'unconfirmed', count: 1, max_ms: 0},
  ]);
  await vi.advanceTimersByTimeAsync(0); // Let the mock server acknowledge this batch before remount.
  sender.dispose();
  sender = open();
  recordDeviceFault('volume_restore_failed');
  sender.flush();
  expect(callWS.mock.calls[2]?.[0].rows).toEqual([
    {screen: 'find', action: 'volume_restore_failed', code: 'unconfirmed', count: 1, max_ms: 0},
  ]);
});

it('separates receiving a live card from rendering it or losing it on screen', async () => {
  sender = open();
  recordFault('card_received', 'ok', 0, 'answers');
  recordFault('card_rendered', 'ok', 0, 'answers');
  recordFault('card_display', 'blocked', 0, 'answers');
  recordFault('card_revoked', 'blocked', 0, 'answers'); // Only the add-on can observe a revocation.
  await vi.advanceTimersByTimeAsync(11_000);
  expect(callWS.mock.calls[0]?.[0]).toMatchObject({
    rows: [
      {action: 'card_received', code: 'ok'},
      {action: 'card_rendered', code: 'ok'},
      {action: 'card_display', code: 'blocked'},
    ],
  });
});

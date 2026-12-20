import {act, renderHook} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {useStartDestination} from '../../panel/screens/Music';
import {useWallRoom} from '../../panel/room';
import * as faults from '../diagnostics/faults';
import {installReadDiagnostics} from '../diagnostics/reads';
import {queryClient} from '../query/client';
import {createFakeHass, FAKE_PANEL} from './ha-fixture';
import {useRoomCatalog, useSpeakerRooms, useSpeakerRoomsKnown} from './speaker-rooms';
import {chooseDestination} from './podconnect';
import {transport} from './transport';
import {installResync} from './resync';

const room = {entity_id: 'media_player.kokkenalrum', area_id: 'k', area_name: 'K'};
const missing = {ok: false, speakers: [], errors: ['podconnect_unavailable']};
const ready = {ok: true, speakers: [room], errors: []};
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function setup() {
  vi.useFakeTimers();
  const fake = createFakeHass({onChange: transport.setHass});
  useWallRoom.setState({room: {id: 'k', name: 'K'}});
  let response: unknown = missing;
  const read = vi.fn(() => ({response}));
  fake.handle('podvoice.speaker_rooms', read);
  transport.setPanel({...FAKE_PANEL, config: {...FAKE_PANEL.config, default_area: 'k'}});
  transport.setHass(fake.hass);
  transport.resync();
  const hook = renderHook(() => ({
    rows: useSpeakerRooms(), known: useSpeakerRoomsKnown(), destination: useStartDestination(),
    room: useRoomCatalog().rooms.find(row => row.id === 'k'),
  }), {wrapper: Providers});
  await advance(1);
  return {...hook, read, fake, reply: (next: unknown) => { response = next; }};
}

describe('speaker placement when the native session is missing', () => {
  afterEach(() => { chooseDestination(null); vi.useRealTimers(); });

  it.each([
    [missing, 'unavailable', 'service'],
    [{...ready, errors: ['unreadable']}, 'unreadable', 'validation'],
    [null, 'timeout', 'timeout'],
  ] as const)('reports a single classified room failure after retries for %j', async (response, code, cause) => {
    const layer = document.createElement('div');
    layer.dataset.screen = 'find';
    layer.dataset.place = 'center';
    document.body.append(layer);
    const fault = vi.spyOn(faults, 'recordFault').mockImplementation(() => undefined);
    const stop = installReadDiagnostics(queryClient);
    try {
      const {fake, reply} = await setup();
      if (response) reply(response);
      else fake.handle('podvoice.speaker_rooms', () => new Promise(() => undefined));
      await advance(70_000);
      expect(fault.mock.calls).toEqual([
        ['speaker_rooms', code, expect.any(Number), undefined, {stage: 'read', cause}],
      ]);
    } finally {
      stop();
      fault.mockRestore();
      layer.remove();
    }
  });

  it('recovers promptly, retains the last good catalogue on errors and accepts an actual removal', async () => {
    const {result, read, reply} = await setup();
    expect(result.current.known).toBe(false);
    reply(ready);
    await advance(3000);
    expect(result.current.rows).toEqual([room]);
    expect(result.current.destination).toBe(room.entity_id);
    reply(missing);
    await advance(300_000);
    expect(result.current.rows).toEqual([room]);
    expect(result.current).toMatchObject({known: false, destination: null, room: {name: 'K', players: []}});
    expect(read).toHaveBeenCalledTimes(3);
    reply({ok: true, speakers: [], errors: []});
    await advance(3000);
    expect(result.current).toMatchObject({known: true, rows: []});
    await advance(60_000);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('keeps the Mac player placed when the browser stays visible and only loses focus', async () => {
    const {result, read, reply, fake} = await setup();
    reply(ready);
    await advance(3000);
    expect(result.current.destination).toBe(room.entity_id);
    const win = new EventTarget() as Window;
    Object.assign(win, {document, parent: win, navigator: {platform: 'MacIntel', maxTouchPoints: 0}});
    const stop = installResync(transport, win, Date.now);
    try {
      // A redundant placement read must not blank the player while waiting for the new response.
      fake.handle('podvoice.speaker_rooms', () => new Promise(() => undefined));
      win.dispatchEvent(new Event('blur'));
      await advance(10_000);
      act(() => { win.dispatchEvent(new Event('focus')); });
      await advance(10);
      expect(result.current).toMatchObject({
        known: true, destination: room.entity_id, room: {players: [room.entity_id]},
      });
      expect(read).toHaveBeenCalledTimes(2);
      expect(fake.calls).toHaveLength(2);
    } finally { stop(); }
  });

  it('never routes by a previous generation while waking or after an invalid reply', async () => {
    const {result, reply, fake} = await setup();
    reply(ready);
    await advance(3000);
    expect(result.current.destination).toBe(room.entity_id);
    act(() => { chooseDestination(room.entity_id); });
    act(() => { fake.setConnected(false); });
    expect(result.current).toMatchObject({known: false, destination: null});
    reply({ok: true, speakers: [{}]});
    act(() => { fake.setConnected(true); });
    await advance(1);
    expect(result.current).toMatchObject({known: false, rows: [room], destination: null});
    reply({...ready, errors: ['unreadable']});
    await advance(3000);
    expect(result.current).toMatchObject({known: false, destination: null});
    reply(ready);
    await advance(6000);
    expect(result.current).toMatchObject({known: true, destination: room.entity_id});
    expect(fake.calls.every(call => call.service === 'speaker_rooms')).toBe(true);
  });

  it('keeps only the room on a stalled wake and ignores a late answer after recovery', async () => {
    const {result, reply, fake} = await setup();
    reply(ready);
    await advance(3000);
    let finish!: (answer: unknown) => void;
    const stalled = new Promise(resolve => { finish = resolve; });
    fake.handle('podvoice.speaker_rooms', () => stalled);
    act(() => { transport.resync(); });
    await advance(1);
    expect(result.current).toMatchObject({known: false, destination: null, room: {name: 'K', players: []}});
    fake.handle('podvoice.speaker_rooms', () => ({response: ready}));
    await advance(18_000);
    expect(result.current).toMatchObject({known: true, destination: room.entity_id});
    finish({response: {ok: true, speakers: [], errors: []}});
    await advance(1);
    expect(result.current).toMatchObject({known: true, destination: room.entity_id});
    expect(fake.calls.every(call => call.service === 'speaker_rooms')).toBe(true);
  });

  it('backs off on persistent failure and recovers without any playback command', async () => {
    const {result, read, reply, fake} = await setup();
    await advance(60_000);
    expect(read).toHaveBeenCalledTimes(4);
    expect(result.current.known).toBe(false);
    reply(ready);
    await advance(60_000);
    expect(result.current.rows).toEqual([room]);
    expect(fake.calls.every(call => call.service === 'speaker_rooms')).toBe(true);
  });
});

import {act, render} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {useRoomDark, useRoomDarkSync} from './room-dark';

const mocks = vi.hoisted(() => ({
  connected: true, lamps: ['off', 'off'] as string[], restored: false,
  rooms: [{id: 'kitchen', name: 'Køkken', lights: ['light.a', 'light.b'], players: []},
    {id: 'other', name: 'Stue', lights: ['light.c'], players: []}],
}));
vi.mock('./room', () => {
  const state = {room: {id: 'kitchen', name: 'Køkken'}};
  return {useRoom: () => ({room: mocks.rooms[1], rooms: mocks.rooms}),
    useWallRoom: (read: (value: typeof state) => unknown) => read(state)};
});
vi.mock('../lib/ha/transport', async original => ({...await original(),
  useLink: () => ({connected: mocks.connected}),
  useEntities: (ids: string[]) => ids.map((id, index) => ({entity_id: id, state: mocks.lamps[index],
    attributes: mocks.restored ? {restored: true} : {}, last_changed: '', last_updated: ''}))}));

function Sync() {
  useRoomDarkSync();
  return null;
}
const dark = () => {
  const view = render(<Sync />);
  const answer = useRoomDark.getState().dark;
  act(() => { view.unmount(); });
  return answer;
};
afterEach(() => { Object.assign(mocks, {connected: true, lamps: ['off', 'off'], restored: false}); });

it('is dark only when Home Assistant knows that every lamp in the wall\'s own room is off', () => {
  expect(dark()).toBe(true);
  mocks.lamps = ['off', 'on'];
  expect(dark()).toBe(false);
  mocks.lamps = ['unavailable', 'unavailable'];
  expect(dark()).toBe(false);
  Object.assign(mocks, {lamps: ['off', 'off'], restored: true});
  expect(dark()).toBe(false);
  Object.assign(mocks, {restored: false, connected: false});
  expect(dark()).toBe(false);
  // The panel closed: nothing is claimed.
  expect(useRoomDark.getState().dark).toBe(false);
});

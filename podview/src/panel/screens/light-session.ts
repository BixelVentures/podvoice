// The home's light rooms as Hjem's widget and Lys read them, and the page's memory of the chosen room and »Sluk alt«.
// The screen itself (Lights.tsx) is not part of the page's start (panel/screen-chunks.ts).
import {create, useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import {lightRooms, roomEntities, roomLights} from '../../lib/ha/light-rooms';
import type {RoomLights} from '../../lib/ha/light-rooms';
import {useEntities, useLink} from '../../lib/ha/transport';
import {useLinkState} from '../link';
import {useRoom} from '../room';

interface Snapshot {
  entityId: string;
  level: number | null;
}

// The page's own memory for this session: the chosen room, what »Sluk alt« turned off, and the last press of that key.
// `off`: the home was seen all off since, so what is lit now was lit by someone and the memory is no longer wanted.
// The lamp fold has none: it is closed whenever Lys opens or another room is chosen (owner decision, 27 Nov).
interface LightSession {
  selected: string | null;
  restore: Snapshot[] | null;
  at: number;
  off: boolean;
  pressed: {back: boolean; at: number} | null;
}
export const useLightSession = create<LightSession>(() => ({selected: null, restore: null, at: 0, off: false,
  pressed: null}));

/** Every room with lights, as the page and Hjem's widget read them (this screen's room first). Hjem asks for the
 * summary (`detail` false): power and levels, without the colour modes only the page's controls need. */
export function useLightRooms(detail = true): {models: RoomLights[]; own: RoomLights | null; stale: boolean;
  fresh: string | null} {
  const {room, rooms} = useRoom();
  const list = lightRooms(rooms, room?.id ?? null);
  const ids = list.flatMap(roomEntities);
  const states = useEntities(ids);
  const {wishes, outcomes} = useStore(commands.store);
  const {connected} = useLink();
  const {fresh} = useLinkState();
  const known = new Map(ids.map((id, index) => [id, states[index] ?? null]));
  const read = (id: string) => known.get(id) ?? null;
  const stale = !connected;
  const models = list.map(item => roomLights(item, read, key => wishes[key], {own: item.id === room?.id, detail,
    outcome: key => outcomes[key]}));
  return {models, own: models.find(model => model.own) ?? null, stale, fresh};
}

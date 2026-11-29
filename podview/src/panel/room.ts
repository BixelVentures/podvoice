// The room the page shows: a room chip tapped this session, else the area in the panel's URL (/podview/<area_id>),
// else the integration's default area (PodVoice → Konfigurer → PodView-vægskærm → Standardrum), else the
// household's main room (mainRoom). An id HA does not know (yet) falls through to the next one.
// Rooms are HA areas, with each PodConnect speaker in the room PodConnect's own room rules give it
// (lib/ha/speaker-rooms.ts). Until PodConnect has answered (right after an HA restart) the rooms lack their
// speakers, so the main room is not decided then: the wall shows the room it last showed (kept in its browser),
// never another one (Green, 29 Nov: »Stue« for seconds, with six lamps and no placed speaker, before Køkkenalrum).
import {useEffect} from 'react';
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';
import type {Room} from '../lib/ha/catalog';
import {useRoomCatalog, useSpeakerRoomsKnown} from '../lib/ha/speaker-rooms';
import {usePanelConfig} from '../lib/ha/transport';
import {useNav} from './nav';

const collator = new Intl.Collator('da-DK');

// Without a setting: the room the wall can do the most in. A room with both a speaker and lights first (PodView is
// the room's music and its lights), then the one with the most of them, then by name. Only HA's own data counts: a
// bedroom with one speaker never wins over the room with the household's speaker and lamps because it sorts first.
export function mainRoom(rooms: readonly Room[]): Room | null {
  const both = (room: Room) => Number(room.players.length > 0 && room.lights.length > 0);
  const size = (room: Room) => room.players.length + room.lights.length;
  return (
    [...rooms].sort((a, b) => both(b) - both(a) || size(b) - size(a) || collator.compare(a.name, b.name))[0] ??
    null
  );
}

export function pickRoom(rooms: Room[], ...wishes: unknown[]): Room | null {
  for (const wish of wishes) {
    const room = typeof wish === 'string' ? rooms.find(item => item.id === wish) : undefined;
    if (room) return room;
  }
  return mainRoom(rooms);
}

/** The wall's own room as it last resolved it with PodConnect's rooms known (not a chip tapped this session). */
export interface WallRoom {
  id: string;
  name: string;
}

const storage = createJSONStorage(() => {
  try {
    return window.localStorage;
  } catch {
    return undefined as unknown as Storage;
  }
});

export const useWallRoom = create<{room: WallRoom | null}>()(
  persist(() => ({room: null as WallRoom | null}), {name: 'podview.wall-room.v1', storage}),
);

/** `known`: PodConnect's speaker rooms have answered. Before that a wish (or the wall's last room) that HA's areas
 *  have wins, else the wall's last room as it was (its lamps and speaker arrive with the catalog), else none. */
export function resolveRoom(rooms: Room[], known: boolean, wall: WallRoom | null, ...wishes: unknown[]): Room | null {
  if (known) return pickRoom(rooms, ...wishes);
  for (const wish of [...wishes, wall?.id]) {
    const room = typeof wish === 'string' ? rooms.find(item => item.id === wish) : undefined;
    if (room) return room;
  }
  return wall ? {id: wall.id, name: wall.name, lights: [], players: []} : null;
}

export function useRoom(): {room: Room | null; rooms: Room[]} {
  const {rooms} = useRoomCatalog();
  const known = useSpeakerRoomsKnown();
  const wall = useWallRoom(state => state.room);
  const chosen = useNav(state => state.room);
  const fromUrl = useNav(state => state.routeRoom);
  const fallback = usePanelConfig()?.default_area;
  // The wall's own room (URL, default area or main room) once it is decided, kept for the next start.
  const own = known ? pickRoom(rooms, fromUrl, fallback) : null;
  const ownId = own?.id ?? null;
  const ownName = own?.name ?? null;
  useEffect(() => {
    if (ownId && ownName && (ownId !== wall?.id || ownName !== wall.name))
      useWallRoom.setState({room: {id: ownId, name: ownName}});
  }, [ownId, ownName, wall]);
  return {room: resolveRoom(rooms, known, wall, chosen, fromUrl, fallback), rooms};
}

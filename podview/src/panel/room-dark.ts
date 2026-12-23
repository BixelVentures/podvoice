// Whether the wall's own room is dark: Home Assistant knows its lamps and none of them is lit. At night the iPad's light
// on Hjem follows this and not the clock (owner, 23 Dec 2026): lit lamps mean someone is up. A lamp Home Assistant does
// not know, or a lost link, is not dark: then the iPad's light is left alone.
import {useEffect} from 'react';
import {useStore} from 'zustand';
import {create} from 'zustand';
import {commands} from '../lib/ha/commands';
import {roomLights} from '../lib/ha/light-rooms';
import {useEntities, useLink} from '../lib/ha/transport';
import {useRoom, useWallRoom} from './room';

export const useRoomDark = create<{dark: boolean}>(() => ({dark: false}));

const NONE: string[] = [];

/** Keeps `useRoomDark` true to the room, for as long as the panel is mounted. */
export function useRoomDarkSync() {
  const {room, rooms} = useRoom();
  const wall = useWallRoom(state => state.room?.id);
  const own = rooms.find(item => item.id === wall) ?? room;
  const ids = own?.lights ?? NONE;
  const states = useEntities(ids);
  const {connected} = useLink();
  const wishes = useStore(commands.store, store => store.wishes);
  const model = own && roomLights({...own, scenes: [], selects: []}, id => states[ids.indexOf(id)] ?? null,
    key => wishes[key], {detail: false});
  const dark = connected && !!model?.resolved && model.state === 'slukket';
  useEffect(() => {
    useRoomDark.setState({dark});
    return () => { useRoomDark.setState({dark: false}); };
  }, [dark]);
}

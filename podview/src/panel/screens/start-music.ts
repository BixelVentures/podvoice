// One tap on something to hear, wherever it stands (Hjem's shortcuts, Find musik): the same start, and the same page
// for what can be opened. Apart from Find musik's screen, whose code loads only when it opens.
import {useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import type {FindItem} from '../../lib/ha/find-music';
import {startItemOf, useFindChoices} from '../../lib/ha/find-music';
import {START_KEY, startMusic} from '../../lib/ha/podconnect';
import {useNav} from '../nav';

const startingUri = (): string | null => {
  const start = commands.store.getState().wishes[START_KEY];
  return start?.phase === 'sending' || start?.phase === 'awaiting' ? (start.value as string) : null;
};

/** The item whose start is on its way, or null. */
export function useStarting(): string | null {
  return useStore(commands.store, startingUri);
}

/** One tap, one start; a newer tap on something else replaces it (last tap wins). A song chosen in a playlist or an
 *  album (`list`) goes on through it. */
export const startItem = (destination: string | null, item: FindItem, source: string, list?: string) => {
  startMusic(destination, {...startItemOf(item), ...(list ? {list} : {})}, source);
};

/** Opens a playlist's or an album's page in Find musik. */
export const openMix = (item: FindItem) => {
  useNav.getState().openFind({kind: 'mix', title: item.name, item});
};

/** Opens Find musik's search with this text already searched for. */
export const openSearch = (query: string) => {
  useFindChoices.getState().submit(query);
  useNav.getState().openFind({kind: 'search', title: 'Søg'});
};

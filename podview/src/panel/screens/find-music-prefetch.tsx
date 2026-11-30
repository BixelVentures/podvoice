// Find musik's reads kept warm from the page's start (the shell's staggered warm-up, panel/prefetch.tsx): the same
// queries with the same keys and options as Find musik, one read per step, so Find musik's first frame has its
// shelves, never an empty busy one. Nothing more is read than Find musik reads when it opens: each read once now, then
// only when Find musik opens on an answer older than its staleTime (and the theme of the time of day once per
// session), never by itself; the integration caches them too (Spotify's shared quota). The shell starts the steps
// once HA and the room catalogue are there, so the AI picks are read with the weather they are read with on the page.
// This module is apart from Find musik's screen, so the screen's code loads only when it opens.
import {
  DAY_PART_THEME, dayPartOf, SHELVES, useLibraryShelf, useMoods, usePicks, usePlaylists, useRecentContexts, useTheme,
} from '../../lib/ha/find-music';
import {EMPTY_CATALOG} from '../../lib/ha/catalog';
import {useNow} from '../../lib/hooks/clock';
import {useCatalog, useLink} from '../../lib/ha/transport';

// HA is linked and the room catalogue is there (a read while the link is down waits for it).
function useReady() {
  const {connected} = useLink();
  const catalog = useCatalog();
  return connected && catalog !== EMPTY_CATALOG;
}

function usePicksRead() {
  const catalog = useCatalog();
  return usePicks(useReady(), catalog.weather[0] ?? null);
}

function Picks() {
  usePicksRead();
  return null;
}

function Moods() {
  useMoods(useReady());
  return null;
}

function TopTracks() {
  useLibraryShelf(SHELVES[0], useReady());
  return null;
}

function RecentlyPlayed() {
  useLibraryShelf(SHELVES[1], useReady());
  return null;
}

function RecentContexts() {
  useRecentContexts(useReady());
  return null;
}

function Playlists() {
  usePlaylists(useReady());
  return null;
}

// The time of day's own shelf stands where AI-valgt has nothing (FindMusicScreen's noAi): read its theme then. Picks
// and moods are read already (the steps before; their staleTime keeps them from being read again here).
function DayPartTheme() {
  const picks = usePicksRead();
  const ready = useReady();
  const moods = useMoods(ready);
  const part = dayPartOf(useNow());
  const noAi = !picks.isPending && !picks.data?.shelves.length;
  const stemning = moods.data?.find(group => group.id === 'mood')?.themes.length ?? 0;
  useTheme(ready && noAi && stemning ? DAY_PART_THEME[part] : null);
  return null;
}

export const FIND_MUSIC_PREFETCH = [
  Picks, Moods, RecentlyPlayed, TopTracks, RecentContexts, Playlists, DayPartTheme,
] as const;

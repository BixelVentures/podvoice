// Find musik's reads kept warm from the page's start (the shell's staggered warm-up, panel/prefetch.tsx): the same
// queries with the same keys and options as Find musik, one read per step, so Find musik's first frame has its
// shelves, never an empty busy one. Nothing more is read than Find musik reads when it opens: each read once now, then
// only when Find musik opens on an answer older than its staleTime (and the default themes once per
// session), never by itself; the integration caches them too (Spotify's shared quota). The shell starts the steps
// once HA and the room catalogue are there. The AI picks are never read here: the visible music widget, idle player
// and Find musik share their own cached read.
// This module is apart from Find musik's screen, so the screen's code loads only when it opens.
import {
  dayPartOf, orderByDayPart, SHELVES, useLibraryShelf, useMoods, usePlaylists, useRecentContexts, useTheme,
  useTopArtists,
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

// »Mest spillet« fills its six with the short-term top artists.
function TopArtists() {
  useTopArtists(useReady());
  return null;
}

// Also fills Hjem's music widget. Give this read an early slot in the same staggered budget.
export function PlaylistsPrefetch() {
  usePlaylists(useReady());
  return null;
}

// The time of day's own shelf stands until AI-valgt comes and wherever it does not (FindMusicScreen's noAi): read its
// theme. Moods are read already (the step before; their staleTime keeps them from being read again here).
function DayPartTheme() {
  const ready = useReady();
  const moods = useMoods(ready);
  const part = dayPartOf(useNow());
  const themes = moods.data?.find(group => group.id === 'mood')?.themes ?? [];
  const first = orderByDayPart(themes, part)[0];
  useTheme(ready && first ? first.id : null);
  return null;
}

// The second row has its own default. Warm only its first available theme in a separate idle slot.
function FeelingTheme() {
  const ready = useReady();
  const moods = useMoods(ready);
  const first = moods.data?.find(group => group.id === 'feeling')?.themes[0];
  useTheme(ready && first ? first.id : null);
  return null;
}

export const FIND_MUSIC_PREFETCH = [
  Moods, RecentlyPlayed, TopTracks, RecentContexts, TopArtists, DayPartTheme, FeelingTheme,
] as const;

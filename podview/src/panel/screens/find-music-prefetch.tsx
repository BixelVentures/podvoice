// Find musik's reads kept warm from the page's start (the shell's staggered warm-up, panel/prefetch.tsx): the same
// queries with the same keys and options as Find musik, one read per step, so Find musik's first frame has its
// shelves, never an empty busy one. Nothing more is read than Find musik reads when it opens: each read once now, then
// only when Find musik opens on an answer older than its staleTime (and the default theme once per
// session), never by itself; the integration caches them too (Spotify's shared quota). The shell starts the steps
// once HA and the room catalogue are there. The AI picks are never read here: the visible music widget, idle player
// and Find musik share their own cached read. Once another account has been chosen nothing is read ahead: only the
// lists somebody sees, so a change never uses up what PodConnect may ask Spotify for.
// This module is apart from Find musik's screen, so the screen's code loads only when it opens.
import {useState} from 'react';
import {
  dayPartOf, orderByDayPart, SHELVES, useLibraryShelf, useMoods, usePlaylists, useRecentContexts, useTheme,
  useTopArtists,
} from '../../lib/ha/find-music';
import {useProfileAccount} from '../../lib/ha/profile';
import {EMPTY_CATALOG} from '../../lib/ha/catalog';
import {useNow} from '../../lib/hooks/clock';
import {useCatalog, useLink} from '../../lib/ha/transport';

// HA is linked and the room catalogue is there (a read while the link is down waits for it).
function useReady() {
  const {connected} = useLink();
  const catalog = useCatalog();
  const linked = connected && catalog !== EMPTY_CATALOG;
  const account = useProfileAccount();
  // Whose lists were kept warm from the start; false: the account has changed since.
  const [warm, setWarm] = useState<string | false | null>(null);
  if (linked && warm === null) setWarm(account);
  else if (typeof warm === 'string' && warm !== account) setWarm(false);
  return linked && warm === account;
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

// Also Hjem's shortcuts without AI: what was heard last, then the playlists. Both reads have the first slots.
export function RecentContextsPrefetch() {
  useRecentContexts(useReady());
  return null;
}

// »Jeres musik«: the short-term top artists.
function TopArtists() {
  useTopArtists(useReady());
  return null;
}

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

export const FIND_MUSIC_PREFETCH = [
  Moods, RecentlyPlayed, TopTracks, TopArtists, DayPartTheme,
] as const;

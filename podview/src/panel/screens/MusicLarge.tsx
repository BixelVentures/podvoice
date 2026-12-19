import {EMPTY_CATALOG} from '../../lib/ha/catalog';
import {
  dayPartOf, dayPartTitle, useFindWaiting, usePicks, usePlaylists, useRecentContexts,
} from '../../lib/ha/find-music';
import {useCatalog, useLink} from '../../lib/ha/transport';
import {useDocumentVisible, useNow, useRefreshAt} from '../../lib/hooks/clock';
import {useShown} from '../../lib/motion/shown';
import {Widget} from '../../ui';
import {currentScreen, useNav} from '../nav';

export function MusicLarge() {
  // Hjem stays mounted under other screens and Ro. Only the visible wall may request Find musik's current picks.
  const home = useNav(state => currentScreen(state) === 'home');
  const shown = useShown();
  const visible = useDocumentVisible();
  const {connected, lostAt} = useLink();
  const catalog = useCatalog();
  const ready = home && shown && visible && connected && lostAt === null && catalog !== EMPTY_CATALOG;
  const now = useNow();
  useRefreshAt(ready ? Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000 : null);
  const part = dayPartOf(now);
  const picks = usePicks(ready, catalog.weather[0] ?? null, part);
  const moment = picks.data?.shelves.find(shelf => shelf.id === 'ai_moment')?.items;

  // The existing staggered warm-up owns both fallback reads. Never issue a second library request from the tile.
  const library = usePlaylists(false);
  const playlists = library.data?.items;
  const recent = useRecentContexts(false).data?.items;
  const waiting = useFindWaiting(state => state.reads);
  const push = useNav(state => state.push);
  const own = !!playlists?.length;
  // A cold read is not an empty library. Never paint recent covers just to replace them a moment later.
  // After a failed read, keep the fallback visible during a reconnect, even when the query is pending again.
  const fallback = own ? playlists : library.isFetched ? recent : undefined;
  const items = moment ?? fallback;
  const hasItems = !!items?.length;
  const stale = moment ? picks.data?.stale : waiting[own ? 'playlists' : 'recent'];
  const context = moment ? dayPartTitle(now, part) : own ? 'Fra jeres bibliotek' : 'Senest spillet';
  return (
    <Widget id="home-music" kind="musik" size="L"
      state={moment ? 'forslag' : own ? 'playlister' : hasItems ? 'seneste' : 'soeg'}
      prim={moment ? 'Forslag' : own ? 'Playlister' : hasItems ? 'Hør igen' : 'Find musik'}
      ctx={hasItems ? (stale ? 'Sidst hentet' : context) : 'Søg efter sange og kunstnere'}
      musicRows={items?.slice(0, 3) ?? []} opens="find" description="Åbn Find musik"
      onPress={() => { push('find'); }} />
  );
}

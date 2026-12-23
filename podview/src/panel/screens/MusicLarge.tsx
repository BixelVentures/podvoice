import {EMPTY_CATALOG} from '../../lib/ha/catalog';
import {
  dayPartOf, dayPartTitle, homeShortcuts, usePicks, usePlaylists, useRecentContexts, useWaitingReads,
} from '../../lib/ha/find-music';
import {genitive} from '../../lib/ha/outcome';
import {useStartProfile} from '../../lib/ha/profile';
import {useCatalog, useLink} from '../../lib/ha/transport';
import {useDocumentVisible, useNow, useRefreshAt} from '../../lib/hooks/clock';
import {useShown} from '../../lib/motion/shown';
import {Widget} from '../../ui';
import {currentScreen, useNav} from '../nav';
import {useStartDestination} from './Music';
import {openMix, startItem, useStarting} from './start-music';

const TEXT = {
  forslag: {prim: 'Forslag', ctx: ''},
  seneste: {prim: 'Hør igen', ctx: 'Senest spillet'},
  playlister: {prim: 'Playlister', ctx: 'Fra jeres bibliotek'},
  soeg: {prim: 'Find musik', ctx: 'Søg efter sange og kunstnere'},
} as const;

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
  const history = useRecentContexts(false);
  const own = library.data?.items ?? [];
  const recent = history.data?.items ?? [];
  const waiting = useWaitingReads();
  const push = useNav(state => state.push);
  const destination = useStartDestination();
  const starting = useStarting();
  // A cold read is not an empty library. Never paint playlists just to replace them with what was heard a moment later.
  // After a failed read, keep the fallback visible during a reconnect, even when the query is pending again.
  const heard = history.isFetched ? homeShortcuts(undefined, recent, []) : [];
  const settled = heard.length === 3 || (history.isFetched && library.isFetched);
  const items = moment?.length ? homeShortcuts(moment, recent, own) : settled ? homeShortcuts(undefined, recent, own)
    : [];
  const state = !items.length ? 'soeg' : moment?.length ? 'forslag' : heard.length ? 'seneste' : 'playlister';
  const stale = moment?.length ? picks.data?.stale : waiting(heard.length ? 'recent' : 'playlists');
  const borrowed = useStartProfile();
  // A borrowed profile's lists are that person's, never »jeres«.
  const whose = borrowed ? `Fra ${genitive(borrowed.name)} bibliotek` : null;
  const ctx = state === 'forslag' ? dayPartTitle(now, part)
    : state === 'seneste' && heard.length < items.length ? whose ?? 'Fra jeres musik'
      : state === 'playlister' && whose ? whose : TEXT[state].ctx;
  return (
    <Widget id="home-music" kind="musik" size="L" state={state} prim={TEXT[state].prim}
      ctx={items.length && stale ? 'Sidst hentet' : ctx} opens="find" description="Åbn Find musik"
      onPress={() => { push('find'); }}
      musicRows={items.map(item => ({
        uri: item.uri, name: item.name, artwork: item.artwork, busy: starting === item.uri, disabled: !destination,
        onOpen: () => {
          push('find');
          openMix(item);
        },
        onPlay: () => { startItem(destination, item, 'home'); },
      }))} />
  );
}

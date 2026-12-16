import {useFindWaiting, usePlaylists, useRecentContexts} from '../../lib/ha/find-music';
import {Widget} from '../../ui';
import {useNav} from '../nav';

// Observe only. Find musik's existing staggered warm-up owns both reads, including the Spotify quota.
export function MusicLarge() {
  const playlists = usePlaylists(false).data?.items;
  const recent = useRecentContexts(false).data?.items;
  const waiting = useFindWaiting(state => state.reads);
  const push = useNav(state => state.push);
  const own = !!playlists?.length;
  const items = own ? playlists : recent;
  const hasItems = !!items?.length;
  const stale = waiting[own ? 'playlists' : 'recent'];
  const context = own ? 'Fra jeres bibliotek' : 'Senest spillet';
  return (
    <Widget id="home-music" kind="musik" size="L" state={own ? 'playlister' : hasItems ? 'seneste' : 'soeg'}
      prim={own ? 'Playlister' : hasItems ? 'Hør igen' : 'Find musik'}
      ctx={hasItems ? (stale ? 'Sidst hentet' : context) : 'Søg efter sange og kunstnere'}
      musicRows={items?.slice(0, 3) ?? []} opens="find" description="Åbn Find musik"
      onPress={() => { push('find'); }} />
  );
}

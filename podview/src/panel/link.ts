// What the link to Home Assistant is, in the words the wall says (#8): live; »Forbinder til Home Assistant …« while HA's
// frontend reconnects by itself (the first 30 s of a drop, or of a page that has not connected yet); »Ingen
// forbindelse til Home Assistant« when it has not come back by then, or the iPad itself has no network. A drop shorter
// than the transport's grace (LINK_GRACE, 2 s) never gets here. `fresh` is K-Fresh's »Opdateret hh.mm« for what the
// screen still shows: true until the link dropped, and only said once that is over 30 minutes ago.
import {useEffect, useState, useSyncExternalStore} from 'react';
import {OFFLINE_TEXT} from '../lib/ha/outcome';
import {useLink} from '../lib/ha/transport';
import {freshText} from '../ui';

export const CONNECTING_TEXT = 'Forbinder til Home Assistant …';
export const LOST_TEXT = OFFLINE_TEXT;
// How long a drop is »Forbinder …« before it is said to be gone.
export const LOST_AFTER_MS = 30_000;
// How often the words and the age are looked at again while there is no link.
const TICK_MS = 15_000;

const PAGE_START = Date.now();

function subscribeOnline(listener: () => void) {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}
const onlineNow = () => typeof navigator === 'undefined' || navigator.onLine;

export type LinkState = 'live' | 'connecting' | 'lost';

export function useLinkState(): {state: LinkState; text: string; fresh: string | null} {
  const {connected, lostAt} = useLink();
  const online = useSyncExternalStore(subscribeOnline, onlineNow, () => true);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (connected) return;
    const handle = window.setInterval(() => {
      setNow(Date.now());
    }, TICK_MS);
    return () => {
      window.clearInterval(handle);
    };
  }, [connected]);
  if (connected) return {state: 'live', text: '', fresh: null};
  const lost = !online || now - (lostAt ?? PAGE_START) >= LOST_AFTER_MS;
  return {
    state: lost ? 'lost' : 'connecting',
    text: lost ? LOST_TEXT : CONNECTING_TEXT,
    fresh: lostAt === null ? null : freshText(lostAt, now),
  };
}

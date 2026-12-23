// The read of a room's queue. Hjem keeps it warm, so it is apart from the queue's own screen, whose code (and its
// menu's) loads with Find musik.
import {accountOf, isActive, queueMark, sourceOf, trackKey, useQueue} from '../../lib/ha/podconnect';
import {useEntity, useLink} from '../../lib/ha/transport';

// The queue of what a room plays, while it can be read: something plays or pauses there, it is not radio and not
// another Spotify login. A new track, a changed queue or a resync is a new read (the query key carries them); `follow`
// while Find musik shows it (read on opening and once a minute).
export function useQueueRead(entityId: string | null, follow = false) {
  const entity = useEntity(entityId);
  const {generation} = useLink();
  const readable = isActive(entity) && sourceOf(entity) !== 'radio' && accountOf(entity) !== 'other';
  return {entity, readable, ...useQueue(entityId, trackKey(entity), generation, readable, follow, queueMark(entity))};
}

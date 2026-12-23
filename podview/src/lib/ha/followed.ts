// Somebody took the music along: it played in this room on their Spotify, and now it plays on their own device. The
// room is quiet, and PodConnect offers (podconnect_followed, on that room's player) to go on with the same music here,
// on the household's own profile. PodConnect alone decides when that is true; without the attribute (nobody left with
// the music, or an older PodConnect) nothing of this exists. Nothing starts by itself, and theirs plays on untouched.
import {useEffect, useState} from 'react';
import {z} from 'zod';
import {useDocumentVisible} from '../hooks/clock';
import {useShown} from '../motion/shown';
import {itemSchema} from './find-music';
import type {HassEntityState} from './hass';

const schema = z.object({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  /** The profile's own name. */
  name: z.string().trim().min(1).max(256),
  uri: z.string().regex(/^spotify:track:[A-Za-z0-9]{22}$/),
  title: z.string().trim().min(1).max(256),
  artists: z.array(z.string().max(256)).max(20),
  artwork_url: itemSchema.shape.artwork.catch(null),
  duration_ms: z.number().int().positive(),
  // Where they were in the song, and when: the song has gone on since.
  position_ms: z.number().int().nonnegative(),
  position_at: z.iso.datetime({offset: true}),
}).refine(offer => offer.position_ms < offer.duration_ms);
export type FollowedMusic = z.infer<typeof schema>;

/** The offer in this room, while nothing is in it. */
export function followedMusic(entity: HassEntityState | null): FollowedMusic | null {
  const a = entity?.attributes;
  if (entity?.state !== 'idle' || !a || a.podconnect_source || a.media_title) return null;
  return schema.safeParse(a.podconnect_followed).data ?? null;
}

const positionOf = (offer: FollowedMusic, now: number) =>
  Math.min(offer.duration_ms, offer.position_ms + Math.max(0, now - Date.parse(offer.position_at)));

/** The offer and where they are in the song (seconds), counting while it is seen. */
export function useFollowedMusic(entity: HassEntityState | null): {offer: FollowedMusic; seconds: number} | null {
  const offer = followedMusic(entity);
  const seen = useShown();
  const visible = useDocumentVisible();
  const [now, setNow] = useState(() => Date.now());
  const position = offer ? positionOf(offer, now) : null;
  const counting = seen && visible && !!offer && position !== null && position < offer.duration_ms;
  useEffect(() => {
    if (!counting) return;
    // Just after the shown second changes.
    const handle = setTimeout(() => { setNow(Date.now()); }, 1008 - position % 1000);
    return () => { clearTimeout(handle); };
  }, [counting, position]);
  return offer && position !== null ? {offer, seconds: position / 1000} : null;
}

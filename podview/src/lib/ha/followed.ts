// Somebody left with the music: it played in this room on their Spotify, and now they play on their own device. The
// room is quiet, and PodConnect holds the song as it was left here (podconnect_followed, on that room's player), ready to
// go on on the household's own profile. It is never what they hear now. PodConnect alone decides when it is true;
// without the attribute (nobody left with the music, or an older PodConnect) nothing of this exists. Nothing starts by
// itself, and theirs plays on untouched.
import {z} from 'zod';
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
  // Where the song was left. It is on hold: the time stands still.
  position_ms: z.number().int().nonnegative(),
}).refine(offer => offer.position_ms < offer.duration_ms);
export type FollowedMusic = z.infer<typeof schema>;

/** The offer in this room, while nothing is in it. */
export function followedMusic(entity: HassEntityState | null): FollowedMusic | null {
  const a = entity?.attributes;
  if (entity?.state !== 'idle' || !a || a.podconnect_source || a.media_title) return null;
  return schema.safeParse(a.podconnect_followed).data ?? null;
}

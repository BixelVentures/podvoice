// Which room each PodConnect speaker is in. PodConnect Control owns that (its room rules, the same source voice and
// the old PodView use), read through the PodVoice integration's podvoice.speaker_rooms. HA's areas are only the
// fallback for a speaker PodConnect places nowhere, so a room is never configured twice. The read is not pushed: it
// is made on open, after a resync and every five minutes; until it answers, the HA areas show.
import {queryFailure} from '../diagnostics/cause';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import {keep, useKept} from '../query/kept';
import type {Catalog, Room} from './catalog';
import {haKeys, serviceResponse, useCatalog, useLink} from './transport';

export const speakerRoomsSchema = z.looseObject({
  ok: z.boolean(),
  errors: z.array(z.string()).optional(),
  speakers: z
    .array(
      z.object({
        entity_id: z.string().regex(/^media_player\.[a-z0-9_]+$/),
        area_id: z.string().min(1).max(128),
        area_name: z.string().min(1).max(120),
      }),
    )
    .max(64),
});
export type SpeakerRooms = z.infer<typeof speakerRoomsSchema>['speakers'];

const collator = new Intl.Collator('da-DK');

// The catalog with PodConnect's rooms applied: a speaker PodConnect places moves to that room (created from
// PodConnect's area name when HA's catalog has no lights or players there); every other speaker keeps its HA area.
export function placeSpeakers(catalog: Catalog, placed: SpeakerRooms): Catalog {
  if (!placed.length) return catalog;
  const target = new Map(placed.map(row => [row.entity_id, row]));
  const rooms = new Map<string, Room>(
    catalog.rooms.map(room => [room.id, {...room, players: room.players.filter(id => !target.has(id))}]),
  );
  for (const row of placed) {
    let room = rooms.get(row.area_id);
    if (!room) {
      room = {id: row.area_id, name: row.area_name, lights: [], players: []};
      rooms.set(row.area_id, room);
    }
    if (!room.players.includes(row.entity_id)) room.players = [...room.players, row.entity_id];
  }
  return {
    ...catalog,
    rooms: [...rooms.values()]
      .filter(room => room.lights.length || room.players.length)
      .sort((a, b) => collator.compare(a.name, b.name)),
    unplaced: {...catalog.unplaced, players: catalog.unplaced.players.filter(id => !target.has(id))},
  };
}

export const speakerRoomsKey = (generation: number) => [...haKeys.read, 'speaker-rooms', generation] as const;

// When PodConnect is starting or lacks a native session, keep the last good placement and retry the read after
// 3, 6 and 12 seconds. Back off between bursts: the same catalogue also reads Spotify's devices.
export const SPEAKER_ROOMS_RETRY_MS = 3000;

const REFRESH_MS = 5 * 60_000;
// The bridge gives PodConnect 10 s per account. A silent webview socket may never settle at all.
const READ_TIMEOUT_MS = 15_000;
async function readSpeakerRooms() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      serviceResponse(
        {domain: 'podvoice', service: 'speaker_rooms', data: {}, returnResponse: true}, speakerRoomsSchema,
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new Error('timeout')); }, READ_TIMEOUT_MS);
      }),
    ]);
    if (!result.ok) throw queryFailure(result);
    if (!result.value.ok || result.value.errors?.length) {
      const reason = result.value.errors?.includes('unreadable') ? 'unreadable' : 'podconnect_unavailable';
      throw queryFailure({outcome: 'unknown', reason});
    }
    return result.value.speakers;
  } finally {
    clearTimeout(timer);
  }
}

const KEPT = 'speaker-rooms';
interface Kept {
  generation: number;
  placed: SpeakerRooms;
}

function useSpeakerRoomsRead() {
  const {connected, generation} = useLink();
  const client = useQueryClient();
  const last = useKept(KEPT) as Kept | undefined;
  const read = useQuery({
    enabled: connected,
    queryKey: speakerRoomsKey(generation),
    // Start the routine refresh before expiry so a healthy read does not blank the player.
    staleTime: REFRESH_MS + READ_TIMEOUT_MS,
    gcTime: 30 * 60_000,
    refetchInterval: query => query.state.status === 'error' ? 60_000 : REFRESH_MS,
    retry: 3,
    retryDelay: attempt => SPEAKER_ROOMS_RETRY_MS * 2 ** attempt,
    placeholderData: previous => previous,
    queryFn: async () => {
      const placed = await readSpeakerRooms();
      keep(client, KEPT, {generation, placed} satisfies Kept);
      return placed;
    },
  });
  // A failed background read still has data. A new generation can show the previous one as a placeholder.
  // Neither is evidence that a start still belongs in the old room.
  const known = connected && read.isSuccess && !read.isPlaceholderData && !read.isStale && !read.failureCount;
  // Before any PodConnect placement, HA's own live registry remains usable as on initial mount.
  const firstRead = connected && (!last || last.generation === generation) && read.isPending && !read.isFetched && !read.failureCount;
  return {data: read.data ?? last?.placed, known, firstRead};
}

export function useSpeakerRooms(): SpeakerRooms {
  return useSpeakerRoomsRead().data ?? EMPTY;
}

/** Whether PodConnect confirms this generation's placement, including a real empty list. */
export function useSpeakerRoomsKnown(): boolean {
  return useSpeakerRoomsRead().known;
}

const EMPTY: SpeakerRooms = [];

// The rooms as PodConnect last confirmed them, also while it is asked again or does not answer. For names, and for
// the speaker already in hand: pause, skip and volume go to the speaker itself, whichever room it stands in. Never a
// destination for new music (useRoomCatalog). Before the first answer it is the room catalog itself.
export function useLastRoomCatalog(): Catalog {
  const catalog = useCatalog();
  const confirmed = useRoomCatalog();
  const {data, known} = useSpeakerRoomsRead();
  return known || !data ? confirmed : placeSpeakers(catalog, data);
}

// The catalog every room view reads: HA's areas with PodConnect's speaker rooms on top.
export function useRoomCatalog(): Catalog {
  const catalog = useCatalog();
  const {data, known, firstRead} = useSpeakerRoomsRead();
  const placed = placeSpeakers(catalog, data ?? EMPTY);
  if (known || firstRead) return placed;
  // Preserve room names and lights, never offer an unverified alias as a destination or silently move it
  // back to its HA area. A confirmed empty result above restores HA's own speaker placements.
  return {
    ...placed,
    rooms: placed.rooms.map(room => ({...room, players: []})),
    unplaced: {...placed.unplaced, players: []},
  };
}

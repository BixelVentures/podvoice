// Ro's photos from the household's shared iCloud album (the PodVoice integration's photos.py). The integration
// polls the album every 30 minutes from 07:00 to 22:00 (never at night), caches each photo once on Home Assistant
// and answers `podvoice.photos` with the album's status and the photos, newest in the album first, each with a URL
// to its authenticated view signed for this user for 24 hours. The panel never sees an Apple URL. The list is read
// when the panel starts and every 15 minutes (a read of Home Assistant's own cache, never of iCloud); a failed read
// keeps the last list (offline: the last photo stays, with no error). New photos are pushed: the integration's
// sensor.podview_fotoalbum changes its `revision`, and the panel reads the list again at once (useAlbumPush). When
// Ro opens, the read carries `opened`, and the integration polls iCloud by day if its last poll is 5 minutes old.
// »Hent nu« (Skærm og enhed) is `podvoice.photos_refresh`: the integration reads the album at once and answers the
// same way.
import {queryFailure} from '../diagnostics/cause';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useRef} from 'react';
import {z} from 'zod';
import {haKeys, readService, serviceResponse, useEntity, useLink} from './transport';
import type {HaTransport} from './transport';
import {transport as appTransport} from './transport';

const photoSchema = z.object({
  id: z.string().min(1).max(80),
  url: z.string().min(1).max(4096),
  width: z.number(),
  height: z.number(),
  created: z.string().nullable(),
  added: z.string().nullable(),
  portrait: z.boolean(),
  version: z.string().max(32).default(''),
});
const albumSchema = z.looseObject({
  ok: z.literal(true),
  configured: z.boolean(),
  album: z.string().max(200),
  count: z.number(),
  last_sync: z.string().nullable(),
  last_error: z.string().max(64).nullable(),
  revision: z.string().max(64).optional(),
  photos: z.array(photoSchema).max(1000),
});
export type AlbumPhoto = z.infer<typeof photoSchema>;
export type PhotoAlbum = z.infer<typeof albumSchema>;

export const photosKey = [...haKeys.read, 'photos'] as const;
export const PHOTOS_REFRESH_MS = 15 * 60_000;
// A signed URL holds 24 h; one is used again for 12 h, so the photo on screen keeps its URL (and its cached copy).
export const URL_REUSE_MS = 12 * 3600_000;
// A URL is handed to the carousel only while its signature has this long left: a list read before the wall slept
// is never asked for with a signature Home Assistant refuses (each refusal is a failed login in its log).
export const SIGNATURE_MARGIN_MS = 2 * 3600_000;

/** When a signed URL's signature runs out (its `authSig` token's `exp`), or null when it carries none to read. */
export function signedUntil(url: string): number | null {
  const token = /[?&]authSig=([^&]+)/.exec(url)?.[1];
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {exp?: unknown};
    return typeof json.exp === 'number' ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function signatureHolds(url: string, time: number): boolean {
  const until = signedUntil(url);
  return until === null || until - time > SIGNATURE_MARGIN_MS;
}

export const ALBUM_SENSOR = 'sensor.podview_fotoalbum';

async function read(service: 'photos' | 'photos_refresh', source: HaTransport,
  data: Record<string, unknown> = {}): Promise<PhotoAlbum> {
  // »Hent nu« waits for iCloud: the integration answers within its own 90 s (photos.py REFRESH_WAIT_S).
  const result = service === 'photos' ? await readService(service, data, albumSchema, source)
    : await serviceResponse({domain: 'podvoice', service, data, returnResponse: true}, albumSchema, source);
  if (!result.ok) throw queryFailure(result);
  return result.value;
}

/** The album: read on mount (`readOnMount`: the panel starts, the sheet opens) and every 15 min while `enabled`. */
export function usePhotoAlbum(enabled: boolean, readOnMount = true) {
  const {connected} = useLink();
  return useQuery({
    queryKey: photosKey,
    enabled: enabled && connected,
    staleTime: 0,
    gcTime: Infinity,
    retry: false,
    refetchOnMount: readOnMount ? 'always' : false,
    // The 15-min read pauses while the wall sleeps; back on screen, a list older than that is read again at once.
    refetchOnWindowFocus: query => Date.now() - query.state.dataUpdatedAt > PHOTOS_REFRESH_MS,
    refetchInterval: enabled ? PHOTOS_REFRESH_MS : false,
    queryFn: () => read('photos', appTransport),
  });
}

/** What »Hent nu« found: how many photos are new, or that the fetch failed (the album's own error, or none). */
export type RefreshOutcome = {ok: true; added: number; error: string | null} | {ok: false};

/** »Hent nu«: the integration reads the album at once; its answer is the new list. */
export async function refreshPhotos(client: QueryClient, source: HaTransport = appTransport):
  Promise<RefreshOutcome> {
  const before = new Set(client.getQueryData<PhotoAlbum>(photosKey)?.photos.map(photo => photo.id) ?? []);
  try {
    const album = await read('photos_refresh', source);
    client.setQueryData(photosKey, album);
    return {ok: true, added: album.photos.filter(photo => !before.has(photo.id)).length, error: album.last_error};
  } catch {
    return {ok: false};
  }
}

/** Ro opened: the list, and a poll of iCloud by day when the integration's last poll is 5 minutes old. */
export async function photosOpened(client: QueryClient, source: HaTransport = appTransport): Promise<void> {
  if (!source.connected()) return;
  try {
    client.setQueryData(photosKey, await read('photos', source, {opened: true}));
  } catch {
    // The last list stays.
  }
}

/** A new photo is pushed: when the album sensor's revision changes, the list is read again at once. */
export function useAlbumPush() {
  const client = useQueryClient();
  const sensor = useEntity(ALBUM_SENSOR);
  const revision = typeof sensor?.attributes.revision === 'string' ? sensor.attributes.revision : null;
  const seen = useRef(revision);
  useEffect(() => {
    if (revision === seen.current) return;
    const first = seen.current === null;
    seen.current = revision;
    if (first || revision === null) return;
    void client.invalidateQueries({queryKey: photosKey});
  }, [client, revision]);
}

export interface ShownPhoto {
  id: string;
  src: string;
  alt: string;
  at: number;
  portrait: boolean;
}

/**
 * The album as Ro's carousel takes it (RestPhoto), newest first. A photo keeps the URL it was first given for 12 h
 * (a fresh signature on every read would be a new image to the browser); an edited photo (a new version) gets the
 * new one at once.
 */
// The URL each photo (and version) was first given, and when (one wall: one cache for the page).
const signed = new Map<string, {src: string; at: number}>();

export function useAlbumPhotos(album: PhotoAlbum | undefined, now: () => number = Date.now): ShownPhoto[] | null {
  return useMemo(() => {
    if (!album?.configured || album.photos.length === 0) {
      signed.clear();
      return null;
    }
    const time = now();
    const kept = new Map<string, {src: string; at: number}>();
    const shown = album.photos.flatMap(photo => {
      const key = `${photo.id}:${photo.version}`;
      // Never warm a third-party URL or let a cached signature override a revoked/stale entry.
      if (!/^[A-Za-z0-9_-]+$/.test(photo.id) || !photo.url.startsWith('/api/podvoice/photos/' + photo.id + '?') ||
        !/[?&]authSig=[^&#]+/.test(photo.url) || !signatureHolds(photo.url, time)) return [];
      const old = signed.get(key);
      const entry = old && time - old.at < URL_REUSE_MS && signatureHolds(old.src, time) ? old
        : {src: photo.url, at: time};
      kept.set(key, entry);
      const added = Date.parse(photo.added ?? photo.created ?? '');
      return [{id: photo.id, src: entry.src, alt: album.album ? `Billede fra ${album.album}` : 'Billede fra albummet',
        at: Number.isFinite(added) ? added : 0, portrait: photo.portrait}];
    });
    signed.clear();
    for (const [key, entry] of kept) signed.set(key, entry);
    return shown.length ? shown : null;
    // `now` is a clock, not data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [album]);
}

const zone = 'Europe/Copenhagen';
/** »Hent nu«'s answer on the Fotoalbum row: »2 nye billeder«, »Ingen nye billeder« or what went wrong. */
export function refreshLine(outcome: RefreshOutcome): string {
  if (!outcome.ok) return 'Kunne ikke hente billeder. Prøv igen.';
  if (outcome.error) return albumError(outcome.error) ?? '';
  if (outcome.added === 0) return 'Ingen nye billeder';
  return outcome.added === 1 ? '1 nyt billede' : `${String(outcome.added)} nye billeder`;
}

/** »13 billeder · opdateret 14.30« (Skærm og enhed's Fotoalbum row). */
export function albumLine(album: PhotoAlbum): string {
  const count = `${String(album.count)} ${album.count === 1 ? 'billede' : 'billeder'}`;
  const synced = album.last_sync ? new Date(album.last_sync) : null;
  if (!synced || Number.isNaN(synced.getTime())) return count;
  const time = synced.toLocaleTimeString('da-DK', {hour: '2-digit', minute: '2-digit', timeZone: zone});
  return `${count} · opdateret ${time}`;
}

/** What a failed read means to the household (the integration's error code). */
export function albumError(code: string | null): string | null {
  if (!code) return null;
  if (code === 'offline') return 'Ingen forbindelse til iCloud lige nu. Billederne, Ro har, bliver vist.';
  if (code === 'not_public') return 'Albummets offentlige link er slået fra i Fotos. Slå »Offentligt websted« til.';
  if (code === 'not_found') return 'Albummet findes ikke længere. Sæt et nyt link i PodVoice-integrationen.';
  return 'iCloud svarede ikke. Der prøves igen om lidt.';
}

export function useRefreshPhotos() {
  const client = useQueryClient();
  return () => refreshPhotos(client);
}

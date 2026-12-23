// Find musik B's reads beyond the library shelves (custom_components/podvoice/find_music.py): Spotify search through
// PodConnect (podvoice.music_search: a theme's playlists, at most 10; the page's own search mixed, a top result then
// songs, playlists, albums and artists, at most 8 of each, from one Spotify search), the Stemning and Humør themes
// (podvoice.music_moods, the add-on's own tables: one row, »Humør«), the AI's shelves (podvoice.music_picks: the add-on's search ideas
// and reasons, real playlists from Spotify search) and the short-term top artists (podvoice.music_top_artists). Everything is read only on request and kept in the query cache: Spotify's quota is shared, so
// a theme, a query or the AI picks are read at most once per ten minutes (the integration caches as well). The page's
// own choices (the submitted query, each row's choice) are UI state in one Zustand store; a new choice replaces the
// old one at once (last tap wins). Only transient AI failures get one delayed read while visible.
import {queryFailure} from '../diagnostics/cause';
import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import {create} from 'zustand';
import {formatDate} from '../format/date-format';
import {useNow} from '../hooks/clock';
import {useTogether} from '../query/together';
import {loginText} from './errors';
import type {StartItem} from './podconnect';
import {chosenAccount, useProfileAccount} from './profile';
import {haKeys, serviceResponse} from './transport';

const IMAGE = new RegExp(String.raw`^https://(i\.scdn\.co|image-cdn-fa\.spotifycdn\.com|image-cdn-ak\.spotifycdn\.com)`
  + String.raw`/image/[\w-]{1,128}$`);
const URI = /^spotify:(track|playlist|album|artist|show):[A-Za-z0-9]{22}$/;
const PLAYED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

// A track, or a context Spotify plays as a whole (a playlist, an album, an artist, a podcast).
export const itemSchema = z.object({
  kind: z.enum(['track', 'playlist', 'album', 'artist', 'show']),
  uri: z.string().regex(URI),
  name: z.string().min(1).max(256),
  byline: z.string().max(512).nullable(),
  artwork: z.string().regex(IMAGE).nullable(),
  // When it was last played (»Fortsæt«), else absent.
  played_at: z.string().regex(PLAYED_AT).nullable().optional(),
  // How often it occurs in Spotify's recently played window (»Mest spillet«), when PodConnect says so.
  play_count: z.number().int().min(1).max(50).optional(),
  // Which of the AI's ideas for the moment it came from (Hjem shows three that differ); absent elsewhere.
  idea: z.number().int().min(0).max(9).optional(),
}).refine(item => item.uri.split(':')[1] === item.kind);
export type FindItem = z.infer<typeof itemSchema>;

export function isCollection(item: FindItem): item is FindItem & {kind: 'album' | 'playlist'} {
  return item.kind === 'album' || item.kind === 'playlist';
}

// What a context is called on its tile (Hylder: »Album · i går«); a track has its artist instead.
export const KIND_LABEL: Record<Exclude<FindItem['kind'], 'track'>, string> = {
  playlist: 'Playliste', album: 'Album', artist: 'Kunstner', show: 'Podcast',
};

const dayOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** When a context was last played, in the page's words: »i dag«, »i går«, »i søndags«, »9. nov.«; '' if unknown. */
export function playedWhen(at: string | null | undefined, now: Date = new Date()): string {
  const ms = at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms) || ms > now.getTime() + 60_000) return '';
  const date = new Date(ms);
  const age = Math.round((dayOf(now) - dayOf(date)) / 86_400_000);
  if (age <= 0) return 'i dag';
  if (age === 1) return 'i går';
  if (age < 7) return `i ${formatDate(date, {weekday: 'long'})}s`;
  return formatDate(date, {day: 'numeric', month: 'short'});
}

// Closed failure codes from the integration; anything else is »unreadable«.
export const FIND_ERRORS = ['addon_unavailable', 'addon_refused', 'ai_unavailable', 'ai_failed', 'ai_spent_today',
  'ai_spent_month', 'rate_limited', 'podconnect_unavailable', 'account_unavailable', 'spotify_login_needed',
  'unreadable'] as const;
export type FindError = (typeof FIND_ERRORS)[number];
// `login`: whose Spotify login has ended, while that is why.
const refusedSchema = z.looseObject({ok: z.literal(false), error: z.enum(FIND_ERRORS).catch('unreadable'),
  login: z.string().max(256).optional().catch(undefined)});

const searchSchema = z.union([
  z.looseObject({ok: z.literal(true), kind: z.enum(['track', 'playlist']), query: z.string().max(160),
    items: z.array(itemSchema).max(10)}),
  refusedSchema,
]);
const mixedRows = (kind: FindItem['kind']) =>
  z.array(itemSchema.refine(item => item.kind === kind)).max(8);
const mixedSchema = z.union([
  z.looseObject({ok: z.literal(true), kind: z.literal('all'), query: z.string().max(160),
    top: itemSchema.nullable(), tracks: mixedRows('track'), playlists: mixedRows('playlist'),
    albums: mixedRows('album'), artists: mixedRows('artist'), shows: mixedRows('show').default([])}),
  refusedSchema,
]);
/** The page's own search: a top result, then songs, playlists, albums, artists and podcasts (as Spotify's app shows
 *  them). */
export interface MixedResults {
  top: FindItem | null;
  tracks: FindItem[];
  playlists: FindItem[];
  albums: FindItem[];
  artists: FindItem[];
  shows: FindItem[];
}
export const mixedCount = (results: MixedResults | undefined) => !results ? 0
  : (results.top ? 1 : 0) + results.tracks.length + results.playlists.length + results.albums.length
    + results.artists.length + results.shows.length;
const moodsSchema = z.looseObject({
  ok: z.literal(true),
  groups: z.array(z.object({
    id: z.enum(['mood', 'feeling']),
    label: z.string().min(1).max(40),
    themes: z.array(z.object({id: z.string().regex(/^[a-z_]{1,40}$/), title: z.string().min(1).max(60)})).max(12),
  })).max(2),
});
export type MoodGroup = z.infer<typeof moodsSchema>['groups'][number];
const shelfSchema = z.object({
  id: z.enum(['ai_moment', 'ai_daypart', 'ai_artist', 'ai_season']),
  title: z.string().min(1).max(48),
  why: z.string().min(1).max(200),
  // The short line under the title (»Regnvejr og mandag eftermiddag«); an older integration has only `why`.
  line: z.string().min(1).max(80).optional(),
  items: z.array(itemSchema).min(1).max(12),
});
export type AiShelf = z.infer<typeof shelfSchema>;
const picksSchema = z.union([
  z.looseObject({ok: z.literal(true), shelves: z.array(shelfSchema).max(4),
    stale: z.enum(['ai_failed', 'rate_limited']).optional()}),
  refusedSchema,
]);

// What the page says when a read has no rows to show: what happened and what the user can do.
export const ERROR_TEXT: Record<FindError, string> = {
  addon_unavailable:
    'PodVoice-add-on’et svarer ikke lige nu, så der er ingen AI-valgte forslag. Resten af siden virker.',
  addon_refused: 'PodVoice-add-on’et afviste at lave AI-valgte forslag. Resten af siden virker.',
  ai_unavailable: 'AI-valgte forslag er ikke slået til i PodVoice-add-on’et. Resten af siden virker.',
  ai_failed: 'AI-valgte forslag kunne ikke laves lige nu. Prøv igen om en halv time.',
  // The add-on's shared AI allowance (20 a day, 200 a month): used up is a calm fact with when it comes back.
  ai_spent_today: 'Dagens AI-valgte forslag er brugt op · nye i morgen. Resten af siden virker.',
  ai_spent_month: 'Månedens AI-valgte forslag er brugt op · nye fra den 1. i næste måned. Resten af siden virker.',
  rate_limited: 'Spotify beder os vente lidt. Prøv igen om et par minutter.',
  podconnect_unavailable: 'PodConnect svarer ikke. Prøv igen om lidt.',
  account_unavailable: 'PodConnect har ikke én Spotify-konto at søge med.',
  spotify_login_needed: loginText(),
  unreadable: 'Svaret kunne ikke læses. Prøv igen.',
};

// While Spotify asks PodConnect to wait (rate limit), the integration answers with the last rows that got through,
// marked `stale: 'rate_limited'`: the page keeps them and says so quietly, never a blank.
export const FIND_WAITING_TEXT = 'Spotify beder os vente lidt · forslagene er fra sidst.';
export const useFindWaiting = create<{reads: Record<string, true>}>(() => ({reads: {}}));
// Each profile's lists wait for themselves: another's are not marked by them.
const waitingKey = (account: string, read: string) => account ? `${account}|${read}` : read;
/** The chosen profile's reads that Spotify asked to wait. */
export function useWaitingReads(): (read?: string) => boolean {
  const account = useProfileAccount();
  const reads = useFindWaiting(state => state.reads);
  const own = Object.keys(reads).filter(key => account ? key.startsWith(`${account}|`) : !key.includes('|'));
  return read => read === undefined ? own.length > 0 : own.includes(waitingKey(account, read));
}
function noteWaiting(name: string, value: unknown, account: string) {
  const read = waitingKey(account, name);
  const waiting = typeof value === 'object' && value !== null && (value as {stale?: unknown}).stale === 'rate_limited';
  const {reads} = useFindWaiting.getState();
  if (!!reads[read] === waiting) return;
  const next: Record<string, true> = waiting ? {...reads, [read]: true}
    : Object.fromEntries(Object.entries(reads).filter(([key]) => key !== read));
  useFindWaiting.setState({reads: next});
}

export class FindFailure extends Error {
  readonly code: FindError;
  readonly login: string;
  constructor(code: FindError, login = '') {
    super(code);
    this.code = code;
    this.login = login;
  }
}

export const STALE_MS = 10 * 60_000;
export const findKey = (...parts: string[]) => [...haKeys.read, 'find', ...parts] as const;
// The key of what belongs to a Spotify profile. The household's own lists have the keys they always had.
const accountPart = (account: string) => account ? [{account}] : [];
const ownKey = (account: string, ...parts: string[]) => [...findKey(...parts), ...accountPart(account)] as const;
const accountIn = (key: readonly unknown[]) => {
  const last = key.at(-1);
  return typeof last === 'object' && last !== null && 'account' in last ? last.account : '';
};

// A list says whose it is (absent: the household's). One read for a profile that is no longer the chosen one, on
// either side of a switch, is dropped, never shown under another name.
const whose = z.looseObject({ok: z.literal(true), account: z.string().catch('')});
const belongsTo = <T>(schema: z.ZodType<T>, account: string) => z.unknown().transform((raw, context) => {
  const {data, success} = schema.safeParse(raw);
  if (!success) {
    context.addIssue('unreadable');
    return z.NEVER;
  }
  const answer = whose.safeParse(raw);
  return {value: data, moved: answer.success && answer.data.account !== account};
});

// `account`: whose list it is. A read that is nobody's (the moods' table) has none.
async function read<T>(service: string, data: Record<string, unknown>, schema: z.ZodType<T>, account?: string) {
  const answer = account === undefined ? schema.transform(value => ({value, moved: false}))
    : belongsTo(schema, account);
  const result = await serviceResponse({domain: 'podvoice', service, data, returnResponse: true}, answer);
  // A refused or lost call is shown as such; it is never sent again by itself.
  if (!result.ok) {
    const code = result.reason === 'unreadable' ? 'unreadable' : 'podconnect_unavailable';
    throw queryFailure(result, new FindFailure(code));
  }
  if (result.value.moved) throw new FindFailure('account_unavailable');
  return result.value.value;
}

// Chosen away and back while it was read: asked again, twice at most. Any other failure waits for the user, as before.
const again = (account: string) => (failures: number, error: Error) => failures < 2 &&
  error instanceof FindFailure && error.code === 'account_unavailable' && chosenAccount() === account;

// Kept a while after Find musik closes (reopening it draws at once), then let go: every search is its own entry.
export const FIND_GC_MS = 30 * 60_000;
// Read again only when Find musik opens on an answer older than staleTime, never by itself (not on a reconnect either):
// the page keeps these reads warm from its start (FindMusicPrefetch), and that must not add Spotify calls.
const options = {staleTime: STALE_MS, gcTime: FIND_GC_MS, retry: false, refetchOnWindowFocus: false,
  refetchOnReconnect: false} as const;
// A profile's own few lists outlive a loan, so the household's stand ready when it ends.
const LISTS_GC_MS = 12 * 60 * 60_000;

export function useMoods(enabled: boolean) {
  return useQuery({
    ...options,
    staleTime: Infinity,
    queryKey: findKey('moods'),
    enabled,
    queryFn: async () => (await read('music_moods', {}, moodsSchema)).groups,
  });
}

async function search(data: Record<string, string>, account: string) {
  const value = await read('music_search', data, searchSchema, account);
  noteWaiting(`search:${JSON.stringify(data)}`, value, account);
  if (!value.ok) throw new FindFailure(value.error, value.login);
  return value.items;
}

const searchKey = (query: string, account: string) => ownKey(account, 'search', 'all', query.toLocaleLowerCase('da'));

const searchOptions = (query: string, account: string) => ({
  ...options,
  queryKey: searchKey(query, account),
  retry: again(account),
  queryFn: async (): Promise<MixedResults> => {
    const data = {query, kind: 'all'};
    const value = await read('music_search', data, mixedSchema, account);
    noteWaiting(`search:${JSON.stringify(data)}`, value, account);
    if (!value.ok) throw new FindFailure(value.error, value.login);
    const {top, tracks, playlists, albums, artists, shows} = value;
    // The top result stands once: not again in its own row.
    const rest = (rows: FindItem[]) => rows.filter(item => item.uri !== top?.uri);
    return {top, tracks: rest(tracks), playlists: rest(playlists), albums: rest(albums), artists: rest(artists),
      shows: rest(shows)};
  },
});

/** Enter on a search that failed asks again; one that is answered (or on its way) is never asked twice. */
export function searchAgain(client: QueryClient, query: string, account: string) {
  void client.refetchQueries({queryKey: searchKey(query.trim(), account), exact: true, type: 'active',
    predicate: item => item.state.status === 'error'}, {cancelRefetch: false});
}

export function useSearch(query: string | null) {
  const account = useProfileAccount();
  return useQuery({
    ...searchOptions(query ?? '', account),
    enabled: !!query,
    // The rows shown stay while a new search runs: no empty intermediate state. Never another profile's.
    placeholderData: (previous: MixedResults | undefined, query) =>
      query && accountIn(query.queryKey) === account ? previous : undefined,
  });
}

/** One search for one press (an answer's »Spil …«); Find musik shows the same answer if it is opened after it. The
 *  music starts on whoever is chosen, so a profile chosen while it was read is asked for instead. */
export async function searchMusic(client: QueryClient, query: string): Promise<MixedResults> {
  const account = chosenAccount() ?? '';
  try {
    return await client.query(searchOptions(query, account));
  } catch (error) {
    if ((chosenAccount() ?? '') === account) throw error;
    return searchMusic(client, query);
  }
}

// A theme's playlists are read once per session (the old page's rule): kept until the page is reloaded.
export function useTheme(theme: string | null, enabled = true) {
  const account = useProfileAccount();
  return useQuery({
    ...options,
    staleTime: Infinity,
    gcTime: Infinity,
    // A refused warm-up is still a reply. Mounting the visible row must not retry it behind »Prøv igen«.
    retryOnMount: false,
    queryKey: ownKey(account, 'theme', theme ?? ''),
    enabled: enabled && !!theme,
    retry: again(account),
    queryFn: () => search({theme: theme ?? ''}, account),
  });
}

// A missing plan is still an answer. Don't retry a disabled provider or an exhausted allowance.
interface Picks {
  picksError?: FindError;
  shelves: AiShelf[];
  stale: boolean;
  retryable: boolean;
}

const NO_PICKS: ReadonlySet<FindError> = new Set<FindError>(['addon_unavailable', 'addon_refused', 'ai_unavailable',
  'ai_failed', 'ai_spent_today', 'ai_spent_month']);

// A tool's browser (green-check) switches the AI picks off for itself (localStorage »podview.ai« = »off«): no test
// or check ever spends the household's AI calls. The wall never sets it.
export function aiPicksAllowed(): boolean {
  try {
    return globalThis.localStorage.getItem('podview.ai') !== 'off';
  } catch {
    return true;
  }
}

// Match the add-on's date as well as day part, including a panel that stays open overnight.
const picksDate = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Copenhagen'});

// Visible Hjem and Find musik share the add-on's plan for this day part. The idle player
// observes the same result without initiating a request.
export function usePicks(enabled: boolean, weatherEntity: string | null, part?: DayPart) {
  const now = useNow();
  const shown = part ?? dayPartOf(now);
  const account = useProfileAccount();
  const picks = useQuery({
    ...options,
    retry: again(account),
    // Match the planner's ten-minute cool-down. One delayed read, then only upon a later visit.
    // The integration alone knows which previous shelves belong to the same Spotify account.
    staleTime: ({state}) => state.data?.retryable ? STALE_MS : Infinity,
    refetchOnMount: true,
    retryOnMount: ({state}) => Date.now() - state.errorUpdatedAt >= STALE_MS,
    refetchInterval: ({state}) => state.dataUpdateCount + state.errorUpdateCount === 1 &&
      (state.data?.retryable || state.error instanceof FindFailure && state.error.code === 'podconnect_unavailable')
      ? STALE_MS : false,
    queryKey: ownKey(account, 'picks', picksDate.format(now), shown, weatherEntity ?? ''),
    enabled: enabled && part !== undefined && aiPicksAllowed(),
    queryFn: async (): Promise<Picks> => {
      const value = await read('music_picks', weatherEntity ? {weather_entity: weatherEntity} : {}, picksSchema,
        account);
      noteWaiting('picks', value, account);
      if (!value.ok) {
        if (!NO_PICKS.has(value.error)) throw new FindFailure(value.error, value.login);
        const retryable = value.error === 'ai_failed' || value.error === 'addon_unavailable';
        return {shelves: [], stale: false, retryable, picksError: value.error};
      }
      const stale = !!value.stale;
      const picksError = value.stale ?? (!value.shelves.length ? 'ai_failed' : undefined);
      return {shelves: value.shelves, stale, retryable: !!picksError, ...(picksError ? {picksError} : {})};
    },
  });
  // Ideas can take many seconds: they come with the others when they are here, and no card waits for them.
  return useTogether(picks, true);
}

const recentSchema = z.union([
  z.looseObject({ok: z.literal(true), items: z.array(itemSchema).max(12)}),
  refusedSchema,
]);

// »Fortsæt«: what was listened to as contexts (podvoice.music_recent: PodConnect's recently played
// contexts, newest first, each once). Read with the other shelves, kept as long (Spotify's shared quota).
export function useRecentContexts(enabled = true) {
  const account = useProfileAccount();
  return useQuery({
    ...options,
    gcTime: LISTS_GC_MS,
    retry: again(account),
    queryKey: ownKey(account, 'recent'),
    enabled,
    queryFn: async () => {
      const value = await withReadDeadline(read('music_recent', {}, recentSchema, account));
      noteWaiting('recent', value, account);
      if (!value.ok) throw new FindFailure(value.error, value.login);
      return {items: value.items.filter(item => item.kind !== 'track')};
    },
  });
}

// The artists in »Jeres musik«: Spotify's short-term top artists (the last four weeks).
export function useTopArtists(enabled = true) {
  const account = useProfileAccount();
  return useQuery({
    ...options,
    gcTime: LISTS_GC_MS,
    retry: again(account),
    queryKey: ownKey(account, 'top-artists'),
    enabled,
    queryFn: async () => {
      const value = await read('music_top_artists', {}, playlistsSchema, account);
      noteWaiting('top-artists', value, account);
      if (!value.ok) throw new FindFailure(value.error, value.login);
      return {items: libraryItems(value.items, 'artist')};
    },
  });
}

// »Jeres playlister«: the account's own or followed playlists (podvoice.music_playlists, PodConnect's first page of
// 20). The integration keeps them for 15 minutes and this page as long; while Spotify asks us to wait the last ones
// stay, marked.
export const PLAYLISTS_STALE_MS = 15 * 60_000;
const playlistsSchema = z.union([
  z.looseObject({ok: z.literal(true), items: z.array(itemSchema).max(20)}),
  refusedSchema,
]);

// PodVoice allows 10 s for these reads. A lost HA reply must not hold a warm-up slot and hide Hjem's recent
// contexts forever. Time out only the read; a late answer cannot change the cache or the rate-limit indicator.
async function withReadDeadline<T>(request: Promise<T>) {
  let handle = 0;
  const deadline = new Promise<never>((_, reject) => {
    handle = window.setTimeout(() => { reject(new FindFailure('podconnect_unavailable')); }, 12_000);
  });
  try {
    return await Promise.race([request, deadline]);
  } finally {
    window.clearTimeout(handle);
  }
}

export function usePlaylists(enabled = true) {
  const account = useProfileAccount();
  return useQuery({
    ...options,
    gcTime: LISTS_GC_MS,
    retry: again(account),
    staleTime: PLAYLISTS_STALE_MS,
    queryKey: ownKey(account, 'playlists'),
    enabled,
    queryFn: async () => {
      const value = await withReadDeadline(read('music_playlists', {}, playlistsSchema, account));
      noteWaiting('playlists', value, account);
      if (!value.ok) throw new FindFailure(value.error, value.login);
      return {items: libraryItems(value.items, 'playlist')};
    },
  });
}

const collectionSchema = z.union([
  z.object({
    ok: z.literal(true),
    uri: z.string().regex(/^spotify:(playlist|album):[A-Za-z0-9]{22}$/),
    offset: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    items: z.array(itemSchema.refine(item => item.kind === 'track')).max(20),
    next_offset: z.number().int().positive().nullable(),
    stale: z.literal('rate_limited').optional(),
  }),
  refusedSchema,
]);

// Spotify may skip unplayable entries or repeat tracks. Preserve its order and advance by its cursor, not row count.
export function useCollectionTracks(uri: string) {
  const account = useProfileAccount();
  return useInfiniteQuery({
    ...options,
    retry: again(account),
    queryKey: ownKey(account, 'collection', uri),
    initialPageParam: 0,
    queryFn: async ({pageParam: offset}) => {
      const page = await withReadDeadline(read('music_collection', {uri, offset}, collectionSchema,
        account));
      if (!page.ok) throw new FindFailure(page.error, page.login);
      if (page.uri !== uri || page.offset !== offset ||
        (page.next_offset !== null && (page.next_offset <= offset || page.next_offset >= page.total))) {
        throw new FindFailure('unreadable');
      }
      return page;
    },
    getNextPageParam: page => page.next_offset,
  });
}

// What the list a queue comes from is called, and whether its page has songs to show (podvoice.music_context). The
// integration asks PodConnect at most once per list and profile in 15 minutes, and its answer about the songs is the
// very page this panel opens. can_open is null while nobody knows. What did not come is asked for again when Kø is
// opened again, never by itself.
export const LIST_STALE_MS = 15 * 60_000;
const listSchema = z.union([
  z.looseObject({ok: z.literal(true), uri: z.string(), kind: z.enum(['playlist', 'album']),
    name: z.string().min(1).max(256).nullable(), byline: z.string().max(512).nullable().catch(null),
    artwork: z.string().regex(IMAGE).nullable().catch(null), can_open: z.boolean().nullable()}),
  refusedSchema,
]);
export interface QueueList {
  item: FindItem;
  canOpen: boolean | null;
}

export function useList(uri: string | null, enabled: boolean): QueueList | null {
  const account = useProfileAccount();
  const {data} = useQuery({
    ...options,
    retry: again(account),
    staleTime: ({state}) => typeof state.data?.canOpen === 'boolean' ? LIST_STALE_MS : 0,
    queryKey: ownKey(account, 'list', uri ?? ''),
    enabled: enabled && !!uri,
    queryFn: async (): Promise<QueueList | null> => {
      const value = await withReadDeadline(read('music_context', {uri}, listSchema, account));
      if (!value.ok) throw new FindFailure(value.error, value.login);
      if (value.uri !== uri || value.name === null) return null;
      const {kind, name, byline, artwork} = value;
      return {item: {kind, uri, name, byline, artwork}, canOpen: value.can_open};
    },
  });
  return data ?? null;
}

// ---- The time of day without AI (the old Find musik's rule) -----------------------------------------------------
// The add-on's own day parts (podview_mood.day_part, in Copenhagen): 5–12 morning, 12–18 afternoon, 18–24 evening,
// else night. The old wall's Stemning without AI: »Musik til madlavningen«, »En italiensk aften« and »En rolig stund«,
// with the day part's own theme first (morning: »En rolig morgen«, afternoon: »Indie i baggrunden«, evening: »Rolig
// aften«, night: »En rolig stund«), three in all (podvoice/gatekeeper/podview.py, 2.0.x).
export type DayPart = 'morning' | 'afternoon' | 'evening' | 'night';

export function dayPartOf(now: number | Date): DayPart {
  const hour = Number(new Intl.DateTimeFormat('da-DK', {hour: 'numeric', hourCycle: 'h23',
    timeZone: 'Europe/Copenhagen'}).format(now));
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  return hour >= 18 ? 'evening' : 'night';
}

export const DAY_PART_THEME: Record<DayPart, string> = {
  morning: 'morning_acoustic', afternoon: 'indie', evening: 'evening_jazz', night: 'calm',
};
const DAY_PART_BASE = ['cooking', 'italian', 'calm'];

/** The old rule's three Stemning themes for this day part, its own theme first. */
export function dayPartThemes(part: DayPart): string[] {
  const anchor = DAY_PART_THEME[part];
  return [anchor, ...DAY_PART_BASE.filter(theme => theme !== anchor)].slice(0, 3);
}

/** Stemning's themes in the day part's order: the rule's three first, then the rest as the add-on lists them. */
export function orderByDayPart<T extends {id: string}>(themes: readonly T[], part: DayPart): T[] {
  const first = dayPartThemes(part);
  const rank = (theme: T) => {
    const at = first.indexOf(theme.id);
    return at < 0 ? first.length + themes.indexOf(theme) : at;
  };
  return [...themes].sort((a, b) => rank(a) - rank(b));
}

const PERIOD_WORD: Record<DayPart, string> = {morning: 'morgen', afternoon: 'eftermiddag', evening: 'aften', night: ''};

/** »Til fredag eftermiddag« (the old Find musik's heading for the time of day); »Tid på dagen« at night. */
export function dayPartTitle(now: number | Date, part: DayPart = dayPartOf(now)): string {
  const day = new Intl.DateTimeFormat('da-DK', {weekday: 'long', timeZone: 'Europe/Copenhagen'}).format(now);
  return PERIOD_WORD[part] ? `Til ${day} ${PERIOD_WORD[part]}` : 'Tid på dagen';
}

// ---- PodConnect's library shelves ------------------------------------------------------------------------------

const shelfArtwork = z.union([z.string(), z.looseObject({url: z.string()}), z.null()]).optional();
const tracksSchema = z.looseObject({
  ok: z.literal(true),
  tracks: z
    .array(
      z.looseObject({
        name: z.string().max(256).nullable(),
        artist: z.string().max(512).nullable().optional(),
        uri: z.string().regex(/^spotify:track:[A-Za-z0-9]{22}$/),
        artwork: shelfArtwork,
      }),
    )
    .max(50),
});
const libraryShelfSchema = z.union([tracksSchema,
  refusedSchema.extend({error: z.enum(['account_unavailable', 'spotify_login_needed'])})]);
type Track = z.infer<typeof tracksSchema>['tracks'][number];

// PodConnect's library shelves, the top tracks (»Topsange« in »Jeres musik«) and what was played last (»Fortsæt«).
export const SHELVES = [
  {kind: 'top', label: 'Topsange', service: 'top_tracks', detail: 'Dine topsange'},
  {kind: 'recent', label: 'Fortsæt', service: 'recently_played', detail: ''},
] as const;
export type LibraryShelfKind = (typeof SHELVES)[number];

const SHELF_STALE_MS = 10 * 60_000;
const coverOf = (track: Track) => {
  const url = typeof track.artwork === 'string' ? track.artwork : track.artwork?.url;
  return url?.startsWith('https://') ? url : null;
};

export const shelfKey = (kind: string, account = '') =>
  [...haKeys.read, 'shelf', kind, ...accountPart(account)] as const;

// One read per shelf, shared by everyone who shows it (Find musik's shelves and the empty player's »Hør igen«): the
// same key and options, so the query cache holds one answer and nothing is read twice.
export function useLibraryShelf(shelf: LibraryShelfKind, enabled = true) {
  const account = useProfileAccount();
  return useQuery({
    queryKey: shelfKey(shelf.kind, account),
    staleTime: SHELF_STALE_MS,
    gcTime: LISTS_GC_MS,
    refetchOnReconnect: false,
    retry: again(account),
    enabled,
    queryFn: async (): Promise<{items: FindItem[]}> => {
      const result = await serviceResponse(
        {domain: 'podvoice', service: 'music_shelf', data: {shelf: shelf.service}, returnResponse: true},
        belongsTo(libraryShelfSchema, account),
      );
      if (!result.ok) throw queryFailure(result);
      const {value, moved} = result.value;
      if (moved) throw new FindFailure('account_unavailable');
      if (!value.ok) throw new FindFailure(value.error, value.login);
      noteWaiting(`shelf:${shelf.kind}`, value, account);
      // The same track twice on a shelf is one card.
      const items = value.tracks
        .filter((track, index, all) => all.findIndex(row => row.uri === track.uri) === index)
        .map((track): FindItem => ({kind: 'track', uri: track.uri, name: track.name ?? '',
          byline: track.artist ?? null, artwork: coverOf(track)}));
      return {items: shelf.kind === 'top' ? distinctTracks(items, items.length) : items};
    },
  });
}

// A track's album, as far as the shelf knows it: its cover (PodConnect's rows carry no album id).
const albumOf = (item: FindItem) => item.artwork ?? item.uri;
// Its lead artist (»Ramasjang, DR Big Band, Hr. Skæg« is Ramasjang).
const artistOf = (item: FindItem) => (item.byline ?? '').split(',')[0]?.trim().toLowerCase() ?? '';

/** »For dig«: one card per album and per artist first (no wall of one cover), then other albums to fill the row. */
export function distinctTracks(items: readonly FindItem[], limit: number): FindItem[] {
  const albums = new Set<string>();
  const artists = new Set<string>();
  const first: FindItem[] = [];
  for (const item of items) {
    const artist = artistOf(item);
    if (albums.has(albumOf(item)) || (artist && artists.has(artist))) continue;
    albums.add(albumOf(item));
    if (artist) artists.add(artist);
    first.push(item);
  }
  const rest: FindItem[] = [];
  for (const item of items) {
    if (first.includes(item) || albums.has(albumOf(item))) continue;
    albums.add(albumOf(item));
    rest.push(item);
  }
  return [...first, ...rest].slice(0, limit);
}

// Keep the first occurrence in Spotify's order for both the shortcuts and the full shelves.
function libraryItems(items: FindItem[], kind: 'playlist' | 'artist'): FindItem[] {
  return items.filter((item, index) => item.kind === kind && items.findIndex(row => row.uri === item.uri) === index);
}

/** »Fortsæt«: the contexts first, then what was played on its own, each album once. */
export function continueItems(contexts: readonly FindItem[], tracks: readonly FindItem[], limit: number): FindItem[] {
  const rows: FindItem[] = [];
  for (const item of [...contexts, ...tracks]) {
    if (rows.some(row => row.uri === item.uri || (item.kind === 'track' && albumOf(row) === albumOf(item)))) continue;
    rows.push(item);
  }
  return rows.slice(0, limit);
}

// Words that say nothing about what a list is.
const COMMON = new Set(['playlist', 'playliste', 'music', 'musik', 'songs', 'sange', 'hits', 'mix', 'best', 'bedste',
  'the', 'for', 'and', 'til', 'og', 'med', 'i', 'a', 'of', 'to', 'in', 'on', 'days', 'day']);
const wordsOf = (name: string) => new Set((name.toLocaleLowerCase('da').match(/[\p{L}\p{N}]+/gu) ?? [])
  .filter(word => !COMMON.has(word) && !/^\d{4}$/.test(word)).map(word => word.slice(0, 4)));

/** Two names that mostly say the same (»Rainy Day Jazz«, »Jazz for Rainy Days«). */
export function alike(one: string, other: string): boolean {
  const [first, second] = [wordsOf(one), wordsOf(other)];
  const shared = [...first].filter(word => second.has(word)).length;
  return shared > 0 && 2 * shared >= Math.min(first.size, second.size);
}

/** Hjem's three shortcuts: one from each of three of the AI's ideas for now. Without AI what was heard last, then the
 *  family's own playlists. Names that say the same come last, so there are never three alike while others exist. */
export function homeShortcuts(moment: readonly FindItem[] | undefined, recent: readonly FindItem[],
  playlists: readonly FindItem[]): FindItem[] {
  const ideas = new Set<number>();
  const best: FindItem[] = [];
  const rest: FindItem[] = [];
  for (const item of moment ?? []) {
    const known = item.idea !== undefined && ideas.has(item.idea);
    if (known || best.some(row => alike(row.name, item.name))) rest.push(item);
    else best.push(item);
    if (item.idea !== undefined && best.at(-1) === item) ideas.add(item.idea);
  }
  const chosen: FindItem[] = [];
  const add = (item: FindItem, strict: boolean) => {
    if (chosen.length === 3 || !isCollection(item) || chosen.some(row => row.uri === item.uri ||
      (strict && alike(row.name, item.name)))) return;
    chosen.push(item);
  };
  const rows = [...best, ...rest, ...recent, ...playlists];
  for (const item of rows) add(item, true);
  for (const item of rows) add(item, false);
  return chosen;
}

/** Somebody's Spotify login has ended: whose, or '' for any other failure. No list can be read before it is back. */
export const lostLoginText = (error: unknown) =>
  error instanceof FindFailure && error.code === 'spotify_login_needed' ? loginText(error.login) : '';

export const failureText = (error: unknown) =>
  lostLoginText(error) || ERROR_TEXT[error instanceof FindFailure ? error.code : 'unreadable'];

// ---- The page's own choices ------------------------------------------------------------------------------------

// »Jeres musik«: one row that switches between what the account has.
export type LibraryTab = 'playlists' | 'artists' | 'top';

interface FindChoices {
  // The last submitted search (trimmed), or none.
  query: string | null;
  // Explicit choices only. Until then each row has its own default.
  theme: string | null;
  library: LibraryTab | null;
  submit: (query: string) => void;
  clear: () => void;
  choose: (theme: string) => void;
  chooseLibrary: (tab: LibraryTab) => void;
}

export const useFindChoices = create<FindChoices>(set => ({
  query: null,
  theme: null,
  library: null,
  submit: query => {
    const text = query.split(/\s+/).filter(Boolean).join(' ').slice(0, 160);
    set({query: text || null});
  },
  clear: () => {
    set({query: null});
  },
  choose: theme => {
    set({theme});
  },
  chooseLibrary: library => {
    set({library});
  },
}));

export function resetFindChoices() {
  useFindChoices.setState({query: null, theme: null, library: null});
  useFindWaiting.setState({reads: {}});
}

// What the player shows for a tapped item while its start is on its way.
// A context starts as a context (PodConnect's play_context) and is confirmed by a track that started after the tap.
export const startItemOf = (item: FindItem): StartItem => ({
  uri: item.uri,
  kind: item.kind === 'track' ? 'music' : 'playlist',
  title: item.name,
  artist: item.kind === 'track' ? item.byline ?? '' : KIND_LABEL[item.kind],
  artwork: item.artwork,
});

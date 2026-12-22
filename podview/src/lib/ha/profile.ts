// Whose Spotify the wall uses. PodConnect owns it and says so on every room player, in one attribute
// (podconnect_profiles): the household's profiles, the chosen one (whose lists, search and next start) and the one the
// speaker is logged in as (whose music sounds). This hook is the one reader; no screen works anything out by itself.
// Without the attribute (one account, or an older PodConnect) nothing of this exists on the wall and nothing is asked.
// A choice is one wish in the command store: shown at once, sent once, confirmed by the attribute; the newest tap wins.
// It never starts or stops music: what plays goes on, and the choice counts from the next music that is chosen.
import {useQueries} from '@tanstack/react-query';
import {useStore} from 'zustand';
import {z} from 'zod';
import {queryClient} from '../query/client';
import {kept, useLast} from '../query/kept';
import {commands as appCommands, inFlight} from './commands';
import type {CommandStore, Wish} from './commands';
import type {HassEntityState} from './hass';
import {UNAVAILABLE} from './hass';
import type {CallOutcome} from './transport';
import {haKeys, serviceResponse, useCatalog} from './transport';

export const HOUSE = 'Huset';

const ID = z.string().regex(/^[\w-]{1,64}$/);
const profileSchema = z.object({
  id: ID,
  home: z.boolean(),
  name: z.string().trim().min(1).max(256).catch('?'),
  picture: z.url({protocol: /^https$/}).max(2048).nullable().catch(null),
  // needs_phone: the speaker has no login of theirs yet; needs_login: Home Assistant's own login has ended;
  // needs_update: the speaker's software cannot change login.
  state: z.enum(['ready', 'needs_phone', 'needs_login', 'needs_update']),
});
const profilesSchema = z.object({
  home: ID,
  chosen: ID,
  playing: z.union([ID, z.null()]),
  phase: z.enum(['ready', 'switching', 'next_start', 'failed']),
  profiles: z.array(profileSchema).min(1).max(16),
});

export interface Profile extends z.infer<typeof profileSchema> {
  /** Its place among the family's own profiles (its colour). */
  order: number;
}

export interface Profiles {
  profiles: Profile[];
  chosen: Profile;
  /** Whose login the speaker has; null: a guest's, or not known. Never guessed. */
  playing: Profile | null;
  phase: z.infer<typeof profilesSchema>['phase'];
}

function parse(raw: unknown): Profiles | null {
  const {data} = profilesSchema.safeParse(raw);
  if (!data) return null;
  let order = 0;
  const profiles = data.profiles.map((row): Profile => {
    const home = row.id === data.home;
    return {...row, home, name: home ? HOUSE : row.name, order: home ? 0 : order++};
  });
  const chosen = profiles.find(row => row.id === data.chosen);
  if (!chosen || !profiles.some(row => row.home)) return null;
  return {profiles, chosen, playing: profiles.find(row => row.id === data.playing) ?? null, phase: data.phase};
}

// The cache keeps the attribute's identity until it changes, so each version is read once.
const parsed = new WeakMap<object, Profiles | null>();
export function profilesOf(entity: HassEntityState | null | undefined): Profiles | null {
  const raw = entity?.attributes.podconnect_profiles;
  if (typeof raw !== 'object' || raw === null) return null;
  const known = parsed.get(raw);
  if (known !== undefined) return known;
  const value = parse(raw);
  parsed.set(raw, value);
  return value;
}

interface Seen {
  // The player that said it: a choice is confirmed on the same one.
  entityId: string;
  profiles: Profiles | null;
}

// Every room player says the same. While none of them answers (Home Assistant or PodConnect restarts) what they said
// last stands; a PodConnect room that answers without the attribute ends it, never a television or another player.
function seenIn(entities: readonly (HassEntityState | null | undefined)[]): Seen | undefined {
  const answering = entities.filter(entity => !!entity && !UNAVAILABLE.has(entity.state) &&
    'podconnect_source' in entity.attributes);
  const entity = answering.find(row => profilesOf(row)) ?? answering[0];
  return entity ? {entityId: entity.entity_id, profiles: profilesOf(entity)} : undefined;
}

const KEPT = 'profiles';
const never = () => Promise.reject(new Error('pushed by the HA transport'));

function useSeen(): Seen | undefined {
  const catalog = useCatalog();
  const players = [...catalog.rooms.flatMap(room => room.players), ...catalog.unplaced.players];
  const seen = useQueries({
    queries: players.map(entityId => ({queryKey: haKeys.entity(entityId), queryFn: never, enabled: false})),
    combine: results => seenIn(results.map(result => result.data as HassEntityState | null | undefined)),
  });
  return useLast(KEPT, seen);
}

/** Whose lists are read, as a part of their query key: '' is the household's own (as it has always been). */
export function useProfileAccount(): string {
  const chosen = useSeen()?.profiles?.chosen;
  return chosen && !chosen.home ? chosen.id : '';
}

/** The same outside a component, or null where there is no choice to make. */
export function chosenAccount(): string | null {
  const chosen = (kept(queryClient, KEPT) as Seen | undefined)?.profiles?.chosen;
  return chosen ? chosen.home ? '' : chosen.id : null;
}

// ---- The choice --------------------------------------------------------------------------------------------------

export const PROFILE_KEY = 'music:profile';
// PodConnect answers when the outcome is known: at most 30 s.
export const PROFILE_WAIT_MS = 35_000;

export const PROFILE_REASONS = ['needs_phone', 'needs_login', 'needs_update', 'timeout', 'talk_in_progress',
  'superseded', 'failed', 'unknown'] as const;
const answerSchema = z.looseObject({
  ok: z.boolean(),
  reason: z.enum(PROFILE_REASONS).nullable().catch('failed'),
});

export function chooseProfile(id: string, entityId: string, store: CommandStore = appCommands): number {
  const call = async (): Promise<CallOutcome> => {
    const result = await serviceResponse({domain: 'podvoice', service: 'music_choose_profile',
      data: {profile_id: id}, returnResponse: true}, answerSchema, store.source);
    if (!result.ok) return result;
    if (result.value.ok) return {ok: true, response: result.value};
    const reason = result.value.reason ?? 'failed';
    return {ok: false, outcome: reason === 'unknown' ? 'unknown' : 'rejected', reason};
  };
  return store.send({
    key: PROFILE_KEY,
    entityId,
    value: id,
    confirm: entity => {
      const now = profilesOf(entity);
      return now?.chosen.id === id && (now.phase === 'ready' || now.phase === 'next_start');
    },
    call,
    timeoutMs: PROFILE_WAIT_MS,
    // Nobody waits half a minute for a login: a failure is told when somebody is at Find musik again.
    stands: true,
  });
}

export interface ProfileView extends Profiles {
  entityId: string;
  /** The choice on its way, or the one that failed (until its notice ends). */
  wish: Wish | undefined;
  /** The choice on its way: whom it is for. */
  switching: Profile | null;
}

/** Everything the wall shows about profiles; null: there is nothing to choose between, and nothing is shown. */
export function useProfile(): ProfileView | null {
  const seen = useSeen();
  const wish = useStore(appCommands.store, state => state.wishes[PROFILE_KEY]);
  const now = seen?.profiles;
  // A speaker that cannot change login yet: the wall is as it was before profiles.
  if (!now?.profiles.some(row => !row.home && row.state !== 'needs_update')) return null;
  const switching = inFlight(wish) ? now.profiles.find(row => row.id === wish.value) ?? null : null;
  return {...now, entityId: seen?.entityId ?? '', wish, switching, chosen: switching ?? now.chosen};
}

// ---- In words ----------------------------------------------------------------------------------------------------

/** »Noras«, »Mads'«. */
export const genitive = (name: string) => /[sxz]$/i.test(name) ? `${name}'` : `${name}s`;

/** The borrowed profile this room's music plays on, or null: the household's own, radio, a guest, or not known. */
export function useSoundProfile(entity: HassEntityState | null): Profile | null {
  const now = useProfile();
  if (entity?.attributes.podconnect_source !== 'spotify' || !now?.playing || now.playing.home) return null;
  return UNAVAILABLE.has(entity.state) ? null : now.playing;
}

/** Whose Spotify a tap on this speaker goes to right now, or undefined where there is nothing to choose between. */
export function chosenAt(entity: HassEntityState | null, store: CommandStore = appCommands): string | undefined {
  const wish = store.store.getState().wishes[PROFILE_KEY];
  const chosen = profilesOf(entity)?.chosen.id;
  return chosen && inFlight(wish) ? String(wish.value) : chosen;
}

/** The chosen profile when it is borrowed: whose lists they are. For a start on its way: the one it was tapped for,
 * whoever is chosen since. What goes on with the music that is there (a queue row, an interrupted song) stays with
 * the one who plays it. */
export function useStartProfile(start?: {source: string; resumeId?: string; profile?: string} | null): Profile | null {
  const now = useProfile();
  const whose = !start ? now?.chosen : start.resumeId || start.source === 'queue' ? now?.playing
    : now?.profiles.find(row => row.id === start.profile);
  return whose && !whose.home ? whose : null;
}

export const spotifyOf = (profile: Profile | null) => profile ? `${genitive(profile.name)} Spotify` : '';

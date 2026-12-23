// Whose Spotify the wall uses. PodConnect owns it and says so on every room player, in one attribute
// (podconnect_profiles): the Spotify accounts, one of them Standard (`home`) and the others guests, the chosen one
// (whose lists, search and next start) and the one the speaker is logged in as (whose music sounds). PodConnect goes
// back to Standard by itself. This hook is the one reader; no screen works anything out, and nothing is kept in the browser.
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
import {haKeys, serviceResponse, useCatalog, useEntity} from './transport';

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
  // While the phase is »failed«: why.
  reason: z.string().max(64).nullable().catch(null),
  profiles: z.array(profileSchema).min(1).max(16),
});

export interface Profile extends z.infer<typeof profileSchema> {
  /** Its place among the accounts (its colour), the same whoever is Standard. */
  order: number;
}

export interface Profiles {
  profiles: Profile[];
  /** The first account, which has the speakers: lists and searches without a name on them are its. Often Standard,
   * but the family can choose another. */
  owner: string;
  /** The one the wall goes back to by itself (`home` on a profile). */
  standard: Profile;
  chosen: Profile;
  /** Whose login the speaker has; null: a guest's, or not known. Never guessed. */
  playing: Profile | null;
  phase: z.infer<typeof profilesSchema>['phase'];
  reason: string | null;
}

function parse(raw: unknown): Profiles | null {
  const {data} = profilesSchema.safeParse(raw);
  if (!data) return null;
  const ids = data.profiles.map(row => row.id).sort();
  const profiles = data.profiles.map((row): Profile => ({...row, order: ids.indexOf(row.id)}));
  const chosen = profiles.find(row => row.id === data.chosen);
  const [standard, another] = profiles.filter(row => row.home);
  if (!chosen || !standard || another) return null;
  return {profiles, owner: data.home, standard, chosen, playing: profiles.find(row => row.id === data.playing) ?? null,
    phase: data.phase, reason: data.phase === 'failed' ? data.reason : null};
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

const accountIn = (now: Profiles) => now.chosen.id === now.owner ? '' : now.chosen.id;

/** Whose lists are read, as a part of their query key: '' is the account PodVoice reads when it is told nothing. */
export function useProfileAccount(): string {
  const now = useSeen()?.profiles;
  return now ? accountIn(now) : '';
}

/** The same outside a component, or null where there is no choice to make. */
export function chosenAccount(): string | null {
  const now = (kept(queryClient, KEPT) as Seen | undefined)?.profiles;
  return now ? accountIn(now) : null;
}

// ---- The choice --------------------------------------------------------------------------------------------------

export const PROFILE_KEY = 'music:profile';
export const STANDARD_KEY = 'music:standard';
// PodConnect answers when the outcome is known: at most 30 s.
export const PROFILE_WAIT_MS = 35_000;

export const PROFILE_REASONS = ['needs_phone', 'needs_login', 'needs_update', 'timeout', 'talk_in_progress',
  'superseded', 'failed', 'unknown'] as const;
const answerSchema = z.looseObject({
  ok: z.boolean(),
  reason: z.enum(PROFILE_REASONS).nullable().catch('failed'),
});

function choose(key: string, service: string, id: string, entityId: string, store: CommandStore,
  happened: (now: Profiles) => boolean): number {
  const call = async (): Promise<CallOutcome> => {
    const result = await serviceResponse({domain: 'podvoice', service,
      data: {profile_id: id}, returnResponse: true}, answerSchema, store.source);
    if (!result.ok) return result;
    if (result.value.ok) return {ok: true, response: result.value};
    const reason = result.value.reason ?? 'failed';
    return {ok: false, outcome: reason === 'unknown' ? 'unknown' : 'rejected', reason};
  };
  return store.send({
    key,
    entityId,
    value: id,
    confirm: entity => {
      const now = profilesOf(entity);
      return !!now && happened(now);
    },
    call,
    timeoutMs: PROFILE_WAIT_MS,
    // Nobody waits half a minute for a login: a failure is told when somebody is at Find musik again.
    stands: true,
  });
}

/** Whose Spotify the next music comes from. */
export const chooseProfile = (id: string, entityId: string, store: CommandStore = appCommands) =>
  choose(PROFILE_KEY, 'music_choose_profile', id, entityId, store,
    now => now.chosen.id === id && (now.phase === 'ready' || now.phase === 'next_start'));

/** The account the wall goes back to by itself. A guest who is chosen stays; the music that plays is never touched. */
export const chooseStandard = (id: string, entityId: string, store: CommandStore = appCommands) =>
  choose(STANDARD_KEY, 'music_choose_standard', id, entityId, store, now => now.standard.id === id);

export interface ProfileView extends Profiles {
  entityId: string;
  /** The choice on its way, or the one that failed (until its notice ends). */
  wish: Wish | undefined;
  /** The choice on its way: whom it is for. */
  switching: Profile | null;
  /** The same for a new Standard. */
  standardWish: Wish | undefined;
}

/** Everything the wall shows about profiles; null: there is nothing to choose between, and nothing is shown. */
export function useProfile(): ProfileView | null {
  const seen = useSeen();
  const wish = useStore(appCommands.store, state => state.wishes[PROFILE_KEY]);
  const standardWish = useStore(appCommands.store, state => state.wishes[STANDARD_KEY]);
  const now = seen?.profiles;
  // A speaker that cannot change login yet: the wall is as it was before profiles.
  if (!now?.profiles.some(row => !row.home && row.state !== 'needs_update')) return null;
  const switching = inFlight(wish) ? now.profiles.find(row => row.id === wish.value) ?? null : null;
  return {...now, entityId: seen?.entityId ?? '', wish, switching, standardWish,
    chosen: switching ?? now.chosen};
}

// ---- In words ----------------------------------------------------------------------------------------------------

/** »Noras«, »Jens'«. */
export const genitive = (name: string) => /[sxz]$/i.test(name) ? `${name}'` : `${name}s`;

/** The guest account this room's music plays on, or null: Standard, radio, a stranger's, or not known. */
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

const GAVE_WAY = new Set(['profile_plays_elsewhere', 'profile_unconfirmed']);

/** PodConnect plays a start on Standard when the one it was for hears music elsewhere, or that could not be seen.
 * Why, as PodConnect names it, or null: it plays on the profile it was for. */
export function gaveWay(entity: HassEntityState | null, asked: string | null | undefined): string | null {
  const now = profilesOf(entity);
  return asked && now?.playing && now.playing.id !== asked && now.reason && GAVE_WAY.has(now.reason)
    ? now.reason : null;
}

/** The chosen account when it is a guest: whose lists they are. For a start on its way: the one it was tapped for,
 * whoever is chosen since. What goes on with the music that is there (a queue row, an interrupted song) stays with
 * the one who plays it. */
export function useStartProfile(
  start?: {to: string; source: string; resumeId?: string; profile?: string} | null): Profile | null {
  const now = useProfile();
  const entity = useEntity(start?.to ?? null);
  const whose = !start ? now?.chosen
    : start.resumeId || start.source === 'queue' || gaveWay(entity, start.profile) ? now?.playing
    : now?.profiles.find(row => row.id === start.profile);
  return whose && !whose.home ? whose : null;
}

export const spotifyOf = (profile: Profile | null) => profile ? `${genitive(profile.name)} Spotify` : '';

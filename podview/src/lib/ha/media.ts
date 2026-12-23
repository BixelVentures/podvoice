// A PodConnect media_player as the player shows it, and its commands (media_player.* on that entity). The status
// is the speaker's own: what HA reports for the entity, nothing derived from the page.
import type {HassEntityState} from './hass';
import {UNAVAILABLE} from './hass';
import type {CommandStore, Tap, Wish} from './commands';
import {commands as appCommands, inFlight} from './commands';
import {create} from 'zustand';
import {callService, transport as appTransport} from './transport';
import type {HaTransport} from './transport';

// HA's MediaPlayerEntityFeature bits.
export const FEATURE = {pause: 1, seek: 2, volumeSet: 4, volumeMute: 8, previous: 16, next: 32, play: 16384} as const;

export type PlayState = 'playing' | 'paused' | 'idle' | 'off' | 'on' | 'buffering' | 'standby' | 'unavailable';

export interface PlayerModel {
  entityId: string;
  name: string;
  state: PlayState;
  available: boolean;
  title: string;
  artist: string;
  album: string;
  artwork: string | null;
  volume: number | null;
  // HA's is_volume_muted, when the speaker reports one.
  muted: boolean | null;
  can: {play: boolean; pause: boolean; next: boolean; previous: boolean; volume: boolean; mute: boolean;
    seek: boolean};
}

const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.slice(0, max) : '');
const STATES: readonly string[] = ['playing', 'paused', 'idle', 'off', 'on', 'buffering', 'standby'];

export function playerModel(entity: HassEntityState): PlayerModel {
  const a = entity.attributes;
  const features = typeof a.supported_features === 'number' ? a.supported_features : 0;
  const available = !UNAVAILABLE.has(entity.state);
  const volume = typeof a.volume_level === 'number' && a.volume_level >= 0 && a.volume_level <= 1 ? a.volume_level : null;
  const picture = text(a.entity_picture, 2000);
  return {
    entityId: entity.entity_id,
    name: text(a.friendly_name, 120) || entity.entity_id,
    state: (STATES.includes(entity.state) ? entity.state : 'unavailable') as PlayState,
    available,
    title: text(a.media_title),
    artist: text(a.media_artist),
    album: text(a.media_album_name),
    // HA's own proxy path (same origin as the panel) or an absolute URL from the integration.
    artwork: /^(?:\/api\/|https:\/\/)/.test(picture) ? picture : null,
    volume,
    muted: typeof a.is_volume_muted === 'boolean' ? a.is_volume_muted : null,
    can: {
      play: available && (features & FEATURE.play) !== 0,
      pause: available && (features & FEATURE.pause) !== 0,
      next: available && (features & FEATURE.next) !== 0,
      previous: available && (features & FEATURE.previous) !== 0,
      volume: available && (features & FEATURE.volumeSet) !== 0 && volume !== null,
      mute: available && (features & FEATURE.volumeMute) !== 0,
      seek: available && (features & FEATURE.seek) !== 0,
    },
  };
}

// The player a room shows: the one playing, else one paused, else the first that is available, else the first.
export function roomPlayer(players: (HassEntityState | null)[]): HassEntityState | null {
  const known = players.filter((p): p is HassEntityState => !!p);
  return (
    known.find(p => p.state === 'playing') ??
    known.find(p => p.state === 'paused') ??
    known.find(p => !UNAVAILABLE.has(p.state)) ??
    known[0] ??
    null
  );
}

// The key offers Pause even while PodConnect is connecting. Only a playing report confirms playback.
export const ENGINE_PLAYING: ReadonlySet<string> = new Set(['playing', 'buffering']);
export const enginePlaying = (state: string | null | undefined) => ENGINE_PLAYING.has(state ?? '');

// PodConnect Control's command revision for the room (podconnect_revision): it grows for every read of the speaker
// that began after a command Speakers answered, and a read already on its way keeps the old count.
export function revisionOf(entity: HassEntityState | null): number | null {
  const revision = entity?.attributes.podconnect_revision;
  return typeof revision === 'number' && Number.isFinite(revision) ? revision : null;
}

// When the engine observed the play state (media_position_updated_at, else HA's last_updated), on HA's clock.
function observedAt(entity: HassEntityState | null): number | null {
  const at = entity?.attributes.media_position_updated_at;
  const parsed = Date.parse(typeof at === 'string' ? at : entity?.last_updated ?? '');
  return Number.isFinite(parsed) ? parsed : null;
}

// Whether the speaker produced this state after the tap. With PodConnect's revision: a higher count than the page saw
// at the tap, so no clock is compared (the wall iPad's clock and HA's are not the same clock). Without it (an older
// Control, or another integration): observed at or after the tap.
export function producedAfter(entity: HassEntityState | null, tap: Tap): boolean {
  const revision = revisionOf(entity);
  if (revision !== null) {
    const before = revisionOf(tap.entity);
    return before === null || revision > before;
  }
  const at = observedAt(entity);
  return at === null || at >= tap.at;
}

// The play state a tap wished, while it stands (sent, awaiting the engine, or held against older reports).
export function wishedPlay(wish: Wish | undefined): string | null {
  const standing = wish?.phase === 'sending' || wish?.phase === 'awaiting' || wish?.phase === 'held';
  return standing ? (wish.value as string) : null;
}

export const playKey = (entityId: string) => `${entityId}:play`;
export const skipKey = (entityId: string) => `${entityId}:skip`;
export const volumeKey = (entityId: string) => `${entityId}:volume`;
export const muteKey = (entityId: string) => `${entityId}:mute`;
// A queue row's jump (podconnect.ts playQueueItem). Next, previous and pause in the room take its place.
// »Start something« is one wish for the home (podconnect.ts musicCommands.start).
export const START_KEY = 'music:start';
export const queueKeyOf = (entityId: string) => `${entityId}:queue`;
export const seekKey = (entityId: string) => `${entityId}:seek`;

// The level a speaker had when it was muted from here, per player: unmuting brings it back. A speaker HA can mute
// (VOLUME_MUTE) keeps its own level; one that cannot (PodConnect's rooms) is muted as volume 0 and the level before
// it is remembered here (A-Player, comment 1117fa77: »the level is remembered«), also across a reload of the page
// (localStorage), but not for so long that yesterday's party level comes back.
export const MUTED_LEVELS_KEY = 'podview-panel:muted-levels';
export const MUTED_LEVEL_MS = 12 * 60 * 60_000;
export const DEFAULT_UNMUTE_LEVEL = 0.3;

function mutedLevels(): Record<string, {level: number; at: number}> {
  try {
    const saved: unknown = JSON.parse(storage()?.getItem(MUTED_LEVELS_KEY) ?? 'null');
    return Object.fromEntries(Object.entries(saved && typeof saved === 'object' ? saved : {})
      .filter((entry): entry is [string, {level: number; at: number}] => {
        const item = entry[1] as {level?: unknown; at?: unknown} | null;
        return typeof item?.level === 'number' && item.level > 0 && item.level <= 1 && typeof item.at === 'number' &&
          Math.abs(Date.now() - item.at) < MUTED_LEVEL_MS;
      }));
  } catch {
    return {};
  }
}

function rememberLevel(entityId: string, level: number) {
  try {
    storage()?.setItem(MUTED_LEVELS_KEY,
      JSON.stringify({...mutedLevels(), [entityId]: {level, at: Date.now()}}));
  } catch {
    // Full or blocked storage: unmuting uses the ordinary level.
  }
}

/** Whether nothing is heard: the speaker says it is muted, or its level is 0, whoever turned it down. */
export function isMuted(model: PlayerModel | null): boolean {
  return model?.muted === true || model?.volume === 0;
}

// A transient empty room or a metadata refresh is not proof of a skip.
function changedTrack(before: HassEntityState | null, after: HassEntityState | null): boolean {
  if (!after || !['playing', 'paused', 'buffering'].includes(after.state)) return false;
  const from = before?.attributes;
  const to = after.attributes;
  if (from?.media_content_id && to.media_content_id) return from.media_content_id !== to.media_content_id;
  if (!to.media_title) return false;
  if (from?.media_title !== to.media_title) return true;
  return !!from.media_artist && !!to.media_artist && from.media_artist !== to.media_artist;
}

// HA's default volume step (MediaPlayerEntity.volume_step) when the speaker does not report its own.
const DEFAULT_VOLUME_STEP = 0.02;

export function volumeTolerance(entity: HassEntityState | null): number {
  const step = entity?.attributes.volume_step;
  const known = typeof step === 'number' && step > 0 && step <= 0.5 ? step : DEFAULT_VOLUME_STEP;
  return known / 2 + 0.001;
}

export function mediaCommands(store: CommandStore = appCommands) {
  const api = {
    // Every tap is one action (toggle is not idempotent); the wish is what the tap asked for.
    playPause(entityId: string, wantPlaying: boolean) {
      const wish = wantPlaying ? 'playing' : 'paused';
      const started = store.store.getState().wishes[START_KEY];
      if (!wantPlaying && started?.entityId === entityId && inFlight(started)) {
        // »Pause« while a song is on its way means that song, from whichever player it is pressed: PodConnect takes the
        // start back, or pauses it once when it begins (room_player.py). The room may be silent already, so its answer
        // is the proof.
        store.send({
          key: playKey(entityId),
          replaces: [queueKeyOf(entityId)],
          entityId,
          value: wish,
          confirm: entity => !enginePlaying(entity?.state),
          call: async () => {
            const answer = await callService({domain: 'media_player', service: 'media_pause', entityId}, store.source);
            if (answer.ok) store.withdraw(START_KEY, started.seq);
            return answer;
          },
        });
        return;
      }
      store.send({
        key: playKey(entityId),
        entityId,
        // The player shows the speaker's answer (commands.ts WishRequest.visible).
        visible: true,
        value: wish,
        ...(wantPlaying ? {} : {replaces: [queueKeyOf(entityId)]}),
        confirm: entity => entity?.state === wish,
        observed: () => store.source.read(entityId),
        // Connecting is still in progress. It neither confirms Play nor starts the contradiction timer.
        producedAfter: (entity, tap) => (!wantPlaying || entity?.state !== 'buffering') && producedAfter(entity, tap),
        call: () => callService({
          domain: 'media_player', service: wantPlaying ? 'media_play' : 'media_pause', entityId,
        }, store.source),
      });
    },
    // Proof is a track other than the one shown at the tap: the new track the player shows is the answer, also while
    // the call is still on its way (PodConnect answers a skip only after its own admission and read, often after the
    // track has changed). No answer in time is never told; HA's refusal is.
    skip(entityId: string, direction: 'next' | 'previous') {
      const before = store.source.read(entityId);
      store.send({
        key: skipKey(entityId),
        entityId,
        visible: true,
        value: direction,
        replaces: [queueKeyOf(entityId)],
        confirm: entity => changedTrack(before, entity),
        call: () =>
          callService({
            domain: 'media_player',
            service: direction === 'next' ? 'media_next_track' : 'media_previous_track',
            entityId,
          }, store.source),
      });
    },
    // Absolute: the latest wish wins; an earlier call's answer no longer counts. A speaker reports its volume in its
    // own steps (volume_step, e.g. 1/16): anything within half a step of the wish is the wish.
    // A cap on a room's volume belongs in PodConnect (BixelVentures/podconnect), which owns the speakers, for every
    // caller; the panel only shows the speaker's answer. Never create one in the page.
    volume(entityId: string, level: number) {
      const value = Math.round(Math.min(1, Math.max(0, level)) * 100) / 100;
      const speaker = store.source.read(entityId);
      const tolerance = volumeTolerance(speaker);
      store.send({
        key: volumeKey(entityId),
        // Speakers allows up to 8 s for the HomePod to be ready, and Control has a 10 s budget: right after a song
        // change too, when this page still shows the old song playing. Other players keep the normal timeout.
        ...(revisionOf(speaker) !== null ? {timeoutMs: 10_000} : {}),
        entityId,
        visible: true,
        value,
        confirm: entity => {
          const seen = entity?.attributes.volume_level;
          return typeof seen === 'number' && Math.abs(seen - value) <= tolerance;
        },
        observed: () => store.source.read(entityId),
        call: () => callService({domain: 'media_player', service: 'volume_set', entityId, data: {volume_level: value}}, store.source),
      });
    },
    // The timeline (A5): one seek on release; HA's next position (within a couple of seconds of the wish) confirms it.
    seek(entityId: string, seconds: number) {
      const at = Math.max(0, Math.round(seconds));
      store.send({
        key: seekKey(entityId),
        entityId,
        visible: true,
        value: at,
        confirm: entity => {
          const seen = entity?.attributes.media_position;
          return typeof seen === 'number' && Math.abs(seen - at) <= 3;
        },
        call: () => callService({domain: 'media_player', service: 'media_seek', entityId,
          data: {seek_position: at}}, store.source),
      });
    },
    // The speaker key: media_player.volume_mute where HA can mute the speaker, else volume 0 and back to the level
    // it had (remembered per player). One tap, one action; the speaker's next state confirms it.
    mute(entityId: string, mute: boolean) {
      const entity = store.source.read(entityId);
      const model = entity ? playerModel(entity) : null;
      // A speaker that is only turned down to 0 is not muted: its level brings the sound back.
      if (model?.can.mute && (mute || model.volume !== 0 || model.muted === true)) {
        store.send({
          key: muteKey(entityId),
          entityId,
          visible: true,
          value: mute,
          confirm: seen => seen?.attributes.is_volume_muted === mute,
          observed: () => store.source.read(entityId),
          call: () => callService({domain: 'media_player', service: 'volume_mute', entityId,
            data: {is_volume_muted: mute}}, store.source),
        });
        return;
      }
      if (mute) {
        if (model?.volume) rememberLevel(entityId, model.volume);
        api.volume(entityId, 0);
        return;
      }
      api.volume(entityId, mutedLevels()[entityId]?.level ?? DEFAULT_UNMUTE_LEVEL);
    },
  };
  return api;
}

export const media = mediaCommands();

// The last track HA reported per player (2.1.33's last-known rule): while HA briefly has no state for a player (a
// restart, the page waking), the player shows what last played there, marked as last known, never as current.
// HA tears a hidden panel's iframe down after five minutes, so the page cold-starts often: these few models are the
// one thing kept across that (localStorage, per player, only when the track changes).
export const lastKnownPlayers = create<{models: Record<string, PlayerModel | undefined>}>(() => ({models: {}}));

export const LAST_KNOWN_KEY = 'podview-panel:last-known-players';

function storage(): Storage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function restore() {
  try {
    const saved: unknown = JSON.parse(storage()?.getItem(LAST_KNOWN_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return;
    const models: Record<string, PlayerModel> = {};
    for (const [entityId, model] of Object.entries(saved as Record<string, unknown>).slice(0, 32)) {
      const item = model as Partial<PlayerModel> | null;
      if (item && typeof item.title === 'string' && typeof item.name === 'string' && item.entityId === entityId)
        models[entityId] = item as PlayerModel;
    }
    lastKnownPlayers.setState(state => ({models: {...models, ...state.models}}));
  } catch {
    // Nothing kept, or unreadable: the page starts without last known tracks.
  }
}

const sameTrack = (a: PlayerModel | undefined, b: PlayerModel) =>
  a?.title === b.title && a.artist === b.artist && a.artwork === b.artwork && a.name === b.name;

export function installLastKnown(source: HaTransport = appTransport): () => void {
  restore();
  return source.onEntity((entity, entityId) => {
    if (!entityId.startsWith('media_player.') || !entity) return;
    const model = playerModel(entity);
    if (!model.available || !model.title) return;
    // Only a new track (or player name) is a change: a position or volume update writes nothing.
    if (sameTrack(lastKnownPlayers.getState().models[entityId], model)) return;
    lastKnownPlayers.setState(state => ({models: {...state.models, [entityId]: model}}));
    try {
      storage()?.setItem(LAST_KNOWN_KEY, JSON.stringify(lastKnownPlayers.getState().models));
    } catch {
      // Full or blocked storage: the page simply keeps them in memory.
    }
  });
}

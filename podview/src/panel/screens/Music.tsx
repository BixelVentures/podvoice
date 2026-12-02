// The room's music player: a PodConnect media_player in the room (HA area). Status is the speaker's own state as HA
// reports it; play/pause, next, previous, volume and mute are media_player.* on that entity. A tap shows its wish at
// once and never locks the controls; the speaker's state is the answer (commands.ts `visible`): only HA's refusal is
// told, never an unknown outcome.
// While HA briefly has no state for the player (a restart, a resync) the last known track stays, marked as such.
// Another Spotify login playing in the room is shown, never controlled (the add-on's rule).
// Afspiller (design canvas Musik-Koe): the room's queue in the column, the player beside it. The room key on the
// player names where the music plays and opens »Afspil på«, one list of speakers (docs/PODVIEW-PARITY.md decision 1;
// the screen's own room is fixed per wall: /podview/<area_id> or the integration's default area).
// A tap on an item (Find musik, the idle player's rows, the queue) shows it in the player at once with a loading mark,
// as the old wall page did (live-music-selection-view.js pendingPlayer): its cover, title and artist, until the
// speaker plays it (then the speaker's own state, the same cover), or until it fails (the previous state again, the
// notice »Kunne ikke starte på …«, and the next start goes to the screen's room's speaker).
import {useEffect, useState} from 'react';
import {create, useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {enginePlaying, isMuted, lastKnownPlayers, media, muteKey, mutedLevels, playerModel, playKey, roomPlayer, seekKey,
  skipKey, volumeKey, wishedPlay} from '../../lib/ha/media';
import type {PlayState} from '../../lib/ha/media';
import {SHELVES, startItemOf, useLibraryShelf, usePicks} from '../../lib/ha/find-music';
import type {FindItem} from '../../lib/ha/find-music';
import {discoveryPeriodLabel} from '../../lib/format/discovery';
import {accountOf, chooseDestination, isActive, ownMusicOf, handoverCover, SELECTED_IDLE_MS, START_KEY, startMusic,
  useSpeakers}
  from '../../lib/ha/podconnect';
import {transport, useCatalog, useEntities, useEntity} from '../../lib/ha/transport';
import {useNow} from '../../lib/hooks/clock';
import {useSpeakerRoomsKnown} from '../../lib/ha/speaker-rooms';
import {useNav} from '../nav';
import {useRoom} from '../room';
import {wishNotice} from '../ui';
import {cx, Player, Sheet, SheetBody, tv} from '../../ui';
import type {IdleRow, PlayerProps} from '../../ui';
import {Queue, useQueueRead} from './music-queue';
import {nameOf, OTHER_ACCOUNT, SpeakerChoice, StartFailed, usePickerContext, useQueuedChoice, useSpeakerRoom, useStartFailure}
  from './music-speakers';
import {radio as radio_} from '../../lib/ha/radio';
import {useRadioNow} from './radio-now';
import type {RadioNow} from './radio-now';

// The kit's neutral (--color-pv-grey): the light behind a player whose source has no artwork.
export const NEUTRAL_TONE = '#8C8A85';

export const STATE_LABEL: Record<PlayState, string> = {
  playing: 'Spiller',
  paused: 'På pause',
  idle: 'Klar',
  off: 'Slukket',
  on: 'Tændt',
  buffering: 'Henter',
  standby: 'Standby',
  unavailable: 'Ikke tilgængelig',
};

export function useShownPlayer(entity: HassEntityState | null, entityId: string) {
  const last = useStore(lastKnownPlayers, state => state.models[entityId]);
  const model = entity ? playerModel(entity) : null;
  if (model?.available) return {model, lastKnown: false};
  if (last) return {model: last, lastKnown: true};
  return {model, lastKnown: false};
}

// A speaker's card look (Radio's station card uses it).
// Compact (the aside) stacks the cover over the track.
export const hero = tv({
  base: [
    'flex min-w-0 flex-col gap-pv-s3 rounded-pv-l bg-pv-surface p-pv-s4 text-pv-ink',
    'shadow-[inset_0_0_0_1px_var(--color-pv-line)]',
  ],
  variants: {
    compact: {true: 'min-h-[200px] items-start justify-center', false: ''},
    offline: {true: 'group-data-[link=offline]/host:opacity-55', false: ''},
  },
});

// Which of the room's players is shown: the chosen one (last tap wins), else the one playing, paused or available.
const usePlayerChoice = create<{byRoom: Record<string, string | undefined>}>(() => ({byRoom: {}}));

// The room's players and the one shown (the full player on Musik, the aside and Ro show the same speaker).
export function useRoomPlayer() {
  const {room} = useRoom();
  const players = room?.players ?? [];
  const states = useEntities(players);
  const chosen = usePlayerChoice(state => (room ? state.byRoom[room.id] : undefined));
  const own = chosen && players.includes(chosen) ? chosen : (roomPlayer(states)?.entity_id ?? players[0] ?? null);
  // The speaker chosen in »Afspil på« is the player's speaker until another is chosen or it has been quiet for
  // SELECTED_IDLE_MS (podconnect.ts); else the wall's own room's speaker.
  const selected = useSpeakers(state => state.nextDestination);
  const current = selected ?? own;
  return {room, players, states, current, own};
}

// The page keeps the room player's queue warm from its start, as it does Robot's: read when the page starts and
// when HA pushes a new track, never polled. The full player's first frame then has the queue, not placeholders (H6).
export function QueuePrefetch() {
  useQueueRead(useShownSpeaker().id);
  return null;
}

// Where a start goes: the speaker chosen in »Afspil på« this session, else the screen's room's speaker (the one the
// player shows). Find musik, its activity results and the idle player's rows all start there.
export function useStartDestination(): string | null {
  const {current} = useRoomPlayer();
  const next = useSpeakers(state => state.nextDestination);
  return next ?? current;
}

// The room key's sheet (docs/PODVIEW-PARITY.md decision 1, the kit Sheet): »Afspil på«, one list of speakers, each
// named by its room (owner, 27 Nov: no rooms to choose here; the screen's room is fixed per wall). A speaker in the
// screen's own room is also the one the player shows (a room with more than one speaker).
function RoomSheet({isOpen, onClose}: {isOpen: boolean; onClose: () => void}) {
  const {room, players, current} = useRoomPlayer();
  return (
    <Sheet id="room-picker" isOpen={isOpen} onClose={onClose} title="Afspil på">
      <SheetBody>
        {current ? <SpeakerChoice from={current} onDone={onClose} onChoose={id => {
          if (room && players.includes(id)) usePlayerChoice.setState(state => ({byRoom: {...state.byRoom, [room.id]: id}}));
        }} /> : null}
      </SheetBody>
    </Sheet>
  );
}

const clock = (seconds: number) =>
  `${String(Math.floor(seconds / 60))}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

// Where the track is: the clock counts on from one anchor (a reported position and when it was true, HA's
// media_position_updated_at), every second on the second of the track, re-synced by each new report. A report that
// only differs from the running clock by report jitter (PodConnect reads the room every 2 s, a little late) keeps the
// anchor: the clock never stalls or steps back by itself. A real jump (a seek, a new track, a pause) is a new anchor.
export const JITTER_S = 3;
export interface Anchor {
  key: string;
  position: number;
  since: number;
  playing: boolean;
}
export function nextAnchor(previous: Anchor | null, report: Anchor, shownAt: number): Anchor {
  if (previous?.key !== report.key) return report;
  // The speaker's report is true at report.since. Where the screen stood then: counting on while both say playing; at
  // a pause or a resume, the count the screen showed when the tap stopped it (shownAt). Within report jitter of the
  // speaker's clock the count goes on from there, so a tap on pause or play never moves the time back or forth. A
  // real jump (a seek, a new song) is the speaker's own anchor.
  const counted = positionAt(previous, previous.playing && report.playing ? report.since : shownAt);
  if (Math.abs(report.position - counted) < JITTER_S) return {...report, position: counted};
  return report;
}
export const positionAt = (anchor: Anchor, now: number) =>
  anchor.position + (anchor.playing ? Math.max(0, now - anchor.since) / 1000 : 0);
// The wait until the shown second changes (a few ms after it, so the floor lands on the new second).
export const nextSecondIn = (position: number) => 1000 - Math.floor((position * 1000) % 1000) + 8;

// The time line is the speaker's clock (HA's media_position rule: the position at media_position_updated_at, counting
// on while the speaker plays). A tap only stops or starts the shown count; the speaker's own report decides where the
// clock is, so pause and play never make the time jump (owner, 30 Nov).
function useProgress(entity: HassEntityState | null, shownPlaying: boolean) {
  const [now, setNow] = useState(() => Date.now());
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const playing = enginePlaying(entity?.state);
  const a = entity?.attributes;
  const duration = typeof a?.media_duration === 'number' && a.media_duration > 0 ? a.media_duration : null;
  const position = typeof a?.media_position === 'number' ? a.media_position : null;
  const parsed = typeof a?.media_position_updated_at === 'string' ? Date.parse(a.media_position_updated_at) : NaN;
  const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
  const key = `${entity?.entity_id ?? ''}|${text(a?.media_content_id)}|${text(a?.media_title)}`;
  const report = position === null ? null
    : {key, position, since: Number.isFinite(parsed) ? parsed : now, playing};
  const reportKey = report ? `${report.key}|${String(report.position)}|${String(report.since)}|${String(playing)}`
    : '';
  const [seen, setSeen] = useState('');
  // The anchor is state derived while rendering (React's »storing information from previous renders«).
  if (report && seen !== reportKey) {
    setSeen(reportKey);
    setAnchor(nextAnchor(anchor, report, now));
  }
  const shown = anchor?.key === key ? anchor : report;
  // While a pause is on its way the count stands still where it is (now is not advanced); once the speaker says it
  // paused, its own position is within jitter of that and nothing moves.
  const at = shown && duration !== null ? Math.max(0, Math.min(duration, positionAt(shown, now))) : null;
  useEffect(() => {
    if (!shownPlaying || !playing || at === null) return;
    const handle = setTimeout(() => {
      setNow(Date.now());
    }, nextSecondIn(at));
    return () => {
      clearTimeout(handle);
    };
  }, [shownPlaying, playing, at]);
  if (duration === null || at === null) return null;
  return {position: clock(at), duration: clock(duration), fraction: at / duration, at, total: duration};
}

// The cover's tone (its average colour), for the light behind it; none when the picture cannot be read.
function useCoverTone(url: string | null) {
  const [tone, setTone] = useState<{url: string; hex: string} | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 8;
        canvas.height = 8;
        const context = canvas.getContext('2d');
        if (!context) return;
        context.drawImage(image, 0, 0, 8, 8);
        const data = context.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if ((data[i + 3] ?? 0) < 128) continue;
          r += data[i] ?? 0;
          g += data[i + 1] ?? 0;
          b += data[i + 2] ?? 0;
          n++;
        }
        if (!n || !live) return;
        const hex = (value: number) => Math.round(value / n).toString(16).padStart(2, '0');
        setTone({url, hex: `#${hex(r)}${hex(g)}${hex(b)}`});
      } catch {
        // A picture from another origin without CORS cannot be read: no light behind it.
      }
    };
    image.src = url;
    return () => {
      live = false;
    };
  }, [url]);
  return tone?.url === url ? tone.hex : null;
}

// Your own music playing in another room (the family's account, not radio): Player-AndetSted / Player-Optaget.
// The family's music playing on another speaker. Only while it plays: a pause there is never offered here, so the
// wall's play key can never resume music in another room (function review 30 Nov §3.2; Frida's room at night).
function useOwnMusicElsewhere(here: string | null): HassEntityState | null {
  const {rooms} = useRoom();
  const ids = rooms.flatMap(item => item.players).filter(id => id !== here);
  const states = useEntities(ids);
  const own = ownMusicOf(states);
  return own?.state === 'playing' ? own : null;
}

// The speaker the player shows: the room's own, or (while nothing plays here) the speaker the family's music plays
// on. Its queue is the one Afspiller shows and the page keeps warm.
function useShownSpeaker(): {id: string | null; name: string} {
  const {room, current} = useRoomPlayer();
  const here = useEntity(current);
  const elsewhere = useOwnMusicElsewhere(current);
  const id = !isActive(here) && elsewhere ? elsewhere.entity_id : current;
  const name = useRoomName(id);
  return {id, name: id === current ? room?.name ?? '' : name};
}

function useRoomName(entityId: string | null): string {
  const {rooms} = useRoom();
  const entity = useEntity(entityId);
  return rooms.find(item => entityId && item.players.includes(entityId))?.name ?? nameOf(entity, entityId ?? '');
}

// The player's controls for one speaker: the transport, volume and the mute key on that entity.
function useControls(entityId: string | null) {
  const entity = useEntity(entityId);
  const {model, lastKnown} = useShownPlayer(entityId ? entity : null, entityId ?? '');
  const play = useStore(commands.store, state => (entityId ? state.wishes[playKey(entityId)] : undefined));
  const skip = useStore(commands.store, state => (entityId ? state.wishes[skipKey(entityId)] : undefined));
  const volume = useStore(commands.store, state => (entityId ? state.wishes[volumeKey(entityId)] : undefined));
  const mute = useStore(commands.store, state => (entityId ? state.wishes[muteKey(entityId)] : undefined));
  const seek = useStore(commands.store, state => (entityId ? state.wishes[seekKey(entityId)] : undefined));
  const remembered = useStore(mutedLevels, state => (entityId ? state.levels[entityId] : undefined));
  const pending = (wish: typeof play) => wish?.phase === 'sending' || wish?.phase === 'awaiting';
  const wished = wishedPlay(play);
  // The engine's own state (as the Spotify app shows it): buffering is the engine playing.
  const playing = enginePlaying(wished ?? model?.state);
  const progress = useProgress(lastKnown ? null : entity, playing);
  const shownVolume = pending(volume) ? (volume?.value as number) : model?.volume ?? null;
  const muted = pending(mute) ? mute?.value === true
    : isMuted(model && shownVolume !== model.volume ? {...model, volume: shownVolume} : model, remembered);
  return {entity, model, lastKnown, play, skip, volume, mute, seek, playing, progress, shownVolume, muted};
}

function transportProps(entityId: string, c: ReturnType<typeof useControls>, live: boolean):
  Partial<PlayerProps> {
  const model = c.model;
  if (!model) return {};
  const seeking = c.seek?.phase === 'sending' || c.seek?.phase === 'awaiting' ? (c.seek.value as number) : null;
  return {
    progress: c.progress,
    seek: model.can.seek && c.progress ? {value: seeking ?? c.progress.at, max: c.progress.total, disabled: !live,
      onCommit: seconds => {
        media.seek(entityId, seconds);
      }} : null,
    playing: c.playing,
    busy: c.play?.phase === 'sending' || c.play?.phase === 'awaiting',
    disabled: !live,
    onToggle: (c.playing ? model.can.pause : model.can.play) ? () => {
      media.playPause(entityId, !c.playing);
    } : null,
    onPrevious: model.can.previous ? () => {
      media.skip(entityId, 'previous');
    } : null,
    onNext: model.can.next ? () => {
      media.skip(entityId, 'next');
    } : null,
    volume: model.can.volume || c.shownVolume !== null ? {
      value: c.shownVolume === null ? null : c.shownVolume * 100,
      disabled: !live || !model.can.volume,
      onCommit: value => {
        media.volume(entityId, value / 100);
      },
      muted: c.muted,
      ...(live && (model.can.mute || model.can.volume) ? {onMute: () => {
        media.mute(entityId, !c.muted);
      }} : {}),
    } : null,
    notice: wishNotice(c.play) || wishNotice(c.skip) || wishNotice(c.volume) || wishNotice(c.mute) ||
      wishNotice(c.seek),
  };
}

// Player-Tom's rows (the »mellemting«, comments 44f38fb3 and 086b3b85; A-Player »idle«): the period's heading
// (discoveryPeriod: before 11 »Godmorgen«, before 17 »Til eftermiddagen«, else »Til aftenen«) over its first AI pick,
// and »Hør igen« (the two latest tracks). The empty player reads them itself with Find musik's own queries (the same
// keys and options: one cache, one call for both), and only while it is shown. Without AI picks (the add-on is
// down or has no AI, as on HA Green) the suggestion row is left out; »Hør igen« and Find musik stand. A tap starts it
// where the next start goes (Afspil på), as on Find musik, and the last tap wins; the AI never plays by itself.
function useIdleRows(destination: string | null, shown: boolean): {label: string; rows: IdleRow[]}[] {
  const {weather} = useCatalog();
  const now = useNow();
  const recent = useLibraryShelf(SHELVES[1], shown);
  const picks = usePicks(shown, weather[0] ?? null);
  const start = useStore(commands.store, state => state.wishes[START_KEY]);
  const starting = start?.phase === 'sending' || start?.phase === 'awaiting' ? (start.value as string) : null;
  const shelf = picks.data?.shelves.find(item => item.id === 'ai_daypart')
    ?? picks.data?.shelves.find(item => item.id === 'ai_moment');
  const row = (item: FindItem, sub: string): IdleRow => ({
    title: item.name, sub, cover: item.artwork, label: `Afspil ${item.name}`, busy: starting === item.uri,
    onPress: () => {
      startMusic(destination, startItemOf(item), 'idle');
    },
  });
  return [
    {label: discoveryPeriodLabel(now), rows: shelf?.items.slice(0, 1).map(item => row(item, item.kind === 'track'
      ? item.byline ?? '' : 'Spotify-playliste')) ?? []},
    {label: 'Hør igen', rows: (recent.data?.items ?? []).slice(0, 2).map(item => row(item, item.byline ?? ''))},
  ];
}

// The radio plays on this speaker (Speakers says so, the stop not yet asked).
function radioPlaysHere(now: RadioNow, entityId: string): boolean {
  return now.phase === 'spiller' && !now.stopping && now.current?.entity_id === entityId;
}

// The room's player column (A-Player): the room key on top, then the room's speaker as the player shows it. Its modes
// come from PodConnect's own facts on the room players (podconnect_account, podconnect_source):
// - mine: the room's speaker plays the family's music (or is paused there);
// - radio: it plays a station;
// - other: another Spotify login plays here (shown, never controlled; Player-AndenKonto);
// - nothing plays here while the family's music plays on another speaker (chosen in »Afspil på«): the player simply
//   shows that speaker's playback, its controls and its name on the room key. Music moves between speakers only
//   through »Afspil på« (lead decision 30 Nov: no »Flyt til <rum>« in the player);
// - idle and offline.
export function RoomPlayer() {
  const {room, current} = useRoomPlayer();
  const roomsKnown = useSpeakerRoomsKnown();
  const [open, setOpen] = useState(false);
  const push = useNav(state => state.push);
  const here = useControls(current);
  const elsewhereEntity = useOwnMusicElsewhere(current);
  const elsewhereId = elsewhereEntity?.entity_id ?? null;
  const away = useControls(elsewhereId);
  const elsewhereRoom = useRoomName(elsewhereId);
  const next = useSpeakers(state => state.nextDestination);
  // A tap's item on its way (shown at once), and a start that failed (its notice).
  const pendingStart = useSpeakers(state => state.pending);
  const handover = useSpeakers(state => state.handover);
  const pendingRoom = useSpeakerRoom(pendingStart?.to ?? null);
  const target = useControls(pendingStart?.to ?? null);
  const failure = useStartFailure();
  const failed = failure ? {notice: <StartFailed />} : {};
  // A speaker choice queued during a warm-up or a start is made here: the player column is always mounted.
  useQueuedChoice(usePickerContext(current));
  const {entity, model, lastKnown} = here;
  // The tapped cover stays through the hand-over (the same art, no second picture fading in).
  const cover = handoverCover(handover, entity, model?.artwork ?? null);
  const awayCover = handoverCover(handover, elsewhereEntity, away.model?.artwork ?? null);
  // The radio as Speakers reports it (radio-now.ts): the station's name and logo, starting or live, and its stop.
  const radioNow = useRadioNow();
  // Radio plays here (the speaker says so), or a start is on its way to this speaker. After a stop the station that
  // played here stays in the player (Stoppet) while nothing else plays here.
  const idleHere = !isActive(entity) && !lastKnown;
  const radio = entity?.attributes.podconnect_source === 'radio' ||
    (radioNow.phase === 'starter' && radioNow.destination?.entity_id === current) ||
    (radioNow.phase === 'stoppet' && radioNow.stoppedOn === current && idleHere);
  // One rule for every source (owner, 2 Dec): the light behind the player is the colour of the artwork it shows (the
  // tapped item's cover, the track's cover, the station's logo); a source without artwork has the kit's neutral.
  const artwork = pendingStart ? pendingStart.artwork : radio ? radioNow.station?.logo ?? null
    : model?.title ? cover : awayCover;
  const coverTone = useCoverTone(artwork);
  const tone = artwork ? coverTone : NEUTRAL_TONE;
  // The key names the player's speaker: the wall's room, or the room of the speaker chosen in »Afspil på«.
  const nextRoom = useSpeakerRoom(next);
  const nextEntity = useEntity(next);
  const here_ = next ? nextRoom ?? nameOf(nextEntity, next) : room?.name ?? null;
  // The family's music playing on another speaker, shown because nothing plays here, becomes the player's speaker: a
  // pause there keeps it for the 10 minutes like any chosen speaker (owner, 30 Nov: a pause reset the player at once).
  useEffect(() => {
    if (roomsKnown && current && !next && elsewhereId && !isActive(here.entity)) chooseDestination(elsewhereId);
  }, [roomsKnown, current, next, elsewhereId, here.entity]);
  // A chosen speaker that has been quiet (nothing playing) for SELECTED_IDLE_MS gives the player back to the wall's
  // own room (owner rule 6, 13 Nov: a paused or stopped source keeps the player for 10 min).
  const selectedPlaying = next ? here.entity?.state === 'playing' || here.entity?.state === 'buffering' : true;
  useEffect(() => {
    if (!next || selectedPlaying) return;
    const timer = setTimeout(() => {
      if (useSpeakers.getState().nextDestination === next) chooseDestination(null);
    }, SELECTED_IDLE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [next, selectedPlaying]);
  const picker = {
    label: here_ ?? 'Afspil på',
    'aria-label': `Højttaler: ${here_ ?? 'ingen højttaler'} · Vælg højttaler`,
    onPress: () => {
      setOpen(true);
    },
  };
  const sheet = <RoomSheet isOpen={open} onClose={() => {
    setOpen(false);
  }} />;
  const findMusic = () => {
    push('find');
  };
  // Right after an HA restart PodConnect's speakers are not placed yet: the player says it is connecting (and resolves
  // by itself), never that the room has no speaker.
  if ((!room || !current) && !roomsKnown) {
    return (
      <>
        <ShownPlayer mode="idle" picker={picker} onFindMusic={findMusic} aria-label="Forbinder til højttalerne"
          aria-busy="true" data-player-state="connecting" status="Forbinder…" />
        {sheet}
      </>
    );
  }
  if (!room || !current) {
    return (
      <>
        <ShownPlayer mode="idle" picker={picker} onFindMusic={findMusic} aria-label="Ingen højttaler i rummet"
          {...failed}
          status="Ingen højttaler i rummet." />
        {sheet}
      </>
    );
  }
  // The chosen item at once (the old page's pending player): its cover, title and artist with the loading mark, on
  // the speaker it goes to; the previous track is not shown. The room key stays open, and a newer tap replaces it.
  if (pendingStart) {
    const where = pendingRoom ?? target.model?.name ?? pendingStart.to;
    return (
      <>
        <ShownPlayer mode="mine"
          picker={{...picker, label: where, 'aria-label': `Højttaler: ${where} · Vælg højttaler`}}
          // Its name keeps the room first, as every player state does (the room never leaves the player).
          aria-label={`${where}: ${pendingStart.title} · Starter afspilning`} aria-busy="true"
          data-player-state="starting"
          title={pendingStart.title} artist={pendingStart.artist} cover={pendingStart.artwork} tone={tone}
          // In place: a small mark on the title's row, no added line (owner, 30 Nov: the card »popped«).
          // Nothing locks while it starts: the speaker's own transport stays (last tap wins), with the busy mark.
          {...transportProps(pendingStart.to, target, !target.lastKnown)}
          // The old song's timeline is not the new song's: it stays in place, empty, until the speaker plays it.
          pending busy progress={null} seek={null}
          onCover={() => {
            push('music');
          }}
          />
        {sheet}
      </>
    );
  }
  if (!model) {
    return (
      <>
        <ShownPlayer mode="offline" picker={picker} aria-label={`${current}: Ikke tilgængelig`}
          offline={{note: 'Højttaleren svarer ikke lige nu.', retryLabel: 'Prøv igen',
            onRetry: () => {
              transport.resync();
            }}} />
        {sheet}
      </>
    );
  }
  const other = accountOf(entity) === 'other' && isActive(entity);
  const live = !lastKnown && model.available && !other;
  // Never »Sidst kendt« (G7 ruling): the speaker's last report stays shown and the line says what is true now.
  const status = lastKnown ? 'Ikke tilgængelig lige nu' : other ? OTHER_ACCOUNT
    : STATE_LABEL[model.state];
  // The family's music plays on another speaker and nothing plays here: that speaker's playback, as it plays.
  if (idleHere && !radio && elsewhereId && away.model) {
    const awayLive = !away.lastKnown && away.model.available;
    return (
      <>
        <ShownPlayer
          mode="mine"
          picker={{...picker, label: elsewhereRoom, 'aria-label': `Højttaler: ${elsewhereRoom} · Vælg højttaler`}}
          aria-label={`${away.model.name}: ${STATE_LABEL[away.model.state]}`}
          data-player-state={away.model.state}
          title={away.model.title}
          artist={away.model.artist}
          cover={awayCover}
          tone={tone}
          {...transportProps(elsewhereId, away, awayLive)}
          onCover={() => {
            push('music');
          }}
          {...failed}
        />
        {sheet}
      </>
    );
  }
  const mode = other ? 'other' : radio ? 'radio' : !model.title ? 'idle' : 'mine';
  const station = radioNow.station;
  const destination = radioNow.destination;
  const radioHere = radioPlaysHere(radioNow, current);
  const quiet = model.state === 'playing' || model.state === 'paused';
  // Player-Tom has no status line; only a speaker that is off, last known or another login says so.
  // The article's own attributes (its name and the state the journeys read).
  const dom = {'aria-label': `${model.name}: ${status}`,
    'data-player-state': lastKnown ? 'last-known' : other ? 'other-account' : model.state};
  const shown: PlayerProps = {
    mode, picker,
    title: model.title,
    artist: other ? `${model.artist}${model.artist ? ' · ' : ''}en anden konto` : model.artist,
    cover, tone,
    ...(lastKnown || (!quiet && !((mode === 'idle' || mode === 'radio') && model.state === 'idle'))
      ? {status: mode === 'idle' && model.state === 'off' ? 'Slukket' : status} : {}),
    ...transportProps(current, here, live),
    ...(mode === 'radio' ? {
      playing: radioHere,
      busy: radioNow.stopping || radioNow.phase === 'starter',
      onToggle: radioHere ? () => {
        radio_.stop(radioNow.current);
      } : station && destination ? () => {
        radio_.start(station.id, destination);
      } : null,
    } : {}),
    // The cover opens the source's own place: Spotify's queue (Afspiller), the radio's stations (Radio).
    onCover: () => {
      push(mode === 'radio' ? 'radio' : 'music');
    },
    onFindMusic: findMusic,
    radio: {station: station?.name ?? model.title, logo: station?.logo ?? null, line: 'Direkte radio',
      live: radioNow.phase === 'starter' ? 'forbinder' : radioHere ? 'direkte' : 'stoppet'},
    ...failed,
  };
  return (
    <>
      <ShownPlayer {...shown} {...dom} entityId={current} destination={next ?? current} />
      {sheet}
    </>
  );
}

// The one player every state of RoomPlayer renders (one element, so a change of source or state is a change in place:
// the kit cross-fades it, never a new card). The empty player with a `destination` reads its own rows, and only while
// it is shown.
// A source hand-over (owner, 2 Dec: voice started P3 while Spotify played, and the player went empty first): a speaker
// that played reports nothing for a moment while the next source starts. The player keeps what played, with the
// kit's pending look (as a tapped start), until the speaker reports the new source (the content cross-fades to it),
// or for HANDOVER.ms; then it shows the speaker as it is. Never the empty player in between. Only what played on the
// same speaker: a pause, another login or another speaker ends the hold at once.
export const HANDOVER = {ms: 8000};
interface Held {
  entityId: string;
  key: string;
  shown: PlayerProps;
}
function ShownPlayer({entityId = null, destination, ...shown}: PlayerProps & {entityId?: string | null;
  destination?: string | null}) {
  const rows = shown.mode === 'idle' && destination !== undefined;
  const idleRows = useIdleRows(destination ?? null, rows);
  const [held, setHeld] = useState<Held | null>(null);
  const plays = !!entityId && (shown.mode === 'mine' || shown.mode === 'radio') && shown.playing === true;
  const key = JSON.stringify([shown.mode, shown.title, shown.artist, shown.cover, shown.radio?.station]);
  // What plays is kept while it plays (state from the previous render, as useProgress's anchor).
  if (plays && (held?.key !== key || held.entityId !== entityId)) setHeld({entityId, key, shown});
  else if (!plays && shown.mode !== 'idle' && held) setHeld(null);
  const holding = HANDOVER.ms > 0 && shown.mode === 'idle' && !!entityId && held?.entityId === entityId;
  useEffect(() => {
    if (!holding) return;
    const timer = setTimeout(() => {
      setHeld(null);
    }, HANDOVER.ms);
    return () => {
      clearTimeout(timer);
    };
  }, [holding]);
  if (holding) {
    return <Player {...held.shown} aria-busy="true" data-player-state="handover" pending busy progress={null}
      seek={null} />;
  }
  return <Player {...shown} {...(rows ? {idleRows} : {})} />;
}

// A music screen's column (Musik, Find musik, Radio) and its heading: the title and one line under it.
export const SCREEN = 'flex flex-[1_0_auto] flex-col overflow-hidden rounded-pv-l bg-pv-surface p-pv-s3';

export function ScreenHeading({id, title, line, className}: {id: string; title: string; line: string;
  className?: string}) {
  return (
    // The topbar's title is the screen's title (docs/PODVIEW-PARITY.md, decision 2): the heading is for assistive
    // technology only, and the screen has no page card of its own.
    <header className={cx('sr-only', className)}>
      <h1 id={id} className="mt-0 mb-2.5 text-pv-title leading-[1.08] font-medium tracking-[-0.035em]">{title}</h1>
      <p className="text-pv-meta leading-[normal] text-pv-ink-3">{line}</p>
    </header>
  );
}

// Afspiller (design canvas Musik-Koe): the room's queue in the column, the player fixed beside it (the shell's
// column). The cover opens it; the Kø key is gone everywhere (comment 22db6e19). Its »Find musik« key sits beside the
// Kø heading (G7 ruling), so the page is never a dead end.
export function MusicScreen() {
  const {id: current, name} = useShownSpeaker();
  return (
    <section id="music-view" className="flex h-full min-h-0 flex-1 flex-col" aria-labelledby="music-title">
      <ScreenHeading id="music-title" title="Afspiller"
        line={current ? `Kø · ${name}` : 'Ingen højttaler i rummet'} />
      {current ? <Queue entityId={current} /> : null}
    </section>
  );
}

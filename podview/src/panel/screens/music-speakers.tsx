// »Afspil på«: the player's room key opens this one list of speakers (docs/PODVIEW-PARITY.md decision 1, the kit
// Sheet; the owner, 27 Nov: no rooms in it, the screen's own room is fixed per wall). Its rows are every PodConnect
// speaker HA has, each named by its room with the HomePod's name under it, as the old »Stuen ⌄«; each row's status is
// that speaker's own (HA's media_player, PodConnect Speakers' own availability, the last failed start). A tap is one explicit
// choice, made once (lib/ha/podconnect.ts speakerPicker): the music moves there, or it becomes the next start's
// destination while nothing plays, or it waits for the room's own state (warm-up) or for a start on its way.
import {useEffect} from 'react';
import type {ReactNode} from 'react';
import {useStore} from 'zustand';
import {aboutProfile} from '../../lib/ha/errors';
import {NOT_SENT_TEXT, rejectedText, UNKNOWN_TEXT} from '../../lib/ha/outcome';
import {commands} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {lastKnownPlayers} from '../../lib/ha/media';
import {speakers, START_KEY, useSpeakers} from '../../lib/ha/podconnect';
import type {PickerContext} from '../../lib/ha/podconnect';
import {RADIO_KEY, useRadio} from '../../lib/ha/radio';
import {useEntity, useLink} from '../../lib/ha/transport';
import {useLastRoomCatalog, useRoomCatalog} from '../../lib/ha/speaker-rooms';
import type {Catalog} from '../../lib/ha/catalog';
import {cx, Notice as KitNotice, pressable} from '../../ui';

export const OTHER_ACCOUNT = 'En anden Spotify-konto spiller her';

// A speaker (or station) to choose: icon, name and availability, and its status at the end. The chosen one is
// ringed on the surface (aria-pressed).
export const TARGET_ROW = cx(pressable, 'grid min-h-24 w-full grid-cols-[32px_minmax(0,1fr)_auto] items-center',
  'gap-pv-s2 rounded-pv-l bg-pv-surface-2 p-pv-s2 text-left text-pv-body text-pv-ink',
  'aria-pressed:bg-pv-surface aria-pressed:shadow-[inset_0_0_0_2px_var(--color-pv-ink)]');

export function TargetCopy({name, detail, status, icon}: {name: string; detail: string; status: string;
  icon: ReactNode}) {
  return (
    <>
      {icon}
      <span className="grid min-w-0 gap-pv-s1">
        <strong className="truncate text-pv-label font-semibold">{name}</strong>
        <small className="text-pv-meta text-pv-ink-3">{detail}</small>
      </span>
      <span className="truncate text-right text-pv-meta">{status}</span>
    </>
  );
}

export const pending = (phase: string | undefined) => phase === 'sending' || phase === 'awaiting';

export const nameOf = (entity: HassEntityState | null, entityId: string) => {
  const name = entity?.attributes.friendly_name;
  return typeof name === 'string' && name ? name : entityId;
};

// Every PodConnect speaker HA has, with its room's name: the rooms' players, then those HA has not placed (null).
export function useAllSpeakers(): {id: string; room: string | null}[] {
  return speakersOf(useRoomCatalog());
}

export const speakersOf = (catalog: Catalog): {id: string; room: string | null}[] =>
  [...catalog.rooms.flatMap(room => room.players.map(id => ({id, room: room.name}))),
    ...catalog.unplaced.players.map(id => ({id, room: null}))];

// The room a speaker is in, by PodConnect's room rules (else HA's area), or null. A name only: the last confirmed one
// stands while the rooms are read again.
export function useSpeakerRoom(entityId: string | null): string | null {
  const all = speakersOf(useLastRoomCatalog());
  return all.find(row => row.id === entityId)?.room ?? null;
}

// PodConnect's own readiness per room: PodConnect Speakers reports each room's availability with its media_player
// (podvoice.radio_state's targets, read for the radio anyway). A room it says is not available cannot start music
// (»Ikke klar«). Unknown (Speakers not read, or a speaker it does not list) is not »not ready«.
export function useNotReady(): ReadonlySet<string> {
  const {generation} = useLink();
  const {data} = useRadio(generation);
  const targets = data?.available ? data.targets : [];
  return new Set(targets.flatMap(row => (row.entity_id && !row.available ? [row.entity_id] : [])));
}

// The same notice in the player and at the source of the tap. A missing answer is not a refusal.
export function useStartFailure(source?: string) {
  const failed = useSpeakers(state => state.failed);
  if (!failed || (source !== undefined && failed.source !== source)) return null;
  if (failed.outcome === 'unknown') return {level: 'handling' as const, title: UNKNOWN_TEXT};
  if (failed.outcome === 'gave_way') return {level: 'info' as const, title: failed.reason};
  const title = failed.outcome === 'not_sent' ? NOT_SENT_TEXT
    : aboutProfile(failed.reason) ? failed.reason : rejectedText(failed.reason, failed.name);
  return {level: 'fejl' as const, title};
}

export function StartFailed({source, wrap = false, className}: {source?: string; wrap?: boolean; className?: string}) {
  const notice = useStartFailure(source);
  if (!notice) return null;
  return <KitNotice compact wrap={wrap} {...notice} className={cx('self-start', className)} />;
}

// What a choice needs to know about the full player's speaker right now.
export function usePickerContext(from: string | null): PickerContext {
  const entity = useEntity(from);
  const last = useStore(lastKnownPlayers, state => (from ? state.models[from] : undefined));
  const starting = useStore(commands.store, state =>
    pending(state.wishes[START_KEY]?.phase) || pending(state.wishes[RADIO_KEY]?.phase));
  return {
    from,
    entity,
    lastKnownActive: !!last && (last.state === 'playing' || last.state === 'paused'),
    starting,
  };
}

// A choice queued during a warm-up or a start is made once, as soon as its moment comes (and dropped after 30 s).
export function useQueuedChoice(context: PickerContext) {
  const queued = useSpeakers(state => state.queued);
  const {from, entity, lastKnownActive, starting} = context;
  useEffect(() => {
    if (!queued) return;
    speakers.runQueued({from, entity, lastKnownActive, starting});
    if (queued.warmup) return;
    const timer = window.setTimeout(() => {
      speakers.runQueued({from, entity: null, lastKnownActive: false, starting: true});
    }, Math.max(0, queued.at + 30_000 - Date.now()) + 50);
    return () => {
      window.clearTimeout(timer);
    };
  }, [queued, from, entity, lastKnownActive, starting]);
}

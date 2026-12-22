// What the radio is doing now, for every place that shows it (Radio's hero and tiles, the Radio widget on Hjem, the
// player's radio mode and Ro's music card): PodConnect Speakers' own pushed state (lib/ha/radio.ts), the radio
// command in flight (shown at once, never resent) and the room speakers that confirm it. One model, read the same way
// everywhere: vaelg (nothing chosen), starter (a start on its way, or Speakers preparing), spiller (it plays),
// stoppet (the station that played until a stop, kept for 10 minutes like a paused song: Speakers forgets it at the
// stop, so the page remembers it, and Play starts it again at the live point), ikketilg (Speakers or Home Assistant
// cannot be reached, with the product's reason).
import {useEffect} from 'react';
import {create, useStore} from 'zustand';
import {OFFLINE_TEXT} from '../../lib/ha/outcome';
import {commands, failed} from '../../lib/ha/commands';
import {sourceOf, useSpeakers} from '../../lib/ha/podconnect';
import {catalogueOrder, RADIO_KEY, radioPlaying, STATION_LOOK, STATION_ORDER, stationLogo, useRadio}
  from '../../lib/ha/radio';
import type {LiveRadio, RadioTarget} from '../../lib/ha/radio';
import {haKeys, useEntities, useLink} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import type {RadioPhase} from '../../ui/Radio';

export const UNAVAILABLE_TEXT: Record<string, string> = {
  not_configured: 'Radioen findes i PodConnect Speakers, som PodConnect ikke er sat op med.',
  not_installed: 'PodConnect Speakers er ikke installeret.',
  no_supervisor: 'Radioen kræver PodConnect Speakers-add-on’et.',
  no_token: 'PodConnect Speakers har ingen radio-adgangskode.',
  unauthorized: 'PodConnect Speakers afviste adgangen til radioen.',
  unreachable: 'PodConnect Speakers svarer ikke.',
  unreadable: 'Radioens svar kunne ikke læses.',
};
export const HA_AWAY = OFFLINE_TEXT;
export const NOT_ENABLED = 'Radioen er ikke slået til i PodConnect Speakers.';
export const READ_FAILED = 'Radioen kunne ikke hentes.';

export interface RadioStationShown {
  id: string;
  name: string;
  logo: string;
  colour: string;
  mark: string;
  description: string;
}

export interface RadioNow {
  phase: RadioPhase;
  /** The station shown: the one starting, else the one playing. */
  station: RadioStationShown | null;
  /** Every station Speakers offers, P1 first. */
  stations: RadioStationShown[];
  live: LiveRadio | null;
  /** Where the radio plays now, and where a start goes (»Afspil på«, else where it plays, else the default). */
  current: RadioTarget | null;
  destination: RadioTarget | null;
  /** A stop on its way. */
  stopping: boolean;
  /** Stoppet: the speaker the kept station played on (its media_player), else null. */
  stoppedOn: string | null;
  /** Why it is not available (the hero's sub line), or ''. */
  reason: string;
  /** The station whose start failed (its name), while that is told; the reason is the wish's. */
  failed: {station: string; unknown: boolean} | null;
  /** A read that failed with nothing known: »Prøv igen« reads once. */
  retry: (() => void) | null;
}

export function stationShown(id: string, name: string): RadioStationShown {
  const look = STATION_LOOK[id];
  return {id, name, logo: stationLogo(id), colour: look?.colour ?? '#8C8A85', mark: look?.mark ?? name,
    description: look?.description ?? ''};
}

// How long the station that played stays after a stop (the old wall page's STOPPED_KEEP_MS).
export const STOPPED_KEEP_MS = 10 * 60_000;

// The station that played last and where: remembered while it plays, kept STOPPED_KEEP_MS after it stopped. Only in
// this page's memory (a reload forgets it, as the daily reload runs when nothing has played for a long time).
interface LastStation {
  id: string;
  target: string;
  stoppedAt: number | null;
}
export const lastStation = create<{last: LastStation | null}>(() => ({last: null}));
let forget: ReturnType<typeof setTimeout> | null = null;

function rememberPlaying(id: string, target: string) {
  if (forget !== null) clearTimeout(forget);
  forget = null;
  const last = lastStation.getState().last;
  if (last?.id === id && last.target === target && last.stoppedAt === null) return;
  // The radio plays something new, whoever started it: a start that failed before it is no longer the news.
  if (failed(commands.store.getState().wishes[RADIO_KEY])) commands.settle(RADIO_KEY, true);
  lastStation.setState({last: {id, target, stoppedAt: null}});
}

function rememberStopped() {
  const last = lastStation.getState().last;
  if (last?.stoppedAt !== null) return;
  lastStation.setState({last: {...last, stoppedAt: Date.now()}});
  forget = setTimeout(() => {
    forget = null;
    lastStation.setState({last: null});
  }, STOPPED_KEEP_MS);
}

export function resetLastStation() {
  if (forget !== null) clearTimeout(forget);
  forget = null;
  lastStation.setState({last: null});
}

// Where a start goes: the chosen next destination, else where radio plays, else where the kept station played, else
// Speakers' default room.
function destinationOf(live: LiveRadio, next: string | null, kept: string | null): RadioTarget | null {
  const selectable = live.targets.filter(row => row.selectable);
  return (
    selectable.find(row => next !== null && row.entity_id === next) ??
    selectable.find(row => row.id === live.target_id) ??
    selectable.find(row => kept !== null && row.id === kept) ??
    selectable.find(row => row.default) ??
    selectable[0] ??
    null
  );
}

const pending = (phase: string | undefined) => phase === 'sending' || phase === 'awaiting';

export function useRadioNow(): RadioNow {
  const {generation, connected} = useLink();
  const {data, isError, refetch} = useRadio(generation);
  const live = data?.available ? data : null;
  const next = useSpeakers(state => state.nextDestination);
  // The speakers are the status: when one starts or stops playing radio, the radio is read again at once.
  const speakers = useEntities(live ? live.targets.flatMap(row => (row.entity_id ? [row.entity_id] : [])) : []);
  const heard = JSON.stringify(speakers.map(entity => [entity?.state, sourceOf(entity)]));
  useEffect(() => {
    if (live) void queryClient.invalidateQueries({queryKey: [...haKeys.read, 'radio']});
    // Only a change in the speakers asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heard]);
  const wish = useStore(commands.store, state => state.wishes[RADIO_KEY]);
  const playing = live ? radioPlaying(live) : false;
  const shown = wish && pending(wish.phase) ? wish.value : null;
  const wishedStation = typeof shown === 'object' && shown ? (shown as {station?: string}).station ?? null : null;
  const stopping = shown === 'stop';
  const preparing = live?.state === 'preparing';
  const playingId = playing ? live?.station_id ?? null : null;
  const playingTarget = playing ? live?.target_id ?? null : null;
  // The station that plays is remembered; once Speakers says it no longer plays, it is kept for STOPPED_KEEP_MS (shown
  // from the same render, so the hero never passes through »Vælg station«).
  useEffect(() => {
    if (playingId && playingTarget) rememberPlaying(playingId, playingTarget);
    else if (live && !preparing) rememberStopped();
  }, [playingId, playingTarget, live, preparing]);
  const last = useStore(lastStation, state => state.last);
  const kept = live && !playing && !preparing && !wishedStation ? last : null;
  // A wish whose proof is not an entity ends with the next read that shows it.
  useEffect(() => {
    if (!wish || !pending(wish.phase) || wish.entityId) return;
    if (wish.value === 'stop' ? !playing : playing) commands.settle(RADIO_KEY, true);
  }, [wish, playing]);
  // Before Speakers answers, or when it cannot, the catalogue's own stations stand in their places (disabled).
  const stations = live ? catalogueOrder(live.stations).map(row => stationShown(row.id, row.name))
    : STATION_ORDER.map(id => stationShown(id, STATION_LOOK[id]?.name ?? id));
  const stationId = wishedStation ?? (playing || preparing ? live?.station_id ?? null : kept?.id ?? null);
  const station = stations.find(row => row.id === stationId) ?? null;
  const reason = !connected ? HA_AWAY : data && !data.available
    ? (UNAVAILABLE_TEXT[data.reason] ?? 'Radioen kan ikke nås lige nu.')
    : live && !live.enabled ? NOT_ENABLED : isError && !data ? READ_FAILED : '';
  const phase: RadioPhase = reason ? 'ikketilg' : !station ? 'vaelg'
    : wishedStation || (preparing && !playing) ? 'starter' : playing ? 'spiller' : 'stoppet';
  const tried = failed(wish) && typeof wish.value === 'object' && wish.value
    ? (wish.value as {station?: string}).station : undefined;
  return {
    phase,
    failed: tried !== undefined && !reason ? {station: stations.find(row => row.id === tried)?.name ?? 'Radioen',
      unknown: wish?.phase === 'unknown'} : null,
    station: phase === 'ikketilg' ? null : station,
    stations,
    live,
    current: live?.targets.find(row => row.id === live.target_id) ?? null,
    destination: live ? destinationOf(live, next, kept?.target ?? null) : null,
    stopping,
    stoppedOn: phase === 'stoppet' ? live?.targets.find(row => row.id === kept?.target)?.entity_id ?? null : null,
    reason,
    retry: isError && !data ? () => void refetch() : null,
  };
}

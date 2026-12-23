import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {create} from 'zustand';
import {OUTCOME} from '../../lib/ha/outcome';
import type {FindItem} from '../../lib/ha/find-music';
import {trackKey} from '../../lib/ha/podconnect';
import {addToQueue, canQueue} from '../../lib/ha/queue-add';
import type {QueueOutcome} from '../../lib/ha/queue-add';
import {transport, useEntity, useLink} from '../../lib/ha/transport';
import {IconKey, NoticeSlot} from '../../ui';
import type {ShownNotice} from '../../ui';

const feedback: Record<Exclude<QueueOutcome, 'confirmed'>, string> = {
  unknown: `${OUTCOME.unknown}. Tjek køen, før du prøver igen.`,
  not_sent: `${OUTCOME.not_sent}. Tjek forbindelsen og den valgte højttaler.`,
  no_session: 'Start Spotify på den valgte højttaler først.',
  read_only: 'Køen kan ikke ændres på denne højttaler. Vælg en anden.',
  rejected: `${OUTCOME.rejected}. Nummeret er ikke sat i kø.`,
};

interface Message extends ShownNotice {room: string; generation: number; expires: number}
const useFeedback = create<{notice: Message | null}>(() => ({notice: null}));

// One message for all of Find musik, away from the song's play button.
export function QueueAddNotice({destination}: {destination: string | null}) {
  const {generation} = useLink();
  const notice = useFeedback(state => state.notice);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      useFeedback.setState({notice: null});
    }, Math.max(0, notice.expires - Date.now()));
    return () => { clearTimeout(timer); };
  }, [notice]);
  const shown = notice?.room === destination && notice.generation === generation ? notice : null;
  return <NoticeSlot compact notice={shown} />;
}

/** Which queue a tap was made for: the room, the link and the song that played. */
interface QueueSpot {room: string; generation: number; track: string}

/** One song into the queue, once per call. Only PodConnect's yes counts; anything else is said in the notice. */
export function useQueueAdd({room, generation, track}: QueueSpot) {
  const client = useQueryClient();
  return async ({uri, name}: {uri: string; name: string}): Promise<boolean> => {
    useFeedback.setState({notice: null});
    const result = await addToQueue({client, source: transport, room, uri, generation, track});
    if (result === 'confirmed') return true;
    useFeedback.setState({notice: {room, generation, id: uri + String(Date.now()), level: 'handling',
      title: feedback[result], text: name, expires: Date.now() + 6500}});
    return false;
  };
}

export function QueueAdd({item, destination}: {item: FindItem; destination: string | null}) {
  const {connected, generation} = useLink();
  const entity = useEntity(destination);
  if (!destination || !connected || item.kind !== 'track' || !canQueue(entity, item.uri)) return null;
  const track = trackKey(entity);
  return <QueueButton key={JSON.stringify([destination, generation, track, item.uri])}
    room={destination} generation={generation} track={track} item={item} />;
}

function QueueButton({item, ...spot}: QueueSpot & {item: FindItem}) {
  const add = useQueueAdd(spot);
  const seq = useRef(0);
  const [state, setState] = useState<'idle' | 'busy' | 'confirmed'>('idle');
  useEffect(() => {
    if (state !== 'confirmed') return;
    const timer = setTimeout(() => { setState('idle'); }, 3000);
    return () => { clearTimeout(timer); };
  }, [state]);

  function press() {
    const tap = ++seq.current;
    setState('busy');
    void add(item).then(added => {
      if (seq.current === tap) setState(added ? 'confirmed' : 'idle');
    });
  }

  const done = state === 'confirmed';
  return <IconKey icon={done ? 'check' : 'queue'} onPress={press}
    aria-label={done ? `${item.name} er sat i kø. Sæt i kø igen` : `Sæt ${item.name} i kø`}
    data-busy={state === 'busy' ? 'true' : undefined} data-confirmed={done ? 'true' : undefined}
    className="data-[busy]:animate-pv-pulse motion-reduce:data-[busy]:animate-none" />;
}

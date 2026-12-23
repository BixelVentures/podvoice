// »Afspil på« (the player's room key): its sheet and its list of speakers. Part of the page's later code
// (panel/later.ts); what the player itself needs of the speakers is music-speakers.tsx.
import {useEffect, useState} from 'react';
import {useStore} from 'zustand';
import {commands, failed as failedWish} from '../../lib/ha/commands';
import {OUTCOME} from '../../lib/ha/outcome';
import {accountOf, isActive, MOVE_KEY, ownMusic, speakers, useSpeakers} from '../../lib/ha/podconnect';
import {useEntities} from '../../lib/ha/transport';
import {Sheet, SheetBody, SheetRow} from '../../ui';
import {wishNotice} from '../ui';
import {speakerStatus, usePlayerChoice, useRoomPlayer} from './Music';
import {nameOf, OTHER_ACCOUNT, pending, useAllSpeakers, useNotReady, usePickerContext} from './music-speakers';

// How long the ✓ stands on a chosen »Afspil på« row before the sheet closes.
export const AFSPIL_DONE_MS = 700;

// »Afspil på« (the sheet's one list, in the sheet's own rows): every PodConnect speaker HA has; a tap moves the music
// there, or makes it the next start's destination while nothing plays. The row answers on itself (G7 ruling): a move
// shows »Flytter…« with its dots until the speaker there plays it, then ✓, and the sheet closes (`onDone`); a
// destination is ✓ at once. A refused or unknown move stays open with the product's notice. A speaker PodConnect
// says is not available is »Ikke klar« and cannot be chosen; one whose start just failed says so and can be tried
// again.
function SpeakerChoice({from, onDone, onChoose}: {from: string | null; onDone?: () => void;
  onChoose?: (id: string) => void}) {
  const context = usePickerContext(from);
  const rows = useAllSpeakers();
  const states = useEntities(rows.map(row => row.id));
  const notReady = useNotReady();
  const failedSpeakers = useSpeakers(state => state.failedSpeakers);
  const next = useSpeakers(state => state.following ?? state.nextDestination);
  const queued = useSpeakers(state => state.queued);
  const move = useStore(commands.store, state => state.wishes[MOVE_KEY]);
  // The choice this sheet made: a move answers on its row until the speaker there plays it (the wish ends), then ✓;
  // a destination is ✓ at once; a refused or unknown move (a notice) is no ✓ and leaves the sheet open.
  const [flight, setFlight] = useState<{to: string; moved: boolean} | null>(null);
  const other = accountOf(context.entity) === 'other' && isActive(context.entity);
  const moving = move && pending(move.phase) ? (move.value as string) : null;
  // A move that did not come through is told on the speaker that was tapped, until the next tap or the sheet closes.
  const [problem, setProblem] = useState<{to: string; seq: number; text: string} | null>(null);
  if (failedWish(move) && problem?.seq !== move.seq) {
    setFlight(null);
    setProblem({to: move.value as string, seq: move.seq, text: wishNotice(move)});
  }
  const done = !!flight && (!flight.moved || !move);
  useEffect(() => {
    if (!done || !onDone) return;
    const handle = window.setTimeout(onDone, AFSPIL_DONE_MS);
    return () => {
      window.clearTimeout(handle);
    };
  }, [done, onDone]);
  const note = other ? OTHER_ACCOUNT : queued ? 'Afventer bekræftelse af afspilningen.'
    : ownMusic(context.entity) ? '' : 'Gælder næste afspilning.';
  return (
    <div className="flex flex-col gap-pv-s2">
      <div id="room-options" className="grid gap-pv-s2" role="group" aria-label="Højttalere">
        {rows.map(({id, room}, index) => {
          const entity = states[index] ?? null;
          const reachable = !!entity && entity.state !== 'unavailable' && entity.state !== 'unknown';
          const ready = reachable && !notReady.has(id);
          const failed = ready && !isActive(entity) && failedSpeakers.includes(id);
          const actual = id === context.from && ownMusic(entity);
          const chosen = queued ? queued.to === id : moving ? moving === id : next === id;
          const flying = flight?.to === id && moving === id;
          const confirmed = done && flight.to === id;
          const status = flying ? 'Flytter…' : confirmed ? (flight.moved ? 'Flyttet' : 'Valgt') : chosen ? 'Valgt'
            : actual ? 'Spiller nu' : '';
          const title = typeof entity?.attributes.media_title === 'string' ? entity.attributes.media_title : '';
          const state = !ready ? 'Ikke klar' : problem?.to === id ? problem.text : failed ? `${OUTCOME.rejected} · Prøv igen`
            : entity.state === 'playing' && title ? `Spiller · ${title}`
              : entity.state === 'paused' && title ? `På pause · ${title}` : '';
          const speaker = nameOf(entity, id);
          return (
            <SheetRow key={id} data-speaker-id={id} data-ready={ready ? 'true' : 'false'}
              data-failed={failed || problem?.to === id ? 'true' : undefined} name={room ?? speaker}
              detail={[room && room !== speaker ? speaker : '', state].filter(Boolean).join(' · ')}
              {...(status ? {status} : {})} pending={flying} done={confirmed}
              chosen={chosen || confirmed || (!queued && !moving && !next && actual)} isDisabled={!ready || (other && accountOf(entity) === 'other' && isActive(entity))}
              onPress={() => {
                setProblem(told => told && {...told, to: ''});
                const result = speakers.choose(id, context);
                onChoose?.(id);
                if (result === 'move') setFlight({to: id, moved: true});
                else if (result === 'destination' || result === 'here') setFlight({to: id, moved: false});
                else setFlight(null);
              }} />
          );
        })}
      </div>
      <p className="text-pv-body text-pv-ink-3" role="status" hidden={!note}>
        {note}
      </p>
    </div>
  );
}

// The room key's sheet (docs/PODVIEW-PARITY.md decision 1, the kit Sheet): »Afspil på«, one list of speakers, each
// named by its room (owner, 27 Nov: no rooms to choose here; the screen's room is fixed per wall). A speaker in the
// screen's own room is also the one the player shows (a room with more than one speaker).
export function RoomSheet({isOpen, onClose, known}: {isOpen: boolean; onClose: () => void; known: boolean}) {
  const {room, players, current, available} = useRoomPlayer();
  return (
    <Sheet id="room-picker" isOpen={isOpen} onClose={onClose} title="Afspil på">
      <SheetBody>
        {current || (known && available.length) ? <SpeakerChoice from={current} onDone={onClose} onChoose={id => {
          if (room && players.includes(id)) usePlayerChoice.setState(state => ({byRoom: {...state.byRoom, [room.id]: id}}));
        }} /> : (
          <p id="room-options" className="text-pv-body text-pv-ink-3" role="status">{speakerStatus(known)}</p>
        )}
      </SheetBody>
    </Sheet>
  );
}

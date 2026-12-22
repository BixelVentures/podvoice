// Radio (the design canvas's A-Radio and Radio-Starter/Spiller/IkkeTilg): the stations PodConnect Speakers plays,
// through the PodVoice integration's radio bridge, composed of the kit's radio pieces (src/ui/Radio.tsx). The hero
// shows the station starting or playing over the station scale; the tiles start a station on the next destination
// (»Afspil på«), else on the speaker playing radio now, else on Speakers' default room. Start, stop and volume live in
// the player (the radio always plays through it); »Spiller på …« opens »Afspil på«, where a speaker tap moves the
// playing radio. The room's media_player confirms each; an unreachable radio is said so with the reason, never
// guessed (the hybrid rule: the reason is the hero's sub line, no extra notice).
import {useCallback, useEffect, useState} from 'react';
import {useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import {chooseDestination} from '../../lib/ha/podconnect';
import {radio, RADIO_KEY} from '../../lib/ha/radio';
import {Button, cx, pressable, SectionTitle, Sheet, SheetRow, TapButton} from '../../ui';
import {RadioHero, StationTile} from '../../ui/Radio';
import {Notice, wishNotice} from '../ui';
import {ScreenHeading} from './Music';
import {useSpeakerRoom} from './music-speakers';
import {useRadioNow} from './radio-now';
import type {RadioNow} from './radio-now';

// A start that failed is told where the eye is, over what stands in the hero otherwise; `notice` is the wish's words.
function heroLines(now: RadioNow, notice: string): {status: string; title: string; sub: string} {
  const lines = standingLines(now);
  if (!now.failed || now.phase === 'starter') return lines;
  return {...lines, status: `${now.failed.station} ${now.failed.unknown ? 'svarede ikke' : 'startede ikke'}`, sub: notice};
}

function standingLines(now: RadioNow): {status: string; title: string; sub: string} {
  const {phase, station, current, stations, stopping, reason} = now;
  if (phase === 'ikketilg') return {status: 'Ikke tilgængelig', title: 'Radio', sub: reason};
  if (!station) return {status: 'Ingen station valgt', title: 'Vælg station', sub: `${String(stations.length)} stationer`};
  if (phase === 'starter') return {status: `Starter ${station.name}…`, title: station.name, sub: station.description};
  if (phase === 'stoppet') return {status: 'Stoppet', title: station.name, sub: station.description};
  return {status: stopping ? 'Stopper…' : current ? `Spiller på ${current.name}` : 'Spiller', title: station.name,
    sub: station.description};
}

const pending = (phase: string | undefined) => phase === 'sending' || phase === 'awaiting';

// How long the ✓ stands on the chosen row before the sheet closes (the music sheet's rhythm).
const DONE_MS = 700;

// »Afspil på« for the radio: every target Speakers offers. While the radio plays, a tap moves it there (»Flytter…« on
// the row until the speaker there plays it, then ✓); while it does not, a tap makes it the next start's destination
// (✓ at once). Then the sheet closes. A refused or unknown move leaves the sheet open with the product's notice.
function TargetSheet({now, isOpen, onClose}: {now: RadioNow; isOpen: boolean; onClose: () => void}) {
  const {live} = now;
  const playing = now.phase === 'spiller';
  const wish = useStore(commands.store, state => state.wishes[RADIO_KEY]);
  const moving = wish && pending(wish.phase) && typeof wish.value === 'object' && wish.value &&
    !('station' in wish.value) ? (wish.value as {target?: string}).target ?? null : null;
  const [flight, setFlight] = useState<{to: string; moved: boolean} | null>(null);
  // A refused or unknown move forgets its row's answer (the notice says what happened).
  if (flight?.moved && wish && !pending(wish.phase)) setFlight(null);
  const done = !!flight && (!flight.moved || !moving);
  useEffect(() => {
    if (!done) return;
    const handle = window.setTimeout(() => {
      setFlight(null);
      onClose();
    }, DONE_MS);
    return () => {
      window.clearTimeout(handle);
    };
  }, [done, onClose]);
  return (
    <Sheet
      id="radio-targets"
      isOpen={isOpen}
      onClose={onClose}
      title="Afspil på"
      {...(playing ? {} : {description: 'Gælder næste station.'})}
    >
      <div className="grid gap-pv-s2" role="group" aria-label="Højttalere">
        {(live?.targets ?? []).map(row => {
          const actual = playing && row.id === live?.target_id;
          const flying = flight?.to === row.id && moving === row.id;
          const confirmed = done && flight.to === row.id;
          const chosen = playing ? (moving ?? live?.target_id) === row.id : now.destination?.id === row.id;
          const status = flying ? 'Flytter…' : confirmed ? (flight.moved ? 'Flyttet' : 'Valgt')
            : actual ? 'Spiller nu' : '';
          // A start goes to a speaker HA knows (its media_player confirms it); a move needs Speakers' offer.
          const usable = row.selectable && row.available && (playing ? !!live?.actions.includes('move')
            : row.entity_id !== null);
          return (
            <SheetRow key={row.id} data-target-id={row.id} name={row.name}
              detail={row.available ? '' : 'Ikke tilgængelig'} {...(status ? {status} : {})}
              pending={flying} done={confirmed} chosen={chosen || confirmed}
              isDisabled={!usable || actual}
              onPress={() => {
                if (playing) {
                  radio.move(row);
                  setFlight({to: row.id, moved: true});
                  return;
                }
                chooseDestination(row.entity_id);
                setFlight({to: row.id, moved: false});
              }} />
          );
        })}
      </div>
      <Notice text={flight?.moved === false ? '' : wishNotice(wish)} />
    </Sheet>
  );
}

// A tap on the station that already plays (or starts) where the tap would start it is nothing: it would restart the
// stream, and Speakers runs one action at a time, so the extra start only delays the next real choice.
export function sameStation(now: RadioNow, stationId: string): boolean {
  if (now.station?.id !== stationId) return false;
  if (now.phase === 'starter') return true;
  return now.phase === 'spiller' && !now.stopping && (!now.destination || now.destination.id === now.current?.id);
}

export function RadioScreen() {
  const now = useRadioNow();
  const wish = useStore(commands.store, state => state.wishes[RADIO_KEY]);
  const [sheet, setSheet] = useState(false);
  const closeSheet = useCallback(() => {
    setSheet(false);
  }, []);
  const {phase, station, stations, live, destination, retry} = now;
  const off = phase === 'ikketilg';
  const lines = heroLines(now, wishNotice(wish));
  // »Spiller på« only beside a station the hero shows playing (the radio is the source); else »Afspil på«.
  const radioLive = phase === 'spiller' && !!station;
  const where = now.current && radioLive ? now.current : destination;
  // »Afspil på Køkkenalrum«: the room's name, as everywhere else on the wall; Speakers' speaker name only when HA has
  // not placed the speaker in a room.
  const whereRoom = useSpeakerRoom(where?.entity_id ?? null) ?? where?.name ?? '';
  const destinationRoom = useSpeakerRoom(destination?.entity_id ?? null) ?? destination?.name ?? '';
  return (
    <section id="radio-view" className="flex h-full min-h-[692px] flex-col gap-8" aria-labelledby="radio-title"
      data-radio-state={phase === 'spiller' ? 'live' : phase}>
      <ScreenHeading id="radio-title" title="Radio" line="Direkte radio" />
      <RadioHero
        phase={phase}
        station={station}
        status={lines.status}
        title={lines.title}
        sub={lines.sub}
        marks={stations.map(row => row.mark)}
        index={station ? stations.findIndex(row => row.id === station.id) : null}
      />
      <section className="flex min-h-0 flex-1 flex-col gap-4" aria-labelledby="radio-stations-title">
        <div className="flex items-baseline justify-between gap-4">
          <SectionTitle id="radio-stations-title">Radiostationer</SectionTitle>
          {retry ? (
            <Button variant="sekundaer" size={44} onPress={retry}>Prøv igen</Button>
          ) : where && !off ? (
            <TapButton className={cx(pressable, 'min-h-11 rounded-pv-pill px-2 text-[15px] text-pv-ink-3')}
              aria-haspopup="dialog" onPress={() => { setSheet(true); }}>
              {`${radioLive ? 'Spiller på' : 'Afspil på'} ${whereRoom}`}
            </TapButton>
          ) : null}
        </div>
        <div className="grid flex-1 grid-cols-5 gap-4" role="group" aria-label="Stationer">
          {stations.map(row => (
            <StationTile
              key={row.id}
              id={row.id}
              name={row.name}
              logo={row.logo}
              colour={row.colour}
              selected={!off && station?.id === row.id}
              disabled={off || !live || !destination || !live.actions.includes('start')}
              label={`${row.name}${destination ? ` · Afspil på ${destinationRoom}` : ''}`}
              onPress={() => {
                if (destination && !sameStation(now, row.id)) radio.start(row.id, destination);
              }}
            />
          ))}
        </div>
      </section>
      <Notice text={now.failed ? '' : wishNotice(wish)} />
      <TargetSheet now={now} isOpen={sheet} onClose={closeSheet} />
    </section>
  );
}

// Hjem (the design canvas's »Main«): a 4×3 grid of K-Widgets in fixed slots beside the room player. Vejr L, Robot
// M, Lys and Tesla S, then Musik, Radio, Opskrifter and Timer; a state never moves a widget, and a domain HA does not
// have leaves its slot empty. Every widget's content is HA's own data (the weather entity, the vacuum, the room's
// lights and player, the car, the recipe catalogue, the timer bridge); the room is chosen at the top of the player.
import type {ReactNode} from 'react';
import {usePicks} from '../../lib/ha/find-music';
import {roomFact} from '../../lib/ha/light-rooms';
import {roomPlayer} from '../../lib/ha/media';
import {ownMusic} from '../../lib/ha/podconnect';
import {useCatalog, useEntities} from '../../lib/ha/transport';
import {useNow} from '../../lib/hooks/clock';
import {weatherOverviewDetail} from '../../screens/weather/view-model';
import {Widget} from '../../ui';
import type {GlyphName, WidgetHour} from '../../ui';
import {useNav} from '../nav';
import {useRoom} from '../room';
import {useLightRooms} from './Lights';
import {HA_AWAY, useRadioNow} from './radio-now';
import {RecipesTile} from './recipes-tile';
import {RobotTile} from './robot-tile';
import {useTimerWidget} from './Timers';
import {VehicleTile} from './vehicle-tile';
import {todayRange, useHaWeather} from './Weather';

// A weather icon (assets/icons names) as the kit's glyph.
export function weatherGlyph(icon: string | null | undefined): GlyphName {
  if (!icon) return 'cloud';
  if (/rain|drizzle|lightning|snow|storm/.test(icon)) return 'rain';
  if (icon.includes('sun')) return 'sun';
  return 'cloud';
}

// »7 °C« or »7°«: the widget and the topbar show degrees without the unit.
export const degrees = (value: string) => value.replace(/\s*°[CF]$/, '°');

export {todayRange} from './Weather';

function WeatherWidget() {
  const {model} = useHaWeather();
  const now = useNow();
  const push = useNav(state => state.push);
  const current = model.current;
  const hours: WidgetHour[] = model.hours.slice(0, 5).map(hour => ({time: hour.time,
    value: degrees(hour.temperature), glyph: weatherGlyph(hour.icon)}));
  const state = !current ? 'ukendt' : model.sourceStale || model.timeStale ? 'sidstkendt' : 'frisk';
  // K-Fresh as a badge (G7 #8): »Opdateret 15.48« for data over 30 minutes old.
  const fresh = state === 'sidstkendt' && model.updated ? model.updated.replace('Opdateret: ', 'Opdateret ') : null;
  return (
    <Widget
      id="home-weather"
      kind="vejr"
      state={state}
      opens="weather"
      big={current ? degrees(current.temperature) : '—'}
      prim={current ? weatherOverviewDetail(model, {role: 'condition'}) : (model.overviewStatus ?? model.subtitle)}
      ctx={todayRange(model, now)}
      hours={current ? hours : []}
      fresh={fresh}
      onPress={() => {
        push('weather');
      }}
    />
  );
}

// Lys (K-Widget): this screen's room, from the same model as the Lys page (a Hue room group is not a lamp and counts
// nowhere; its state is the room's). The wall is that room's, so the widget never names it: its context line is one
// fact about it (lib/ha/light-rooms.ts roomFact; with the room dark it names the other rooms that are lit). No »+N«:
// a bare count of other rooms read as a riddle on the wall (lead review 29 Nov). One press opens Lys with every room.
function LightWidget() {
  const push = useNav(state => state.push);
  const {models, own, fresh} = useLightRooms(false);
  const others = models.filter(model => !model.own);
  const state = !own ? 'ikkeforbundet' : own.state === 'tom' ? 'ikkeforbundet' : own.state;
  const prim = !models.length ? 'Ikke forbundet' : !own ? 'Ingen lamper i rummet' : STATUS_PRIM[own.state];
  const fact = own ? roomFact(own, others) : '';
  return (
    <Widget
      id="home-lights"
      kind="lys"
      state={state}
      opens="lights"
      prim={prim}
      ctx={fact}
      description={fact}
      fresh={fresh}
      onPress={() => {
        push('lights');
      }}
    />
  );
}

const STATUS_PRIM = {taendt: 'Tændt', slukket: 'Slukket', ukendt: 'Status ukendt', tom: 'Ingen lamper i rummet'};

// Musik (owner decision 25 Nov, G7 ruling): the widget is the way to Find musik in every state. The player beside it
// already shows what plays, so while the room's own music is on (playing or paused) the widget shows today's AI
// pick (the first »ai_moment« shelf, its title and cover); otherwise, or until the pick is read, it reads »Vælg
// musik«. Both open Find musik.
function MusicWidget({players}: {players: string[]}) {
  const push = useNav(state => state.push);
  // Own music: a track playing or paused here, not another Spotify login's and not the radio.
  const own = ownMusic(roomPlayer(useEntities(players)));
  const {weather} = useCatalog();
  const picks = usePicks(own, weather[0] ?? null);
  const pick = own ? picks.data?.shelves.find(shelf => shelf.id === 'ai_moment') ?? null : null;
  const cover = pick?.items.find(item => item.artwork)?.artwork ?? null;
  const open = () => {
    push('find');
  };
  if (pick) {
    return (
      <Widget
        id="home-music"
        kind="musik"
        state="forslag"
        opens="find"
        prim={pick.title}
        // As its siblings (the owner, 6 Dec): the title in at most two lines, the context line always, with the AI tag.
        primLines={2}
        ctx="Dagens valg"
        ctxAi
        description="Dagens AI-valg"
        {...(cover ? {cover} : {tile: 'disc' as const})}
        onPress={open}
      />
    );
  }
  return (
    <Widget id="home-music" kind="musik" state="ikketilg" opens="find" prim="Vælg musik" ctx="Dine playlister"
      tile="disc" onPress={open} />
  );
}

// Radio (K-Widget radio): what the radio does now (radio-now.ts): »Vælg station« with the stations, the station
// starting or playing with its logo and where, or »Ikke tilgængelig«. Always the white entry surface.
// »P1 P3 P4 P6 P8«: every station's mark (owner 2 Dec: P8 must be there), spaced, no dots, so a wrapped line never
// ends or starts with a stray mark; the context line may take two lines (`ctxLines`).
const RADIO_MARKS = 8;
const stationMarks = (marks: readonly string[]) =>
  [...new Set(marks.filter(Boolean))].slice(0, RADIO_MARKS).join('\u2002');

function RadioWidget() {
  const push = useNav(state => state.push);
  const {phase, station, stations, current, destination, reason} = useRadioNow();
  const {room} = useRoom();
  // The wall is its room's: a speaker in this room is never named (the wall never repeats its room); radio in
  // another room says where.
  const target = phase === 'spiller' ? current : destination;
  const here = !!target?.entity_id && !!room?.players.includes(target.entity_id);
  const where = here ? '' : target?.name ?? '';
  const lines = phase === 'ikketilg' ? {prim: 'Ikke tilgængelig', ctx: reason === HA_AWAY ? 'Home Assistant svarer ikke' : reason}
    : !station ? {prim: 'Vælg station', ctx: stationMarks(stations.map(row => row.mark))}
      : phase === 'starter' ? {prim: station.name, ctx: `Starter ${station.name}…`}
        : phase === 'stoppet' ? {prim: station.name, ctx: where ? `Stoppet · ${where}` : 'Stoppet'}
          : {prim: station.name, ctx: where || 'Spiller'};
  return (
    <Widget
      id="home-radio"
      kind="radio"
      state={phase === 'spiller' || phase === 'starter' ? phase : phase === 'ikketilg' ? 'ikketilg' : 'vaelg'}
      opens="radio"
      {...(station && phase !== 'ikketilg' ? {logo: station.logo} : {tile: 'radio' as const})}
      prim={lines.prim}
      ctx={lines.ctx}
      ctxLines={2}
      onPress={() => {
        push('radio');
      }}
    />
  );
}

function TimerWidget() {
  const push = useNav(state => state.push);
  const {state, prim, ctx, ring, name} = useTimerWidget();
  return (
    <Widget
      id="home-timers"
      kind="timer"
      state={state}
      opens="timers"
      prim={prim}
      ctx={ctx}
      {...(ring === undefined ? {} : {ring})}
      {...(name ? {description: name} : {})}
      onPress={() => {
        push('timers');
      }}
    />
  );
}

// A fixed slot: its place in the grid, whatever the widget in it shows.
function Slot({area = '', children}: {area?: string; children: ReactNode}) {
  return <div className={`min-h-0 min-w-0 ${area}`}>{children}</div>;
}

export function HomeScreen() {
  const {room} = useRoom();
  return (
    <section id="home-view" className="flex min-h-0 flex-1 flex-col" aria-labelledby="now-title">
      <h1 id="now-title" className="sr-only">{room ? room.name : 'Hjem'}</h1>
      <div className="grid h-full max-h-[692px] min-h-0 grid-cols-[repeat(4,172px)]
        grid-rows-[repeat(3,minmax(0,220px))] gap-4">
        <Slot area="col-span-2 row-span-2"><WeatherWidget /></Slot>
        <Slot area="col-span-2"><RobotTile /></Slot>
        <Slot><LightWidget /></Slot>
        <Slot><VehicleTile /></Slot>
        <Slot><MusicWidget players={room?.players ?? []} /></Slot>
        <Slot><RadioWidget /></Slot>
        <Slot><RecipesTile /></Slot>
        <Slot><TimerWidget /></Slot>
      </div>
    </section>
  );
}

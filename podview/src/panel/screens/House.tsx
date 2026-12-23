// »Huset« (owner, 23 Dec: a teaser): the family's house to look around in. Three fingers to the right on Hjem open it
// (panel/three-fingers.ts); nothing else on the wall leads here, and nothing here controls a device. A room glows
// when its lights are on, as Home Assistant says it; every other room is quiet dots. The car stands where the plan
// has it while Home Assistant has one and it is not driving; nothing tells whether it is at home, so nothing here
// says so.
import {useReducedMotion} from 'motion/react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {useHouse} from '../../lib/ha/house';
import type {HousePlan} from '../../lib/ha/house';
import {Chip, Choices, cx, Glyph, TapButton} from '../../ui';
import {currentScreen, useNav} from '../nav';
import {useLightRooms} from './light-session';
import {buildHouse} from './house-model';
import {stageHouse} from './house-stage';
import type {CarSeen} from './house-stage';
import {driving, useVehicle} from './vehicle-tile';

/** A read shorter than this shows nothing of itself. */
const WAIT_MS = 600;

export function HouseScreen() {
  const open = useNav(state => currentScreen(state) === 'house');
  const {house, failed, connected} = useHouse(open);
  return (
    <section id="house-view" aria-label="Huset" data-daylight=""
      className="relative flex min-h-0 flex-1 flex-col bg-pv-bg font-pv text-pv-ink"
      data-state={house?.is ?? (connected ? (failed ? 'failed' : 'reading') : 'offline')}>
      {house?.is === 'plan' ? <HouseSheet plan={house.plan} />
        : house?.is === 'none' ? <Quiet title="Jeres hus mangler"
          text="Vælg filen i Home Assistant: Indstillinger → Enheder og tjenester → PodVoice → Konfigurer → Husets plan." />
        : house?.is === 'old' ? <Quiet title="Huset er ikke klar"
          text="PodVoice i Home Assistant skal opdateres først." />
        : !connected ? <Quiet title="Huset kan ikke hentes lige nu" text="Der er ingen forbindelse til Home Assistant." />
        : failed ? <Quiet title="Huset kan ikke hentes lige nu" text="Gå tilbage, og prøv igen om lidt." />
        : <Waiting />}
    </section>
  );
}

function Quiet({title, text}: {title: string; text: string}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 pb-16 text-center" role="status">
      <span className="grid size-24 place-items-center rounded-full bg-pv-surface text-pv-ink-3">
        <Glyph name="house" size={40} />
      </span>
      <div className="grid justify-items-center gap-2">
        <p className="m-0 text-pv-title font-bold">{title}</p>
        <p className="m-0 max-w-full text-balance text-pv-body text-pv-ink-2">{text}</p>
      </div>
    </div>
  );
}

function Waiting() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => { setLate(true); }, WAIT_MS);
    return () => { window.clearTimeout(timer); };
  }, []);
  return late ? <p className="m-auto pb-16 text-pv-body text-pv-ink-3" role="status">Henter huset …</p> : null;
}

const NAME = 'absolute top-0 left-0 whitespace-nowrap transition-opacity duration-200 data-[away]:opacity-0 ' +
  'pointer-events-none will-change-transform motion-reduce:transition-none';
const FADE = 'pointer-events-none absolute z-[1] block from-pv-bg to-pv-bg/0';
const ALL = 'all';

const called = (name: string) => name.trim().toLocaleLowerCase('da-DK');

/** How bright each room of the plan is (0-1): the Home Assistant room of the same name with its lights on. Null for
 *  dark, for unknown and for a name that is no room, or two, there: never a guess. */
function useRoomLight(names: readonly string[]): (number | null)[] {
  const {models, stale} = useLightRooms(false);
  return names.map(name => {
    const [model, another] = models.filter(room => called(room.name) === called(name));
    if (stale || !model || another || model.state !== 'taendt') return null;
    return (model.level ?? 100) / 100;
  });
}

/** The car for its place by the house. */
function useParkedCar(): CarSeen | null {
  const {car, link} = useVehicle();
  if (!car || driving(car)) return null;
  return link.connected && car.status === 'observed' && car.data ? 'known' : 'unknown';
}

function HouseSheet({plan}: {plan: HousePlan}) {
  const house = useMemo(() => buildHouse(plan), [plan]);
  const reduced = useReducedMotion() ?? false;
  const still = useRef(reduced);
  useEffect(() => { still.current = reduced; }, [reduced]);
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const names = useRef<(HTMLElement | null)[]>([]);
  const storeys = useRef<(HTMLElement | null)[]>([]);
  const keys = useRef<HTMLDivElement>(null);
  const stage = useRef<ReturnType<typeof stageHouse> | null>(null);
  const [storey, setStorey] = useState<number | null>(null);
  const car = useParkedCar();
  const first = useRef(car);
  useEffect(() => {
    if (!area.current || !canvas.current) return;
    const made = stageHouse(house, {area: area.current, canvas: canvas.current,
      rooms: names.current.slice(0, house.rooms.length), storeys: storeys.current.slice(0, house.storeys.length),
      still: () => still.current, onStorey: setStorey,
      keys: keys.current, car: first.current});
    stage.current = made;
    return () => {
      made.destroy();
      stage.current = null;
    };
  }, [house]);
  useEffect(() => {
    first.current = car;
    stage.current?.car(car);
  }, [car, house]);
  const levels = useRoomLight(house.rooms.map(room => room.name));
  const light = JSON.stringify(levels);
  useEffect(() => { stage.current?.light(JSON.parse(light) as (number | null)[]); }, [light, house]);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={area} id="house" data-car={house.car && car ? car : undefined}
        className="relative min-h-0 flex-1 touch-none overflow-hidden select-none">
        <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 block size-full" />
        {house.storeys.map((storey, index) => (
          <span key={index} ref={node => { storeys.current[index] = node; }} data-storey=""
            className={cx(NAME, 'text-[17px] font-bold text-pv-ink-3')}>{storey.name}</span>
        ))}
        {/* A finger touches the room itself; the keys are for a keyboard and VoiceOver. */}
        {house.rooms.map((room, index) => (
          <TapButton key={index} ref={node => { names.current[index] = node; }} data-room={String(index)}
            onPress={() => {
              const made = stage.current;
              made?.showRoom(made.room() === index ? null : index);
            }}
            data-lit={levels[index] === null ? undefined : ''}
            className={cx(NAME, 'm-0 rounded-[10px] border-0 bg-pv-bg/85 px-2 py-0.5 text-[17px] font-semibold',
              'text-pv-ink outline-none data-[focus-visible]:outline-2 data-[focus-visible]:outline-pv-ink',
              'data-[near]:text-pv-title data-[near]:font-bold')}>{room.name}</TapButton>
        ))}
        {/* Brought closer, the house never ends in a cut. */}
        <i aria-hidden="true" className={cx(FADE, 'inset-x-0 top-0 h-6 bg-linear-to-b')} />
        <i aria-hidden="true" className={cx(FADE, 'inset-x-0 bottom-0 h-6 bg-linear-to-t')} />
        <i aria-hidden="true" className={cx(FADE, 'inset-y-0 left-0 w-6 bg-linear-to-r')} />
        <i aria-hidden="true" className={cx(FADE, 'inset-y-0 right-0 w-6 bg-linear-to-l')} />
      </div>
      {house.storeys.length > 1 ? (
        <div ref={keys} className="absolute right-6 bottom-6 z-[2]">
          <Choices<string> aria-label="Etage" className="flex flex-col items-stretch gap-2"
            value={storey === null ? ALL : String(storey)}
            onChange={next => { stage.current?.showStorey(next === ALL ? null : Number(next)); }}>
            {/* As they lie: the uppermost first. */}
            {house.storeys.map((item, index) => (
              <Chip key={index} id={String(index)} data-storey-key={String(index)} className="bg-pv-surface">
                {item.name}
              </Chip>
            )).reverse()}
            <Chip id={ALL} data-storey-key={ALL} className="bg-pv-surface">Hele huset</Chip>
          </Choices>
        </div>
      ) : null}
    </div>
  );
}

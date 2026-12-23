// The wall one practises on: Hjem, its pages, the player and a ringing timer, from the panel's own parts and made-up
// data. All still to a finger (inert), and none of it reaches Home Assistant. What moves under a hand is feel.ts's.
import {AnimatePresence, motion, useMotionValue, useReducedMotion} from 'motion/react';
import type {MotionValue} from 'motion/react';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {useStore} from 'zustand';
import {TRANSITION} from '../../lib/motion/tokens';
import {Button, CheckRow, cx, DeviceRow, EventList, Glyph, HeroArcs, HeroBig, HeroCar, OptionsCard, Player, QueueCard,
  QueueRow, Slider, StatusHero, Widget} from '../../ui';
import type {EventItem, GlyphName, WidgetProps} from '../../ui';
import {CoverArt} from '../../ui/Cover';
import {WeatherDays, WeatherHero} from '../../ui/Weather';
import {COVER, Feel} from './feel';
import {PAGES, placeIn, SONGS, STATIONS} from './practice';
import type {PageId, Practice, Snapshot} from './practice';
import type {Kind} from './wall';

const ARTIST = 'Havneøen';
const TONES = ['#433571', '#1B7A78', '#C9533A', '#246684', '#9A365F', '#26364A'] as const;
const nothing = () => undefined;

// ---- what a hand can hold

function Thing({id, kind = 'plain', part, dot, round = 'rounded-pv-widget', className, children}: {id: string;
  kind?: Kind; part?: string; dot: string; round?: string; className?: string; children: ReactNode}) {
  return (
    <div data-hand={id} data-kind={kind} data-part={part}
      className={cx('min-h-0 min-w-0', dot, className ?? 'relative')}>
      <div data-hand-body="" className="relative isolate size-full">
        {children}
        <i data-hand-veil="" className={cx('pointer-events-none absolute -inset-px z-10 block opacity-0', round,
          part === 'alarm' ? 'bg-[#17171A]' : 'bg-[#E9E7E2]')} />
      </div>
    </div>
  );
}

// ---- Hjem

const HOURS = ([['17.00', 'rain', '6°'], ['18.00', 'cloud', '7°'], ['19.00', 'cloud', '8°'], ['20.00', 'rain', '9°'],
  ['21.00', 'cloud', '10°']] as const).map(([time, glyph, value]) => ({time, glyph, value}));

function Tile({id, amount = false, dot, className, widget}: {id: string; amount?: boolean; dot: string;
  className?: string; widget: WidgetProps}) {
  return (
    <Thing id={id} kind={amount ? 'amount' : 'plain'} dot={dot} className={cx('relative', className)}>
      <Widget {...widget} />
    </Thing>
  );
}

function Home({lamps, timer, steps, music}: Snapshot) {
  const light = Math.max(...lamps);
  const station = music.list === 'stations' ? STATIONS[placeIn('stations', music.at)] : null;
  const step = Math.min(steps + 1, STEPS.length);
  return (
    <div className="grid auto-rows-[220px] grid-flow-row-dense grid-cols-[repeat(4,172px)] gap-4">
      <Tile id="weather" className="col-span-2 row-span-2" dot="[--hand-dot:var(--color-pv-weather-dot)]"
        widget={{kind: 'vejr', state: 'frisk', big: '7°', prim: 'Let skyet', ctx: 'Højst 10° · lavest 6°',
          hours: HOURS}} />
      <Tile id="robot" className="col-span-2" dot="[--hand-dot:var(--color-pv-robot-dot)]"
        widget={{kind: 'robot', state: 'oplader', prim: 'I basen', ctx: 'Batteri 87 %'}} />
      <Tile id="lights" amount dot="[--hand-dot:var(--color-pv-light-dot)]"
        widget={{kind: 'lys', state: light ? 'taendt' : 'slukket', prim: light ? `${String(light)} %` : 'Slukket',
          ctx: light ? 'Tændt' : 'Hele rummet'}} />
      <Tile id="car" dot="[--hand-dot:var(--color-pv-car-parked)]"
        widget={{kind: 'tesla', state: 'laast', prim: '71 %', ctx: 'Låst', level: 0.71}} />
      <Tile id="queue" className="col-span-2 row-span-2" dot="[--hand-dot:var(--color-pv-music-dot)]"
        widget={{kind: 'musik', state: 'forslag', size: 'L', label: 'Musik', prim: 'Kø',
          ctx: `${String(SONGS.length)} sange`,
          musicRows: SONGS.slice(1, 4).map(name => ({name, uri: name, artwork: null}))}} />
      <Tile id="tasks" dot="[--hand-dot:var(--color-pv-tasks-dot)]"
        widget={{kind: 'pligter', state: 'aktiv', prim: '5 tilbage', ctx: '3 af 8 klaret'}} />
      <Tile id="recipe" dot="[--hand-dot:var(--color-pv-recipe-ring)]"
        widget={{kind: 'opskrift', state: 'igang', label: 'Opskrift', prim: PAGES.recipe, tile: 'recipe',
          ctx: `Trin ${String(step)} af ${String(STEPS.length)}`, steps: {total: STEPS.length, current: step}}} />
      <Tile id="timer" dot="[--hand-dot:#C9533A]"
        widget={timer === null ? {kind: 'timer', state: 'start', prim: '0:05', ctx: 'Prøv en alarm'}
          : {kind: 'timer', state: 'koerer', ctx: 'Tæller ned', ring: Math.min(1, timer / 5),
            prim: `${String(Math.floor(timer / 60))}:${String(timer % 60).padStart(2, '0')}`}} />
      <Tile id="radio" dot="[--hand-dot:#6B4FA0]"
        widget={{kind: 'radio', state: station ? 'spiller' : 'vaelg', prim: station ?? 'Vælg station', tile: 'radio',
          ctx: station ? 'Spiller' : `${String(STATIONS.length)} stationer`, ctxLines: 2}} />
    </div>
  );
}

// ---- the pages

const WEATHER_HOURS = HOURS.map(({time, glyph, value}) => ({id: time, time, icon: glyph, temperature: value,
  condition: glyph === 'rain' ? 'Regn' : 'Skyet', rain: glyph === 'rain' ? '0,4 mm' : '', wind: '4 m/s',
  windDegrees: 60, label: `${time}, ${value}`}));
const DAYS = ([['I morgen', 'rain', '5°', '9°', 20, 50], ['Lørdag', 'cloud', '4°', '8°', 10, 50],
  ['Søndag', 'cloud', '3°', '8°', 0, 60], ['Mandag', 'rain', '4°', '7°', 10, 40],
  ['Tirsdag', 'cloud', '6°', '11°', 35, 60]] satisfies [string, GlyphName, string, string, number, number][])
  .map(([day, icon, low, high, start, length]) => ({id: day, day, icon, low, high, start, length,
    condition: icon === 'rain' ? 'Regn' : 'Skyet', label: day}));
const LAMPS = ['Over bordet', 'Vinduet', 'Køkkenbordet', 'Reolen'] as const;
const STEPS = ['Bland gær og lunkent vand', 'Ælt dejen i ti minutter', 'Lad den hæve en time', 'Form otte boller',
  'Lad dem hæve igen', 'Bag dem i tolv minutter'] as const;
const events = (rows: readonly (readonly [string, string])[]): EventItem[] =>
  rows.map(([title, detail], index) => ({key: String(index), title, detail}));
const TRIPS = events([['Gjorde rent', 'I dag 10.20 · 48 m²'], ['Kørte til basen', 'I dag 11.05'],
  ['Gjorde rent', 'I går 10.20 · 46 m²'], ['Kørte til basen', 'I går 11.02']]);
const TASKS = events([['Tøm opvaskeren', 'I dag'], ['Vand planterne', 'I dag'], ['Skraldet ud', 'I dag'],
  ['Støv af', 'I morgen'], ['Skift sengetøj', 'Lørdag']]);

function Log({rows}: {rows: EventItem[]}) {
  return <OptionsCard className="py-5"><EventList rows={rows} more={false} onMore={nothing} /></OptionsCard>;
}

const ROW = 'rounded-[18px]';
function Row({id, dot = '[--hand-dot:#5F5E5A]', kind = 'plain', children}: {id: string; dot?: string; kind?: Kind;
  children: ReactNode}) {
  return (
    <Thing id={id} part="list" dot={dot} round={ROW} kind={kind}>
      <div className={cx('bg-pv-surface', ROW)}>{children}</div>
    </Thing>
  );
}

function Songs({list, names, line, at, playing}: {list: string; names: readonly string[]; line: string;
  at: number | null; playing: boolean}) {
  return (
    <QueueCard heading={line}>
      {names.map((name, index) => (
        <Row key={name} id={`${list}-${String(index)}`} dot="[--hand-dot:var(--color-pv-music-dot)]">
          <QueueRow title={name} artist={line} label={name} line={index > 0 && index !== at && index - 1 !== at}
            mark={index === at ? playing ? 'playing' : 'paused' : null} />
        </Row>
      ))}
    </QueueCard>
  );
}

function Page({id, state}: {id: PageId; state: Snapshot}) {
  const {music, playing, lamps, steps} = state;
  switch (id) {
    case 'weather': return (
      <div className="flex flex-col gap-8">
        <Thing id="weather-now" dot="[--hand-dot:var(--color-pv-weather-dot)]">
          <WeatherHero place="Hjemme" big="7°" line="Let skyet" advice={{state: 'none'}} sub="Højst 10° · Lavest 6°"
            tone="partlycloudy" hours={WEATHER_HOURS} hoursLabel="Timeprognose" />
        </Thing>
        <Thing id="weather-days" dot="[--hand-dot:var(--color-pv-weather-dot)]">
          <WeatherDays days={DAYS} credit="" /></Thing>
      </div>
    );
    case 'queue': return <Songs list="song" names={SONGS} line={ARTIST} playing={playing}
      at={music.list === 'songs' ? placeIn('songs', music.at) : null} />;
    case 'radio': return <Songs list="station" names={STATIONS} line="Radio" playing={playing}
      at={music.list === 'stations' ? placeIn('stations', music.at) : null} />;
    case 'lights': return (
      <OptionsCard>
        {LAMPS.map((name, index) => {
          const level = lamps[index] ?? 0;
          return (
            <Row key={name} id={`lamp-${String(index)}`} kind="amount" dot="[--hand-dot:var(--color-pv-light-dot)]">
              <div className="px-3">
                <DeviceRow tone="lys" name={name} status={level ? 'Tændt' : 'Slukket'} dot={level ? 'on' : 'off'}
                  power={{'aria-label': name, isSelected: level > 0, onChange: nothing}}>
                  <Slider variant="kit" tone="lys" compact label={name} value={level} onCommit={nothing}
                    format={value => `${String(value)} %`} />
                </DeviceRow>
              </div>
            </Row>
          );
        })}
      </OptionsCard>
    );
    case 'recipe': return (
      <OptionsCard>
        {STEPS.map((text, index) => (
          <Row key={text} id={`step-${String(index)}`} dot="[--hand-dot:var(--color-pv-recipe-ring)]">
            <div className="py-2"><CheckRow amount={`Trin ${String(index + 1)}`} text={text} isSelected={index < steps}
              onChange={nothing} /></div>
          </Row>
        ))}
      </OptionsCard>
    );
    // Starting a robot, opening a car and ticking off what others rely on are not done from across a room.
    case 'robot': return (
      <div className="flex flex-col gap-8">
        <StatusHero variant="robot" surface="robot" eyebrow="Ved basen" title="I basen" sub="Batteri 87 %"
          art={<HeroArcs className="fill-pv-robot-dot opacity-40" />} />
        <Log rows={TRIPS} />
      </div>
    );
    case 'car': return (
      <StatusHero variant="robot" size="L" surface="tesla" eyebrow="Model Y" title="Låst" sub="313 km"
        art={<HeroCar level={0.71} tone="parked" clearFoot scale={0.92} className="bottom-[126px]" />}
        big={<HeroBig size="L" value="71" />} />
    );
    case 'tasks': return <Log rows={TASKS} />;
  }
}

function PageLayer({id, state, onReady}: {id: PageId; state: Snapshot;
  onReady: (id: PageId, x: MotionValue<number>) => void}) {
  const x = useMotionValue(0);
  const reduced = useReducedMotion() ?? false;
  useLayoutEffect(() => { onReady(id, x); }, [id, x, onReady]);
  return (
    // Home, it goes on to the right from where the hand left it.
    <motion.div data-hand-layer={id} className="absolute inset-0 bg-pv-bg" style={{x}} initial={{opacity: 0}}
      animate={{opacity: 1}} exit={reduced ? {opacity: 0} : {x: 800}}
      transition={reduced ? TRANSITION.reduced : {...TRANSITION.nav, opacity: TRANSITION.fade}}>
      <Thing id="back" part="top" dot="[--hand-dot:#5F5E5A]" round="rounded-pv-l"
        className="absolute top-4 left-[84px] h-16 w-fit">
        <span className={cx('flex h-16 items-center gap-3.5 rounded-pv-l bg-pv-bg pr-5 pl-2.5',
          'text-[22px] font-semibold tracking-[-0.01em]')}>
          <span className="flex size-11 items-center justify-center rounded-pv-s bg-pv-surface shadow-pv-key">
            <Glyph name="back" size={22} stroke={2} /></span>
          {PAGES[id]}
        </span>
      </Thing>
      <Scroller><Page id={id} state={state} /></Scroller>
    </motion.div>
  );
}

function Scroller({children}: {children: ReactNode}) {
  return (
    <div data-hand-scroll="" className={cx('absolute inset-x-0 top-[88px] bottom-0 overflow-y-auto px-6 pt-4 pb-32',
      '[scrollbar-width:none]')}>{children}</div>
  );
}

// ---- the player and the alarm

function Music({playing, volume, music: {list, at}}: Snapshot) {
  const own = placeIn(list, at);
  const shown = {'aria-label': 'Køkkenalrum', label: 'Køkkenalrum', onPress: nothing};
  const level = {value: volume, disabled: false, onCommit: nothing, onMute: nothing};
  return (
    <Thing id="player" kind="music" part="player" dot="[--hand-dot:#433571]" round="rounded-pv-hero"
      className="absolute top-[104px] left-[784px] h-[692px] w-[372px]">
      {list === 'stations' ? (
        <Player mode="radio" picker={shown} playing={playing} volume={level} onToggle={nothing}
          radio={{station: STATIONS[own] ?? '', line: 'Radio', live: playing ? 'direkte' : 'stoppet'}} />
      ) : (
        <>
          <Player mode="mine" picker={shown} title={SONGS[own] ?? ''} artist={ARTIST} playing={playing} volume={level}
            tone={TONES[own % TONES.length] ?? null} progress={{position: '1:12', duration: '3:40', fraction: 0.33}}
            onToggle={nothing} onPrevious={nothing} onNext={nothing} />
          {/* The covers beside it wait at its sides, for a hand that pulls. */}
          <div className="absolute overflow-hidden rounded-pv-s transition-transform duration-(--duration-pv-quick)"
            style={{left: COVER.x, top: COVER.y, width: COVER.size, height: COVER.size,
              transform: playing ? 'none' : 'scale(.95)'}}>
            <div data-hand-covers="" className="absolute inset-0 will-change-transform">
              {[-1, 0, 1].map(step => (
                <div key={at + step} className="absolute inset-y-0"
                  style={{left: step * COVER.size, width: COVER.size}}>
                  <CoverArt title={SONGS[placeIn('songs', at + step)] ?? ''} /></div>
              ))}
            </div>
          </div>
        </>
      )}
    </Thing>
  );
}

// As the real alarm (panel/TimerAlarm.tsx), which also rings.
function Alarm() {
  const reduced = useReducedMotion() ?? false;
  return (
    <motion.div data-hand-layer="alarm" data-darkest=""
      className="absolute inset-0 bg-pv-ink text-center text-pv-on-dark" initial={{opacity: 0}} animate={{opacity: 1}}
      exit={{opacity: 0}} transition={reduced ? TRANSITION.reduced : TRANSITION.fade}>
      <span className={cx('absolute inset-0 bg-[url(/assets/timer/alarm-material.svg)] bg-[length:1180px_820px]',
        'bg-center bg-no-repeat opacity-80 [mask-image:radial-gradient(60%_70%_at_50%_46%,transparent_35%,#000)]')} />
      <div className="absolute inset-x-0 top-[150px] flex flex-col items-center gap-3">
        <small className="text-[20px] leading-6 font-semibold text-pv-on-dark-3">Timer · øvelse</small>
        <span className="text-[88px] leading-none font-[800] tracking-[-0.04em]">Tiden er gået</span>
        <strong className="mt-2 text-[64px] leading-none font-semibold tracking-[-0.04em]">0:00</strong>
      </div>
      <div className="absolute inset-x-0 bottom-[120px] flex justify-center gap-4">
        <Thing id="stop" part="alarm" dot="[--hand-dot:#C9533A]" round="rounded-pv-pill">
          <Button variant="alarm" className="h-[88px] min-w-[280px] gap-3.5 px-10 text-[26px] leading-none font-[800]">
            <Glyph name="stop" size={28} />Stop alarm</Button></Thing>
        <Thing id="more" part="alarm" dot="[--hand-dot:#8C8A85]" round="rounded-pv-pill">
          <Button variant="moerk" className="h-[88px] min-w-[200px] px-8 text-[24px] leading-none font-bold">
            +1 min</Button></Thing>
      </div>
    </motion.div>
  );
}

// ---- the wall

const CANVAS = 'pointer-events-none absolute inset-0 size-full';

export function PracticeWall({practice}: {practice: Practice}) {
  const root = useRef<HTMLDivElement>(null);
  const under = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const feel = useRef<Feel | null>(null);
  const pages = useRef(new Map<PageId, MotionValue<number>>());
  const reduced = useReducedMotion() ?? false;
  const state = useStore(practice.store);
  const {page, ringing} = state;
  const [ready] = useState(() => (id: PageId, x: MotionValue<number>) => {
    pages.current.set(id, x);
    feel.current?.bind(id, x);
  });
  useEffect(() => {
    if (!root.current || !under.current || !over.current) return;
    // The graphics chip's canvas is given back with the page, and cannot be used twice.
    const glass = document.createElement('canvas');
    glass.className = cx(CANVAS, 'z-40');
    root.current.append(glass);
    const made = new Feel(root.current, practice, {under: under.current, over: over.current, glass, still: reduced});
    feel.current = made;
    const open = practice.store.getState().page;
    const x = open && pages.current.get(open);
    if (open && x) made.bind(open, x);
    let frame = requestAnimationFrame(function next(now) {
      made.tick(now);
      frame = requestAnimationFrame(next);
    });
    const observer = new ResizeObserver(() => { made.touch(); });
    observer.observe(root.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      feel.current = null;
      made.close();
      glass.remove();
    };
  }, [practice, reduced]);
  // Whatever was drawn anew may stand elsewhere.
  useLayoutEffect(() => { feel.current?.touch(); });
  return (
    <div ref={root} inert aria-hidden="true" className="absolute inset-0 isolate overflow-hidden" data-hand-wall="">
      <div className="absolute inset-y-0 left-0 w-[772px] overflow-hidden">
        <div data-hand-layer="home" className="absolute inset-0"><Scroller><Home {...state} /></Scroller></div>
        <AnimatePresence initial={false}>
          {page ? <PageLayer key={page} id={page} state={state} onReady={ready} /> : null}
        </AnimatePresence>
      </div>
      <Music {...state} />
      <AnimatePresence>{ringing ? <Alarm key="alarm" /> : null}</AnimatePresence>
      <canvas ref={under} className={cx(CANVAS, 'z-20')} />
      <canvas ref={over} className={cx(CANVAS, 'z-40')} />
    </div>
  );
}

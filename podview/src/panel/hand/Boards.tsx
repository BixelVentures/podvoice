// What the hand works on: the practice music and tiles, on the practice board, on a copy of Hjem and on the test's
// board. All made up, all still to a finger (inert), and none of it reaches Home Assistant.
import {useReducedMotion} from 'motion/react';
import {useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {useStore} from 'zustand';
import {cx, Glyph, Widget, widgetLook} from '../../ui';
import type {GlyphName} from '../../ui';
import {CoverArt} from '../../ui/Cover';
import {Feel} from './feel';
import type {Session} from './session';
import {MUSIC} from './stage';
import {nameOf} from './words';

const SONGS = ['Aftensol', 'Grønne bakker', 'Blå time', 'Rolig vind', 'Første sne'] as const;
const ARTIST = 'Øvemusik';
export const songAt = (track: number) => SONGS[((track % SONGS.length) + SONGS.length) % SONGS.length] ?? SONGS[0];

const HOURS = [['12.00', 'rain', '7°'], ['13.00', 'cloud', '8°'], ['14.00', 'cloud', '9°'], ['15.00', 'rain', '9°'],
  ['16.00', 'cloud', '10°']].map(([time, glyph, value]) => ({time, glyph, value}));
/** The tiles, by what the aim calls them. */
const TILES = {
  weather: {kind: 'vejr', state: 'frisk', glyph: 'cloud', surface: 'bg-pv-weather',
    dots: '[--hand-dot:var(--color-pv-weather-dot)]',
    sample: {big: '8°', prim: 'Let skyet', ctx: 'Højst 10° · lavest 6°', hours: HOURS}},
  robot: {kind: 'robot', state: 'oplader', glyph: 'robot', surface: 'bg-pv-robot',
    dots: '[--hand-dot:var(--color-pv-robot-dot)]',
    sample: {prim: 'I basen', ctx: 'Batteri 87 %'}},
  lights: {kind: 'lys', state: 'taendt', glyph: 'bulb', surface: 'bg-pv-light',
    dots: '[--hand-dot:var(--color-pv-light-dot)]',
    sample: {prim: 'Tændt', ctx: 'Hyggelys'}},
  car: {kind: 'tesla', state: 'laast', glyph: 'car', surface: 'bg-pv-tesla',
    dots: '[--hand-dot:var(--color-pv-car-parked)]',
    sample: {prim: '71 %', ctx: 'Låst', level: 0.71}},
  tasks: {kind: 'pligter', state: 'aktiv', glyph: 'check', surface: 'bg-pv-tasks',
    dots: '[--hand-dot:var(--color-pv-tasks-dot)]',
    sample: {prim: '5 tilbage', ctx: '3 af 8 klaret'}},
  recipes: {kind: 'opskrift', state: 'katalog', glyph: 'recipe', surface: 'bg-pv-recipe',
    dots: '[--hand-dot:var(--color-pv-recipe-ring)]',
    sample: {prim: '9 opskrifter', ctx: '5 kategorier', tile: 'recipe'}},
  picks: {kind: 'musik', state: 'tom', glyph: 'music', surface: 'bg-pv-music',
    dots: '[--hand-dot:var(--color-pv-music-dot)]',
    sample: {prim: 'Morgenjazz', ctx: 'Til onsdag morgen', tile: 'music'}},
} as const satisfies Record<string, {kind: string; state: string; glyph: GlyphName; surface: string; dots: string;
  sample: object}>;
const MUSIC_DOTS = '[--hand-dot:var(--color-pv-music-dot)]';
export type TileId = keyof typeof TILES;
export const TEST_TILES: readonly TileId[] = ['lights', 'tasks', 'recipes', 'car'];

// Something to aim at: the shadow and the light over it are the feel's own (feel.ts).
function Aim({id, className, round, dots, children}: {id: string; className?: string; round: string; dots: string;
  children: ReactNode}) {
  return (
    <div data-hand={id} className={cx('relative', dots, className)}>
      <div data-hand-body="" className="relative size-full will-change-transform">
        <div data-hand-shadow="" className={cx('absolute inset-0 opacity-0 shadow-pv-overlay', round)} />
        {children}
        <div data-hand-light="" className={cx('pointer-events-none absolute inset-0 opacity-0', round)} />
      </div>
    </div>
  );
}

function Tile({id, className}: {id: TileId; className?: string}) {
  const {kind, state, sample, dots} = TILES[id];
  return (
    <Aim id={id} round="rounded-pv-widget" dots={dots} className={className ?? ''}>
      <Widget {...{kind, state, ...sample} as Parameters<typeof Widget>[0]} />
    </Aim>
  );
}

// On the boards with the hand over them the words stand above the cover, clear of the hand; on Hjem they are below.
function Music({track, playing, cover, above = false}: {track: number; playing: boolean; cover: number;
  above?: boolean}) {
  const width = {width: Math.max(cover, 300)};
  return (
    <div className={cx('flex size-full items-center', above ? 'flex-col-reverse justify-end' : 'flex-col')}>
      {/* The neighbours wait at the sides and fade out at the edge. */}
      <div data-hand-strip="" className="relative w-full shrink-0 overflow-hidden" style={{height: cover + 24,
        maskImage: 'linear-gradient(90deg, transparent, #000 11%, #000 89%, transparent)',
        WebkitMaskImage: 'linear-gradient(90deg, transparent, #000 11%, #000 89%, transparent)'}}>
        {[-2, -1, 0, 1, 2].map(step => {
          const at = track + step;
          return (
            <div key={at} data-hand-cover={at}
              className="absolute top-3 overflow-hidden rounded-pv-l will-change-transform"
              style={{width: cover, height: cover, left: `calc(50% - ${String(cover / 2)}px)`}}>
              <CoverArt title={songAt(at)} />
            </div>
          );
        })}
      </div>
      <div className={cx('flex h-10 shrink-0 items-center gap-3', above ? 'mb-1' : 'order-last mt-4')} style={width}>
        <Glyph name="volume" size={22} stroke={1.7} className="text-pv-ink-3" />
        <div data-hand-volume="" className="h-1.5 flex-1 overflow-hidden rounded-pv-pill bg-pv-ink/12">
          <i className="block h-full w-[30%] bg-pv-ink" />
        </div>
      </div>
      <div className={cx('flex shrink-0 items-center justify-between gap-4', above ? 'mb-1' : 'mt-3')} style={width}>
        <div className="min-w-0">
          <p className="m-0 truncate text-2xl leading-[30px] font-extrabold tracking-[-0.015em]">{songAt(track)}</p>
          <p className="m-0 text-[17px] leading-6 text-pv-ink-3">{ARTIST}</p>
        </div>
        <span className="flex size-14 shrink-0 items-center justify-center rounded-pv-pill bg-pv-ink text-pv-on-dark">
          <Glyph name={playing ? 'pause' : 'play'} size={22} />
        </span>
      </div>
    </div>
  );
}

// The opened tile, over the board. Its words are the tile's own, larger.
function Opened({id, className}: {id: string | null; className: string}) {
  const tile = id !== null && id in TILES ? TILES[id as TileId] : null;
  const look = tile ? widgetLook(tile.kind, tile.state as never) : null;
  return (
    <div data-hand-page="" className={cx('invisible absolute flex flex-col overflow-hidden rounded-pv-hero p-10',
      'shadow-pv-overlay will-change-transform', tile?.surface ?? 'bg-pv-surface', className)}>
      {tile ? (
        <>
          <span className="flex items-center gap-3 text-[28px] font-bold">
            <Glyph name={tile.glyph} size={32} stroke={1.7} />{nameOf(id ?? '')}</span>
          <span className={cx('mt-6 text-[72px] leading-none font-extrabold tracking-[-0.03em]', look?.prim)}>
            {tile.sample.prim}</span>
          <span className="mt-3 text-2xl text-pv-ink-2">{tile.sample.ctx}</span>
          <span className="mt-auto flex gap-4">
            {[0, 1, 2].map(card => <i key={card} className="block h-40 flex-1 rounded-pv-l bg-pv-surface/70" />)}
          </span>
        </>
      ) : null}
    </div>
  );
}

export type BoardKind = 'practice' | 'home' | 'test';

const GRID: readonly {id: TileId; at: string}[] = [
  {id: 'weather', at: 'col-span-2 row-span-2'}, {id: 'robot', at: 'col-span-2'}, {id: 'lights', at: ''},
  {id: 'car', at: ''}, {id: 'picks', at: 'col-span-2'}, {id: 'tasks', at: ''}, {id: 'recipes', at: ''},
];

/** A board, with the dotted hand over it. */
export function Board({kind, session, hand, className}: {kind: BoardKind; session: Session; hand: boolean;
  className?: string}) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const feel = useRef<Feel | null>(null);
  const reduced = useReducedMotion() ?? false;
  const {track, playing, open} = useStore(session.store);
  // The last page stays while it closes.
  const [page, setPage] = useState(open);
  if (open !== null && open !== page) setPage(open);
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const made = new Feel(node, session, canvas.current, {still: reduced, pointer: kind !== 'practice'});
    feel.current = made;
    session.show();
    let frame = requestAnimationFrame(function next(now) {
      made.tick(now);
      frame = requestAnimationFrame(next);
    });
    const observer = new ResizeObserver(() => { made.measure(); });
    observer.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [session, reduced, kind]);
  useEffect(() => { if (feel.current) feel.current.showHand = hand; }, [hand, session, reduced, kind]);
  const music = (cover: number, above = false) =>
    <Music track={track} playing={playing} cover={cover} above={above} />;
  return (
    <div ref={root} className={cx('relative', className)} data-hand-board={kind}>
      <div inert aria-hidden="true" className="size-full">
        {kind === 'practice' ? (
          <div className="flex size-full items-center justify-center gap-10 pb-24">
            <Aim id={MUSIC} round="rounded-pv-hero" dots={MUSIC_DOTS} className="h-[480px] w-[420px]">
              <div className="size-full pt-5">{music(300, true)}</div></Aim>
            {/* On a line with the cover's middle. */}
            <Tile id="lights" className="top-[46px] h-[220px] w-[172px]" />
          </div>
        ) : kind === 'home' ? (
          <div className="flex size-full gap-6">
            <div className="grid auto-rows-[220px] grid-cols-[repeat(4,172px)] gap-4">
              {GRID.map(({id, at}) => <Tile key={id} id={id} className={at} />)}
            </div>
            <Aim id={MUSIC} round="rounded-pv-widget" dots={MUSIC_DOTS} className="h-[692px] w-[372px]">
              <div className="size-full rounded-pv-widget bg-pv-surface pt-20 shadow-pv-edge">{music(268)}</div>
            </Aim>
          </div>
        ) : (
          <div className="flex size-full flex-col gap-4">
            <Aim id={MUSIC} round="rounded-pv-hero" dots={MUSIC_DOTS} className="min-h-0 w-full flex-1">
              <div className="size-full rounded-pv-hero bg-pv-surface pt-5 shadow-pv-edge">{music(280, true)}</div>
            </Aim>
            <div className="grid h-[220px] shrink-0 grid-cols-4 gap-4">
              {TEST_TILES.map(id => <Tile key={id} id={id} />)}
            </div>
          </div>
        )}
      </div>
      {/* On the practice board the sentence under it stays free. */}
      <Opened id={page} className={kind === 'practice' ? 'inset-x-6 top-6 bottom-32' : 'inset-0'} />
      <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-0 size-full"
        data-hand-dots="" />
    </div>
  );
}

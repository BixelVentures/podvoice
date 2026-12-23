import {beforeEach, describe, expect, it, vi} from 'vitest';
import {drawnHand, movement} from './poses';
import type {Key} from './poses';
import {FORGET_MS, Practice, RINGS_AFTER_MS} from './practice';
import type {Thing} from './wall';

const SIZE = 0.16;
const HAND = {x: 0.66, y: 0.5, size: SIZE};
const at = (dx = 0, dy = 0): Omit<Key, 't'> => ({...HAND, x: HAND.x + dx * SIZE, y: HAND.y + dy * SIZE});
const thing = (id: string, x: number, more: Partial<Thing> = {}): Thing =>
  ({id, kind: 'plain', x, y: 0, w: 100, h: 100, part: 'home', seen: true, ...more});
const HOME = [thing('weather', 0), thing('lights', 120, {kind: 'amount'}), thing('timer', 240), thing('queue', 360),
  thing('player', 480, {kind: 'music', part: 'player'})];

let practice: Practice;
let clock = 0;
const now = () => practice.store.getState();

const play = (...keys: Key[]) => {
  const {at: hand, end} = movement(keys);
  for (let t = 0; t <= end; t += 33) {
    const drawn = hand(t);
    practice.frame({now: clock += 33, aspect: 4 / 3,
      hands: drawn ? [{points: drawnHand(drawn), score: 0.95, side: 'right'}] : []});
  }
};
const wake = () => { play({t: 0, ...at()}, {t: 900, ...at()}); };
const grip = (dx = 0, dy = 0) => {
  play({t: 0, ...at()}, {t: 110, ...at(), pose: 'pinch'}, {t: 400, ...at(), pose: 'pinch'},
    {t: 900, ...at(dx, dy), pose: 'pinch'}, {t: 1100, ...at(dx, dy), pose: 'pinch'}, {t: 1210, ...at(dx, dy)},
    {t: 1600, ...at(dx, dy)}, {t: 2100, ...at()}, {t: 3100, ...at()});
};
const hold = (id: string) => {
  practice.wall.hold(id);
  wake();
};
const lose = (ms = 600) => {
  for (let t = 0; t < ms; t += 100) practice.frame({now: clock += 100, hands: [], aspect: 1});
};

beforeEach(() => {
  clock = 1000;
  practice = new Practice();
  practice.wall.place(HOME);
});

describe('Hjem', () => {
  it('begins with the player: a pinch is pause, and another plays again', () => {
    wake();
    expect(now()).toMatchObject({phase: 'awake', focus: 'player', playing: true});
    grip();
    expect(now().playing).toBe(false);
    grip();
    expect(now().playing).toBe(true);
  });

  it('volume follows the hand, and never by more than a fifth louder in one visit', () => {
    wake();
    const {volume} = now();
    grip(0, 0.2);
    expect(now().volume).toBeLessThan(volume);
    grip(0, -0.9);
    grip(0, -0.9);
    expect(now().volume).toBeLessThanOrEqual(volume + 20);
    expect(now().volume).toBeGreaterThan(volume);
  });

  it('pulled to the left comes the next song', () => {
    wake();
    grip(-0.35);
    expect(now().music.at).toBe(1);
  });

  it('a light is brighter when it is lifted', () => {
    hold('lights');
    const before = now().lamps;
    grip(0, -0.3);
    expect(now().lamps.every((lamp, index) => lamp > (before[index] ?? 0))).toBe(true);
    expect(now().page).toBeNull();
  });

  it('a tile opens, and home is where one came from', () => {
    hold('queue');
    grip();
    expect(now().page).toBe('queue');
    practice.wall.place([thing('back', 0, {part: 'top'}), thing('song-0', 120, {part: 'list'})]);
    expect(practice.wall.focus).toBe('song-0');
    grip(0.35);
    expect(now()).toMatchObject({page: null, focus: 'queue'});
  });

  it('remembers what one had for a while, then it is the player again', () => {
    hold('weather');
    lose();
    wake();
    expect(now().focus).toBe('weather');
    lose(FORGET_MS + 1500);
    wake();
    expect(now().focus).toBe('player');
  });
});

describe('a page', () => {
  it('a row in the queue plays', () => {
    hold('queue');
    grip();
    practice.wall.place([thing('back', 0, {part: 'top'}), thing('song-4', 120, {part: 'list'})]);
    hold('song-4');
    grip();
    expect(now()).toMatchObject({page: 'queue', music: {list: 'songs', at: 4}, playing: true});
  });

  it('pulled up and let go while it moves, it runs on; the next grip stops it', () => {
    const surface = {run: vi.fn(), stop: vi.fn(), follow: vi.fn()};
    practice.surface = surface;
    hold('queue');
    grip();
    practice.wall.place([thing('song-0', 120, {part: 'list'})]);
    wake();
    play({t: 0, ...at()}, {t: 110, ...at(), pose: 'pinch'}, {t: 400, ...at(), pose: 'pinch'},
      {t: 700, ...at(0, -0.8), pose: 'pinch'}, {t: 800, ...at(0, -1)}, {t: 1000, ...at(0, -1)});
    expect(surface.run).toHaveBeenCalledOnce();
    expect(surface.stop).toHaveBeenCalledTimes(2);
    expect(now().page).toBe('queue');
  });

  it('Tilbage goes home too', () => {
    hold('weather');
    grip();
    practice.wall.place([thing('back', 0, {part: 'top'})]);
    hold('back');
    grip();
    expect(now()).toMatchObject({page: null, focus: 'weather'});
  });
});

describe('the timer', () => {
  const ring = () => {
    hold('timer');
    grip();
    lose(RINGS_AFTER_MS + 1000);
  };

  it('rings, keeps the hold to itself, and is stopped with a pinch', () => {
    ring();
    expect(now()).toMatchObject({ringing: true, timer: 0});
    practice.wall.place([thing('stop', 0, {part: 'alarm'}), thing('more', 120, {part: 'alarm'})]);
    wake();
    expect(now().focus).toBe('stop');
    grip(0.5);
    expect(now().ringing).toBe(true);
    grip();
    expect(now()).toMatchObject({ringing: false, timer: null, focus: 'timer'});
  });

  it('takes nothing with it: what is held when it begins to ring is let go', () => {
    hold('timer');
    grip();
    practice.wall.hold('player');
    play({t: 0, ...at()}, {t: 110, ...at(), pose: 'pinch'}, {t: RINGS_AFTER_MS + 500, ...at(), pose: 'pinch'},
      {t: RINGS_AFTER_MS + 610, ...at()}, {t: RINGS_AFTER_MS + 1200, ...at()});
    expect(now()).toMatchObject({ringing: true, playing: true});
  });
});

it('looks for another hand when this one only hangs there', () => {
  play({t: 0, ...at(), pose: 'fist'}, {t: 1500, ...at(), pose: 'fist'});
  expect(practice.resting(clock)).toBe(false);
  play({t: 0, ...at(), pose: 'fist'}, {t: 800, ...at(), pose: 'fist'});
  expect(practice.resting(clock + 2000)).toBe(true);
});

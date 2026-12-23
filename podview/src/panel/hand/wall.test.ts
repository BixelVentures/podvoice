import {beforeEach, describe, expect, it} from 'vitest';
import {Wall} from './wall';
import type {Thing, Way} from './wall';

const thing = (id: string, x: number, y: number, w: number, h: number, more: Partial<Thing> = {}): Thing =>
  ({id, x, y, w, h, kind: 'plain', part: 'wall', seen: true, ...more});
// Hjem as it stands on the iPad.
const HOME = [
  thing('weather', 24, 104, 360, 456), thing('robot', 400, 104, 360, 220), thing('lights', 400, 340, 172, 220),
  thing('car', 588, 340, 172, 220), thing('music', 24, 576, 360, 456), thing('tasks', 400, 576, 172, 220),
  thing('recipes', 588, 576, 172, 220), thing('player', 784, 104, 372, 692, {kind: 'music', part: 'player'}),
];
let wall: Wall;
const walk = (...ways: Way[]) => ways.map(way => wall.step(way));

beforeEach(() => {
  wall = new Wall();
  wall.place(HOME);
  wall.hold('player');
});

describe('a step to the next thing', () => {
  it('takes what lies straight ahead, not what is nearest', () => {
    // The middle of the player is at the car's height.
    expect(walk('left')).toEqual(['car']);
    wall.hold('weather');
    expect(walk('right')).toEqual(['robot']);
  });

  it('stays on the line one came along, past things of other sizes', () => {
    wall.hold('recipes');
    expect(walk('left', 'left', 'up', 'right')).toEqual(['tasks', 'music', 'weather', 'robot']);
  });

  it('straight back is where one came from, always', () => {
    const back = {left: 'right', right: 'left', up: 'down', down: 'up'} as const;
    for (const from of HOME) {
      for (const way of Object.keys(back) as Way[]) {
        wall.hold(from.id);
        const to = wall.step(way);
        if (to) expect([from.id, way, wall.step(back[way])]).toEqual([from.id, way, from.id]);
      }
    }
  });

  it('stands still at an edge', () => {
    expect(walk('right')).toEqual([null]);
    expect(wall.focus).toBe('player');
  });

  it('never goes to something out of sight, except along its own list', () => {
    const row = (n: number, seen: boolean) => thing(`row${String(n)}`, 24, 100 + n * 80, 700, 80, {part: 'list', seen});
    wall.place([...[0, 1, 2].map(n => row(n, n < 2)), thing('player', 784, 104, 372, 100, {part: 'player'})]);
    wall.hold('row1');
    expect(wall.next('down')).toBe('row2');
    wall.hold('player');
    wall.place([row(0, false), thing('player', 784, 104, 372, 100, {part: 'player'})]);
    expect(wall.next('left')).toBeNull();
  });
});

it('keeps the hold on what lies where the hand was, when a list has run under it', () => {
  const rows = (up: number) => [0, 1, 2, 3].map(n =>
    thing(`row${String(n)}`, 24, 100 + n * 80 - up, 700, 80, {part: 'list'}));
  wall.place(rows(0));
  wall.hold('row1');
  const spot = wall.middle();
  wall.place(rows(160));
  wall.settle(spot);
  expect(wall.focus).toBe('row3');
});

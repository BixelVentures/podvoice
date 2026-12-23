// The walls of the made-up boat: from every side the ones behind a room stand and the ones in front lie down.
import {describe, expect, it} from 'vitest';
import {BOAT} from '../../test/house';
import {buildHouse, pairs, TALL} from './house-model';
import {INNER, wallHeight, Walls} from './house-walls';

const house = buildHouse(BOAT);
const CORNERS = [1, 3, 5, 7].map(n => n * Math.PI / 4);
const {rooms, walls} = house;
/** Every wall with how it stands from `yaw`. */
const seen = (yaw: number, room: number | null = null) => {
  const made = new Walls(house);
  made.step(yaw, room, null);
  return walls.map((wall, index) => {
    const now = made.standing[index] ?? {side: 1, height: 0, lean: 0};
    const [front, behind] = now.side === 1 ? [wall.one, wall.other] : [wall.other, wall.one];
    return {...now, wall, front, behind};
  });
};

describe('the walls', () => {
  it('every stretch stands once, however many share it', () => {
    const spots = walls.flatMap(({a, b, storey}) => {
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.round(long / 10);
      return Array.from({length: steps}, (_, n) => {
        const t = (n + 0.5) / steps;
        return [storey, Math.round((a[0] + (b[0] - a[0]) * t) / 5), Math.round((a[1] + (b[1] - a[1]) * t) / 5)].join();
      });
    });
    expect(new Set(spots).size).toBe(spots.length);
    // Together they are as long as the rooms' own sides, the shared ones counted once.
    const long = ({a, b}: {a: readonly number[]; b: readonly number[]}) =>
      Math.hypot((b[0] ?? 0) - (a[0] ?? 0), (b[1] ?? 0) - (a[1] ?? 0));
    const sides = rooms.flatMap(({outline}) => pairs(outline)).reduce((sum, [a, b]) => sum + long({a, b}), 0);
    const both = walls.filter(({one, other}) => one.is === 'room' && other?.is === 'room');
    const any = walls.filter(({one, other}) => one.is === 'room' || other?.is === 'room');
    const total = (list: typeof walls) => list.reduce((sum, wall) => sum + long(wall), 0);
    expect(both.length).toBeGreaterThan(2);
    expect(total(any) + total(both)).toBeCloseTo(sides, 0);
  });

  it('from every corner each room has its far walls up and nothing tall before it', () => {
    for (const yaw of CORNERS) {
      const now = seen(yaw);
      rooms.forEach((_room, index) => {
        const mine = now.filter(({front}) => front?.is === 'room' && front.whose === index);
        expect(mine.some(({height}) => height >= INNER)).toBe(true);
        for (const {behind, height} of now) {
          if (behind?.is === 'room' && behind.whose === index) expect(height).toBeLessThanOrEqual(INNER);
        }
      });
      // The house's own far walls are tall, its near ones a line on the floor.
      for (const {front, behind, height} of now) {
        if (!behind) expect(height).toBe(TALL);
        if (!front) expect(height).toBe(0);
      }
    }
  });

  it('the room looked at has all of its far walls, and none before it', () => {
    for (const yaw of CORNERS) {
      for (const {front, behind, height} of seen(yaw, 1)) {
        if (front?.is === 'room' && front.whose === 1) expect(height).toBe(TALL);
        if (behind?.is === 'room' && behind.whose === 1) expect(height).toBe(0);
      }
    }
  });

  it('a hole in the floor is open to its room', () => {
    const room = {is: 'room', whose: 0} as const, hole = {is: 'hole', whose: 5} as const;
    expect(wallHeight(room, hole, null)).toBe(0);
    expect(wallHeight(hole, room, null)).toBe(0);
    expect(wallHeight(room, hole, 0)).toBe(0);
    expect(wallHeight(hole, null, null)).toBe(TALL);
  });

  it('rises and falls calmly, and does not flicker where a wall is seen edge on', () => {
    const made = new Walls(house);
    made.step(CORNERS[0] ?? 0, null, null);
    const heights = () => made.standing.map(({height}) => height);
    // Back and forth over the edge, a little: nothing changes its mind.
    made.step(0.05, null, null);
    const before = made.standing.map(({side}) => side);
    for (let n = 0; n < 40; n++) made.step(n % 2 ? 0.08 : -0.08, null, 1 / 60);
    expect(made.standing.map(({side}) => side)).toEqual(before);
    // Half round: no wall leaps, and all come to rest.
    let last = heights(), steps = 0;
    while (made.step(Math.PI * 1.25, null, 1 / 60) && steps++ < 400) {
      const leaps = heights().map((height, index) => Math.abs(height - (last[index] ?? 0)));
      expect(Math.max(...leaps)).toBeLessThan(TALL * 0.15);
      last = heights();
    }
    expect(steps).toBeGreaterThan(10);
    expect(steps / 60).toBeLessThan(1.5);
    expect(heights()).toEqual(seen(Math.PI * 1.25).map(({height}) => height));
  });

  it('a finger on a standing wall touches the room it stands behind', () => {
    const made = new Walls(house);
    made.step(CORNERS[0] ?? 0, null, null);
    const index = made.standing.findIndex(({height}, at) => height === TALL && walls[at]?.storey === 0);
    const wall = walls[index];
    if (!wall) throw Error('no wall stands');
    // A sheet where across is the wall's own length and up is up.
    const project = (point: readonly [number, number], storey: number, up: number) => {
      const long = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
      const along = ((point[0] - wall.a[0]) * (wall.b[0] - wall.a[0]) +
        (point[1] - wall.a[1]) * (wall.b[1] - wall.a[1])) / long;
      const off = Math.abs((point[0] - wall.a[0]) * wall.nx + (point[1] - wall.a[1]) * wall.ny);
      return {x: along, y: (storey ? 5000 : 1000) - up - off * 100};
    };
    const front = made.standing[index]?.side === 1 ? wall.one : wall.other;
    const long = Math.hypot(wall.b[0] - wall.a[0], wall.b[1] - wall.a[1]);
    expect(made.roomAt({x: long / 2, y: 1000 - TALL / 2}, 0, project)).toBe(front?.whose);
    expect(made.roomAt({x: long / 2, y: 1000 - TALL - 5}, 0, project)).toBeNull();
    expect(made.roomAt({x: long / 2, y: 1000 - TALL / 2}, 1, project)).toBeNull();
  });
});

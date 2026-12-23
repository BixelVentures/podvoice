// The house as dots in space: every storey of the plan with its floor as a grid of small squares and its walls as
// rows of upright ones, and the car beside it; there are no surfaces. Pure geometry, x and y as on the plan and z up;
// house-camera.ts says where it is seen from, house-walls.ts which walls stand, and house-paint.ts draws it.
//
// A plan may be in any unit and go round its corners either way. It is first brought to one size (its longest side is
// SIZE), so grid, walls and names look the same for every house.
import type {HousePlan, Point} from '../../lib/ha/house';

const SIZE = 1000;
/** Sides this close to one line are the same wall. */
const ONE_LINE = 6;
/** The grid's step along the floor. */
export const PITCH = 12;
/** A wall that stands (about half a room's height, so the rooms behind it are still seen), its rows, and how far the
 *  rim hangs under the edge of a storey. */
export const TALL = 90;
const ROW = 9;
const RIMS = [6, 13];
export const RIM = 13;

/** One dot: where (x, y, and z over its storey's floor; in a wall, how far under its top); how solid it is by itself,
 *  how much of its room's light falls on it, whose it is (a wall: which wall); which way it faces, its storey, and
 *  what it is part of. */
export const DOT_FIELDS = 10;
export const PART = {floor: 0, rim: 1, wall: 2, edge: 3, body: 4, tire: 5, cabin: 6} as const;

export interface Storey {
  name: string;
  outline: Point[];
}

export interface Room {
  name: string;
  storey: number;
  /** Where its name stands. */
  label: Point;
  outline: Point[];
}

/** A room, a storey's stairs, or a hole in its floor; `whose` is its look (house-paint.ts). */
export interface Cell {
  is: 'room' | 'stairs' | 'hole';
  whose: number;
}

/** One stretch of wall, standing once however many share it: `one` is the side it faces with (nx, ny), `other` what is
 *  behind it (null: outside). */
export interface Wall {
  a: Point;
  b: Point;
  nx: number;
  ny: number;
  storey: number;
  one: Cell;
  other: Cell | null;
}

export interface House {
  storeys: Storey[];
  rooms: Room[];
  walls: Wall[];
  /** Where the car stands, by the lowest storey. Its look is the last. */
  car: Point[] | null;
  /** DOT_FIELDS numbers for every dot, the lowest storey first. */
  dots: Float32Array<ArrayBuffer>;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const pairs = (shape: readonly Point[]): [Point, Point][] =>
  shape.map((a, index) => [a, shape[(index + 1) % shape.length] ?? a]);
const area = (shape: readonly Point[]) => pairs(shape).reduce((sum, [a, b]) => sum + a[0] * b[1] - b[0] * a[1], 0) / 2;

export function boxOf(points: readonly Point[]): Box {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return {x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys)};
}

export function inside(shape: readonly Point[], [x, y]: Point): boolean {
  let within = false;
  for (const [a, b] of pairs(shape)) {
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) within = !within;
  }
  return within;
}

/** How far a point is from a shape's nearest side. */
const aside = (shape: readonly Point[], [x, y]: Point) => Math.min(...pairs(shape).map(([a, b]) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}));

/** Where a name stands in a room without a place of its own: the middle, else the roomiest spot. */
function middle(shape: readonly Point[]): Point {
  const {x0, y0, x1, y1} = boxOf(shape);
  const centre: Point = [(x0 + x1) / 2, (y0 + y1) / 2];
  const room = (at: Point) => inside(shape, at) ? aside(shape, at) : 0;
  let best = centre, most = room(centre) * 1.2;
  for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
    const spot: Point = [x0 + (x1 - x0) * i / 16, y0 + (y1 - y0) * j / 16];
    const here = room(spot);
    if (here > most) [best, most] = [spot, here];
  }
  return best;
}

/** How high and how low a shape is at `x`. */
export function reach(shape: readonly Point[], x: number): [number, number] | null {
  const ys = pairs(shape).flatMap(([a, b]) => {
    if (x < Math.min(a[0], b[0]) || x > Math.max(a[0], b[0])) return [];
    return a[0] === b[0] ? [a[1], b[1]] : [a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0])];
  });
  return ys.length ? [Math.min(...ys), Math.max(...ys)] : null;
}

/** A cell's sides, cut wherever another cell begins or ends along them. Two cells share a wall when their sides run the
 *  opposite way on one line. */
function wallsOf(cells: readonly {cell: Cell; shape: readonly Point[]}[], storey: number): Wall[] {
  const sides = cells.flatMap(({cell, shape}, owner) => pairs(shape).map(([a, b]) => {
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return {cell, owner, a, b, long, ux: (b[0] - a[0]) / long, uy: (b[1] - a[1]) / long};
  }));
  return sides.flatMap((side, mine) => {
    const {a, ux, uy, long, cell} = side;
    const along = ([x, y]: Point) => (x - a[0]) * ux + (y - a[1]) * uy;
    const beside = sides.flatMap((other, index) => {
      const off = Math.abs((other.a[1] - a[1]) * ux - (other.a[0] - a[0]) * uy);
      if (other.owner === side.owner || other.ux * ux + other.uy * uy > -0.999 || off > ONE_LINE) return [];
      const from = Math.max(0, along(other.b)), to = Math.min(long, along(other.a));
      return to - from > ONE_LINE ? [{index, cell: other.cell, from, to}] : [];
    });
    const cuts = [...new Set([0, long, ...beside.flatMap(({from, to}) => [from, to])])].sort((p, q) => p - q);
    return cuts.slice(1).flatMap((to, index): Wall[] => {
      const from = cuts[index] ?? 0, mid = (from + to) / 2;
      const other = beside.find(one => one.from < mid && one.to > mid);
      if (to - from < ONE_LINE || (other && other.index < mine)) return [];
      return [{a: [a[0] + ux * from, a[1] + uy * from], b: [a[0] + ux * to, a[1] + uy * to], nx: -uy, ny: ux, storey,
        one: cell, other: other?.cell ?? null}];
    });
  });
}

// The car's side, in PodView's own drawing of it (ui/DotMaterial.tsx, a thousand units long): its roof line from tail
// to nose, its wheels, and its windows.
const ROOF: Point[] = [[30, 300], [44, 236], [128, 208], [300, 124], [430, 92], [612, 90], [738, 122], [878, 190],
  [958, 212], [988, 258], [982, 300]];
const WHEELS: Point[] = [[236, 300], [804, 300]];
const WINDOWS: Point[] = [[262, 196], [330, 140], [436, 112], [606, 110], [708, 136], [800, 196]];
const CAR = {long: 958, middle: 506, ground: 362, wide: 0.4, step: 34};

function carDots(car: NonNullable<HousePlan['car']>, at: Point, long: number, whose: number, dots: number[]): Point[] {
  const k = long / CAR.long, c = Math.cos(car.angle * Math.PI / 180), s = Math.sin(car.angle * Math.PI / 180);
  const wide = long * CAR.wide / 2;
  const spot = (x: number, y: number): Point => [at[0] + x * c - y * s, at[1] + x * s + y * c];
  // The cabin leans in over the doors.
  const half = (down: number) => wide * (1 - 0.2 * Math.max(0, Math.min(1, (205 - down) / 100)));
  const lay = (x: number, y: number, down: number, face: Point, part: number) => {
    const [px, py] = spot((x - CAR.middle) * k, y);
    dots.push(px, py, (CAR.ground - down) * k, 1, 0, whose, face[0] * c - face[1] * s, face[0] * s + face[1] * c, 0,
      part);
  };
  for (let down = 100; down < CAR.ground; down += CAR.step) {
    for (let x = 30; x < 1000; x += CAR.step) {
      const wheel = Math.min(...WHEELS.map(([a, b]) => Math.hypot(x - a, down - b)));
      const part = wheel < 62 ? PART.tire : inside(WINDOWS, [x, down]) ? PART.cabin : PART.body;
      if (wheel >= 62 && !inside(ROOF, [x, down])) continue;
      if (wheel >= 62 && wheel < 78) continue;
      for (const side of [-1, 1]) lay(x, half(down) * side, down, [0, side], part);
    }
  }
  for (const [from, to] of pairs(ROOF).slice(0, -1)) {
    const dx = to[0] - from[0], dy = to[1] - from[1], far = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.round(far / CAR.step));
    for (let n = 0; n < steps; n++) {
      const x = from[0] + dx * (n + 0.5) / steps, down = from[1] + dy * (n + 0.5) / steps;
      const over = half(down), across = Math.max(2, Math.round(over * 2 / (CAR.step * k)));
      // Steep glass before and behind the roof.
      const part = down < 200 && Math.abs(dy) > Math.abs(dx) * 0.3 ? PART.cabin : PART.body;
      for (let m = 0; m < across; m++) lay(x, over * ((m + 0.5) / across * 2 - 1), down, [dy / far, 0], part);
    }
  }
  return [spot(-long / 2, -wide), spot(long / 2, -wide), spot(long / 2, wide), spot(-long / 2, wide)];
}

export function buildHouse(plan: HousePlan): House {
  const all = boxOf(plan.storeys.flatMap(storey => [storey.outline, ...storey.rooms.map(room => room.outline)]).flat());
  const k = SIZE / Math.max(all.x1 - all.x0, all.y1 - all.y0);
  const own = ([x, y]: Point): Point => [(x - all.x0) * k, (y - all.y0) * k];
  // Clockwise on the plan (y down): inward is to the right of every side.
  const shaped = (shape: readonly Point[]) => {
    const mine = shape.map(own);
    return area(mine) < 0 ? mine.reverse() : mine;
  };
  const dots: number[] = [];
  const rooms: Room[] = [];
  const walls: Wall[] = [];
  // What is not a room (stairs, an opening, the rim) belongs to its storey, after the rooms; the car is the last.
  const count = plan.storeys.reduce((sum, storey) => sum + storey.rooms.length, 0);

  const storeys = plan.storeys.map((storey, index): Storey => {
    const common = count + index;
    const lay = ([x, y]: Point, solid: number, light: number, whose: number) => {
      dots.push(x, y, 0, solid, light, whose, 0, 0, index, PART.floor);
    };
    // Every floor lies on the storey's one grid.
    const grid = (shape: readonly Point[], each: (at: Point, column: number, row: number) => void) => {
      const {x0, y0, x1, y1} = boxOf(shape);
      for (let row = Math.floor(y0 / PITCH); row * PITCH < y1; row++) {
        for (let column = Math.floor(x0 / PITCH); column * PITCH < x1; column++) {
          const at: Point = [(column + 0.5) * PITCH, (row + 0.5) * PITCH];
          if (inside(shape, at) && aside(shape, at) >= PITCH * 0.3) each(at, column, row);
        }
      }
    };
    // Dots in a row along a side, none in its corners (two sides meet there).
    const line = (a: Point, b: Point, step: number, each: (at: Point) => void) => {
      const steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
      for (let n = 0; n < steps; n++) {
        const t = (n + 0.5) / steps;
        each([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    };
    // Dots that hang under a side: the storey's rim faces out from the house (-1), a hole's sides into it (1).
    const hang = (shape: readonly Point[], faces: 1 | -1, depths: readonly number[]) => {
      for (const [a, b] of pairs(shape)) {
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
        line(a, b, PITCH, ([x, y]) => {
          for (const z of depths) {
            dots.push(x, y, -z, 1 - z / 60, 0.5, common, -(b[1] - a[1]) / long * faces, (b[0] - a[0]) / long * faces,
              index, PART.rim);
          }
        });
      }
    };
    const cells: {cell: Cell; shape: Point[]}[] = [];
    const outline = shaped(storey.outline);
    hang(outline, -1, RIMS);
    for (const room of storey.rooms) {
      const shape = shaped(room.outline);
      const whose = rooms.length;
      rooms.push({name: room.name, storey: index, label: room.label ? own(room.label) : middle(shape), outline: shape});
      cells.push({cell: {is: 'room', whose}, shape});
      const spots: [Point, number][] = [];
      grid(shape, at => { spots.push([at, aside(shape, at)]); });
      const deep = Math.max(1, ...spots.map(([, far]) => far));
      // Denser towards the middle, as light gathers on a floor.
      for (const [at, far] of spots) lay(at, 0.1 + 0.3 * far / deep, 0.12 + 0.88 * far / deep, whose);
    }
    for (const stairs of storey.stairs) {
      const shape = shaped(stairs);
      const {x0, y0, x1, y1} = boxOf(shape);
      const along = y1 - y0 >= x1 - x0;
      cells.push({cell: {is: 'stairs', whose: common}, shape});
      // Every step is dark at its front and pale at its back.
      grid(shape, (at, column, row) => { lay(at, [1, 0.45, 0][(along ? row : column) % 3] ?? 0, 0, common); });
    }
    for (const opening of storey.openings) {
      const shape = shaped(opening);
      cells.push({cell: {is: 'hole', whose: common}, shape});
      hang(shape, 1, [3, 12, 21, 30]);
    }
    for (const wall of wallsOf(cells, index)) {
      line(wall.a, wall.b, ROW, ([x, y]) => {
        for (let under = 0; under < TALL; under += ROW) {
          dots.push(x, y, under, 1 - under / TALL * 0.4, 1, walls.length, wall.nx, wall.ny, index,
            under ? PART.wall : PART.edge);
        }
      });
      walls.push(wall);
    }
    return {name: storey.name, outline};
  });
  const car = plan.car ? carDots(plan.car, own(plan.car.at), plan.car.length * k, count + storeys.length, dots) : null;
  return {storeys, rooms, walls, car, dots: new Float32Array(dots)};
}

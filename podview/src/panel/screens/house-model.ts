// The house as dots in space: every storey of the plan with its floor as a grid of small squares and its walls as a few
// rows of upright ones; there are no surfaces. Pure geometry, x and y as on the plan and z up; house-camera.ts says
// where it is seen from, and house-paint.ts draws it.
//
// A plan may be in any unit and go round its corners either way. It is first brought to one size (its longest side is
// SIZE), so grid, walls and names look the same for every house.
import type {HousePlan, Point} from '../../lib/ha/house';

const SIZE = 1000;
/** The grid's step along the floor. */
export const PITCH = 12;
/** The walls' height, their rows, and how far the rim hangs under the edge of a storey. */
export const WALL = 46;
const ROW = 8.5;
const RIMS = [6, 13];
export const RIM = 13;

/** One dot: where (x, y, and z over its storey's floor); how solid it is by itself, how much of its room's light falls
 *  on it, whose it is; which way it faces (0, 0 lies on the floor), and its storey. A wall is drawn when it faces us. */
export const DOT_FIELDS = 9;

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

export interface House {
  storeys: Storey[];
  rooms: Room[];
  /** DOT_FIELDS numbers for every dot, the lowest storey first. */
  dots: Float32Array<ArrayBuffer>;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const pairs = (shape: readonly Point[]): [Point, Point][] =>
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
  // What is not a room (stairs, an opening, the rim) belongs to its storey, after the rooms.
  const count = plan.storeys.reduce((sum, storey) => sum + storey.rooms.length, 0);
  const rows = Array.from({length: Math.floor(WALL / ROW)}, (_, n) => 3 + n * ROW);

  const storeys = plan.storeys.map((storey, index): Storey => {
    const common = count + index;
    const lay = ([x, y]: Point, solid: number, light: number, whose: number) => {
      dots.push(x, y, 0, solid, light, whose, 0, 0, index);
    };
    // Dots standing on every side: a wall faces into its room (1), the rim out from the house (-1).
    const stand = (shape: readonly Point[], faces: 1 | -1, heights: readonly number[], whose: number) => {
      for (const [a, b] of pairs(shape)) {
        const dx = b[0] - a[0], dy = b[1] - a[1], long = Math.hypot(dx, dy);
        if (!long) continue;
        const steps = Math.max(1, Math.round(long / PITCH));
        for (let n = 0; n <= steps; n++) {
          for (const z of heights) {
            dots.push(a[0] + dx * n / steps, a[1] + dy * n / steps, z, 1 - Math.abs(z) / WALL * 0.6, 0.5, whose,
              -dy / long * faces, dx / long * faces, index);
          }
        }
      }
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
    const outline = shaped(storey.outline);
    stand(outline, -1, RIMS.map(z => -z), common);
    for (const room of storey.rooms) {
      const shape = shaped(room.outline);
      const whose = rooms.length;
      rooms.push({name: room.name, storey: index, label: room.label ? own(room.label) : middle(shape), outline: shape});
      stand(shape, 1, rows, whose);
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
      stand(shape, 1, rows, common);
      // Every step is dark at its front and pale at its back.
      grid(shape, (at, column, row) => { lay(at, [1, 0.45, 0][(along ? row : column) % 3] ?? 0, 0, common); });
    }
    // An opening is a hole: its far sides go down.
    for (const opening of storey.openings) stand(shaped(opening), 1, rows.map(z => -z), common);
    return {name: storey.name, outline};
  });
  return {storeys, rooms, dots: new Float32Array(dots)};
}

// The walls as they stand now, seen from here, as The Sims cuts them away: the walls behind a room stand and draw its
// outline, those in front of it are a low line on the floor, whichever way the house is turned. A wall between two
// rooms stands once, lower, as the far wall of the room in front of it, so it never hides the one behind; the room
// looked at has all of its own. A wall changes sides a little late, so none flickers while the house rests near the
// edge.
import type {Spot} from './house-camera';
import {TALL} from './house-model';
import type {Cell, House, Wall} from './house-model';
import type {Point} from '../../lib/ha/house';

export const INNER = 42;
/** How far past edge on a wall must be before it changes sides (the sine of the angle). */
const LATE = 0.12;
/** How fast it rises and falls, in 1/s. */
const RISE = 7;

interface Standing {
  /** The side that faces us: the wall's own (1) or the other (-1). */
  side: 1 | -1;
  height: number;
  /** Whose light it has: its own side's (0) or the other's (1). */
  lean: number;
}

/** How high a wall stands with `front` before it and `behind` it (null: outside), `room` looked at. */
export function wallHeight(front: Cell | null, behind: Cell | null, room: number | null): number {
  if (!front) return 0;
  // A hole is open to its room; only the house's own wall stands behind it.
  if (behind && (front.is === 'hole' || behind.is === 'hole')) return 0;
  if (!behind) return TALL;
  if (room !== null) {
    if (front.is === 'room' && front.whose === room) return TALL;
    if (behind.is === 'room' && behind.whose === room) return 0;
  }
  return INNER;
}

export class Walls {
  readonly standing: Standing[];
  private readonly walls: readonly Wall[];

  constructor(house: House) {
    this.walls = house.walls;
    this.standing = house.walls.map(() => ({side: 1, height: 0, lean: 0}));
  }

  private front(wall: Wall, side: 1 | -1): Cell | null {
    return side === 1 ? wall.one : wall.other;
  }

  /** Seen from `yaw`, `dt` seconds later (null: at once). True: a wall is still on its way. */
  step(yaw: number, room: number | null, dt: number | null): boolean {
    const part = dt === null ? 1 : 1 - Math.exp(-dt * RISE);
    let more = false;
    this.walls.forEach((wall, index) => {
      const now = this.standing[index];
      if (!now) return;
      const faces = wall.ny * Math.cos(yaw) - wall.nx * Math.sin(yaw);
      if (faces * now.side < (dt === null ? 0 : -LATE)) now.side = now.side === 1 ? -1 : 1;
      const to = {height: wallHeight(this.front(wall, now.side), this.front(wall, now.side === 1 ? -1 : 1), room),
        lean: wall.other && now.side === -1 ? 1 : 0};
      for (const [key, fine] of [['height', 0.4], ['lean', 0.01]] as const) {
        const left = to[key] - now[key];
        if (Math.abs(left) <= fine) now[key] = to[key];
        else {
          now[key] += left * part;
          more = more || part < 1;
        }
      }
    });
    return more;
  }

  /** The room whose wall is under a point of the sheet, the nearest one; `project` puts the house on it. */
  roomAt(at: Spot, storey: number | null, project: (point: Point, storey: number, up: number) => Spot): number | null {
    let room: number | null = null, nearest = -Infinity;
    this.walls.forEach((wall, index) => {
      const now = this.standing[index];
      if (!now) return;
      const front = this.front(wall, now.side);
      if (front?.is !== 'room' || now.height < INNER / 2 || (storey !== null && storey !== wall.storey)) return;
      const a = project(wall.a, wall.storey, 0), b = project(wall.b, wall.storey, 0);
      const t = (at.x - a.x) / (b.x - a.x);
      if (!(t >= 0 && t <= 1)) return;
      const foot = a.y + (b.y - a.y) * t, top = foot + project(wall.a, wall.storey, now.height).y - a.y;
      if (at.y > foot || at.y < top || foot < nearest) return;
      nearest = foot;
      room = front.whose;
    });
    return room;
  }
}

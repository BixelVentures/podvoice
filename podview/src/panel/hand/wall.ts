// Where the hold can go: the things on the wall as they stand, and which one lies next that way. No DOM.
//
//  1. What lies straight ahead on the line one came along is next. Only if nothing does, the nearest beside it.
//  2. Straight back is always where one came from.
//  3. Never to something out of sight, except along the list one is in.
//  4. An edge gives and holds: no way round to the other side.
import type {Point} from './poses';

export type Way = 'left' | 'right' | 'up' | 'down';
/** What a closed hand can do with it, beside pressing it: nothing more, more or less, or that and the next song. */
export type Kind = 'plain' | 'amount' | 'music';

export interface Thing {
  id: string;
  kind: Kind;
  /** The part of the wall it belongs to: one list, one grid, the player. */
  part: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** It can be seen (not scrolled away). */
  seen: boolean;
}

const BACK: Record<Way, Way> = {left: 'right', right: 'left', up: 'down', down: 'up'};
const sideways = (way: Way) => way === 'left' || way === 'right';
const span = (thing: Thing, across: boolean): [number, number] =>
  across ? [thing.x, thing.x + thing.w] : [thing.y, thing.y + thing.h];
const center = (thing: Thing): Point => ({x: thing.x + thing.w / 2, y: thing.y + thing.h / 2});
const clamp = (value: number, [low, high]: [number, number]) => Math.max(low, Math.min(high, value));

export class Wall {
  focus: string | null = null;
  /** A closed hand pulled to the right goes home (a page; not Hjem itself, and not an alarm). */
  home = false;
  private things: readonly Thing[] = [];
  /** The line walked along, across the way of the last step. */
  private line: {x?: number; y?: number} = {};
  private came: {id: string; way: Way} | null = null;

  place(things: readonly Thing[]) { this.things = things; }

  hold(id: string | null) {
    this.focus = id;
    this.line = {};
    this.came = null;
  }

  thing(id = this.focus) { return this.things.find(one => one.id === id) ?? null; }

  middle(): Point {
    const thing = this.thing();
    return thing ? center(thing) : {x: 0, y: 0};
  }

  /** What a step that way would take. */
  next(way: Way): string | null {
    const from = this.thing();
    if (!from) return null;
    if (this.came?.way === BACK[way] && this.thing(this.came.id)) return this.came.id;
    const across = !sideways(way);
    const own = span(from, across);
    const line = clamp(this.line[across ? 'x' : 'y'] ?? (own[0] + own[1]) / 2, own);
    let best: string | null = null;
    let least = Infinity;
    for (const thing of this.things) {
      if (thing === from || (thing.part !== from.part && !thing.seen)) continue;
      const gap = ahead(from, thing, way);
      if (gap === null) continue;
      const [low, high] = span(thing, across);
      const beside = Math.min(own[1], high) > Math.max(own[0], low);
      const off = Math.max(0, low - line, line - high);
      const cost = (beside ? 0 : 1e9) + (thing.part === from.part ? 0 : 1e5) + 13 * gap * gap + off * off
        + Math.abs((low + high - own[0] - own[1]) / 2) / 100;
      if (cost < least) {
        least = cost;
        best = thing.id;
      }
    }
    return best;
  }

  step(way: Way): string | null {
    const from = this.thing();
    const to = this.next(way);
    if (!from || !to) return null;
    const axis = sideways(way) ? 'y' : 'x';
    const own = span(from, axis === 'x');
    this.line = {[axis]: this.line[axis] ?? (own[0] + own[1]) / 2};
    this.came = {id: from.id, way};
    this.focus = to;
    return to;
  }

  /** The list ran under the hand: what lies in that place now, is held. */
  settle(spot: Point) {
    const from = this.thing();
    const far = (thing: Thing) => Math.hypot(center(thing).x - spot.x, center(thing).y - spot.y);
    const near = this.things.filter(thing => thing.part === from?.part && thing.seen)
      .sort((a, b) => far(a) - far(b))[0];
    if (near && near.id !== this.focus) this.hold(near.id);
  }
}

/** How far ahead it begins, or null when it is not that way. */
function ahead(from: Thing, to: Thing, way: Way): number | null {
  const across = sideways(way);
  const [a0, a1] = span(from, across);
  const [b0, b1] = span(to, across);
  const forward = way === 'right' || way === 'down';
  const there = forward ? b0 > a0 && b1 > a1 && (b0 + b1) / 2 > a1 - 1 : b0 < a0 && b1 < a1 && (b0 + b1) / 2 < a0 + 1;
  return there ? Math.max(0, forward ? b0 - a1 : a0 - b1) : null;
}

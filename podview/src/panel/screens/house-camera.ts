// Where the house is seen from: over which point of it, how far round and how high, how close, and how far its storeys
// are pulled apart. No perspective, so the house follows the fingers exactly. Guided, not free: never from below or
// flat from the side, never so far away that the house is lost; let go, it settles where the walls stand well.
//
// Every move of its own is a critically damped spring solved exactly (a slow frame is never a jump). A throw is the
// same spring towards the place where the throw would come to rest, or the last good place before it, so every end is
// soft.
import {rubber} from '../../ui/rest-gesture';
import type {Point} from '../../lib/ha/house';
import {boxOf, inside, pairs, reach, RIM, TALL} from './house-model';
import type {Box, House} from './house-model';

export interface View {
  /** The point of the house in the middle of the sheet. */
  x: number;
  y: number;
  z: number;
  /** Round the house, and up from its floor (radians). */
  yaw: number;
  pitch: number;
  /** The scale's logarithm. */
  zoom: number;
  /** Each storey's height. */
  lifts: number[];
}

export interface Spot {
  x: number;
  y: number;
}

/** What is looked at: everything, one storey, or one room of it. */
export interface Subject {
  storey: number | null;
  room: number | null;
}

const DEGREE = Math.PI / 180;
const CORNER = Math.PI / 4;
export const HOME_PITCH = 35.3 * DEGREE;
/** Where it may rest: this near a corner view (two walls stand, and nothing is seen edge on), and this high. */
export const CORNER_ROOM = 27 * DEGREE;
export const PITCHES = [25 * DEGREE, 60 * DEGREE] as const;
/** How close, against the whole house. */
export const CLOSEST = 3.6;
const ROOM_CLOSEST = 2.6;
/** Pulled this much smaller than a storey fits: the whole house is wanted. */
const LEAVES = 0.85;
/** The least air between two storeys, and how much further one goes that is lifted out of the way. */
const AIR = 26;
const AWAY = 260;

const WHOLE = {x: 44, top: 20, bottom: 28};
const ROOM = {x: 96, top: 72, bottom: 84};

/** Where a side is asked whether it is under the keys. */
const ALONG = [0, 0.25, 0.5, 0.75];

/** Springs, in 1/s: a move of its own, a throw slowing down, and the way back from an edge. */
const MOVE = 9;
const GLIDE = 3.4;
const EDGE = 6;
/** A finger's way across the glass as an angle: the house's near side goes with it. */
const TURN = 0.0046;
const TILT = 0.0034;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const soft = (value: number, low: number, high: number, size: number) =>
  value < low ? low + rubber(value - low, size) : value > high ? high + rubber(value - high, size) : value;

/** The nearest way round that shows two walls well. */
export function goodYaw(yaw: number): number {
  const corner = Math.round((yaw - CORNER) / (2 * CORNER)) * 2 * CORNER + CORNER;
  return clamp(yaw, corner - CORNER_ROOM, corner + CORNER_ROOM);
}

/** A point of the plan as the sheet has it: across, and down the sheet before height is taken off. */
const lies = ([x, y]: Point, yaw: number, pitch: number): Point => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [x * c + y * s, (y * c - x * s) * Math.sin(pitch)];
};
/** And back. */
const planned = (across: number, down: number, yaw: number, pitch: number): Point => {
  const c = Math.cos(yaw), s = Math.sin(yaw), near = down / Math.sin(pitch);
  return [across * c - near * s, across * s + near * c];
};

/** How high each storey must be for all of the one below to be seen, from here. */
export function apart(house: House, yaw: number, pitch: number, car = false): number[] {
  const shapes = house.storeys.map(({outline}) => outline.map(corner => lies(corner, yaw, pitch)));
  const parked = car ? house.car?.map(corner => lies(corner, yaw, pitch)) : undefined;
  let up = 0;
  return shapes.map((shape, index) => {
    const below = shapes[index - 1];
    if (!below) return 0;
    const overlap = (under: readonly Point[]) => Math.max(0, ...[...shape, ...under].map(([x]) => {
      const upper = reach(shape, x), lower = reach(under, x);
      return upper && lower ? upper[1] - lower[0] : 0;
    }));
    up += Math.max(overlap(below), index === 1 && parked ? overlap(parked) : 0) / Math.cos(pitch) + TALL + AIR;
    return up;
  });
}

const KEYS = ['x', 'y', 'z', 'yaw', 'pitch', 'zoom'] as const;
/** How fine a step of each is, in dots of the screen (about). */
const FINE = [1, 1, 1, 600, 600, 600];
const numbers = (view: View) => [...KEYS.map(key => view[key]), ...view.lifts];
const viewOf = ([x = 0, y = 0, z = 0, yaw = 0, pitch = 0, zoom = 0, ...lifts]: number[]): View =>
  ({x, y, z, yaw, pitch, zoom, lifts});

export class Camera {
  view: View;
  subject: Subject = {storey: null, room: null};
  /** The middle of the free part of the sheet: what is looked at stands there. */
  middle: Spot = {x: 0, y: 0};
  /** The subject stands in the middle, as large as it fits, however the house is turned. */
  private centred = true;
  /** The car stands by the house, and is part of what is looked at. */
  private car = false;
  private flying = false;
  private target: View;
  private speed: number[] = [];
  private rates: number[] = [];
  private thrown = false;
  private size = {w: 1, h: 1};
  /** The storeys' keys in the lower right corner. */
  private keys = {w: 0, h: 0};
  private largest = new Map<string, number>();
  private readonly house: House;

  constructor(house: House) {
    this.house = house;
    this.view = {x: 0, y: 0, z: 0, yaw: CORNER, pitch: HOME_PITCH, zoom: 0, lifts: house.storeys.map(() => 0)};
    this.target = this.view;
  }

  resize(w: number, h: number, keys = {w: 0, h: 0}) {
    this.size = {w, h};
    this.keys = keys;
    this.largest.clear();
    this.middle = {x: w / 2, y: WHOLE.top + (h - WHOLE.top - WHOLE.bottom) / 2};
    this.jumpTo(this.fitted());
  }

  // ---- What there is to see --------------------------------------------------------------------------------------
  private lifts(yaw: number, pitch: number, {storey} = this.subject) {
    return apart(this.house, yaw, pitch, this.car)
      .map((lift, index) => storey !== null && index > storey ? lift + AWAY : lift);
  }

  /** The subject on the sheet, before scale. */
  private box(yaw: number, pitch: number, lifts: readonly number[], {storey, room} = this.subject): Box {
    const up = Math.cos(pitch);
    const one = room === null ? undefined : this.house.rooms[room];
    const shape = (outline: readonly Point[], lift: number, low: number, high: number) => outline.flatMap(corner => {
      const [x, y] = lies(corner, yaw, pitch);
      return [[x, y - (lift + low) * up], [x, y - (lift + high) * up]] as Point[];
    });
    if (one) return boxOf(shape(one.outline, lifts[one.storey] ?? 0, 0, TALL));
    const car = this.car && this.house.car && !storey ? shape(this.house.car, lifts[0] ?? 0, 0, TALL) : [];
    return boxOf([...car, ...this.house.storeys.flatMap(({outline}, index) =>
      storey === null || storey === index ? shape(outline, lifts[index] ?? 0, -RIM, TALL) : [])]);
  }

  private fits(yaw: number, pitch: number, subject: Subject) {
    const lifts = this.lifts(yaw, pitch, subject), box = this.box(yaw, pitch, lifts, subject);
    const pad = subject.room === null ? WHOLE : ROOM;
    const all = Math.min(Math.max(1, this.size.w - pad.x * 2) / (box.x1 - box.x0),
      Math.max(1, this.size.h - pad.top - pad.bottom) / (box.y1 - box.y0));
    // Keys that would take half of a small sheet lie over the house.
    if (subject.room !== null || !this.keys.w || this.keys.w > this.size.w / 2) return all;
    // No floor under the keys: every point of its edge is left of them or above them.
    const right = this.size.w - this.keys.w - this.middle.x, low = this.size.h - this.keys.h - this.middle.y;
    const midX = (box.x0 + box.x1) / 2, midY = (box.y0 + box.y1) / 2;
    return Math.min(all, ...this.house.storeys.flatMap(({outline}, index) =>
      subject.storey !== null && subject.storey !== index ? [] : pairs(outline).flatMap(([a, b]) => ALONG.map(t => {
        const [x, y] = lies([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], yaw, pitch);
        const across = x - midX, down = y - (lifts[index] ?? 0) * Math.cos(pitch) - midY;
        return Math.max(across > 0 ? right / across : Infinity, down > 0 ? low / down : Infinity);
      }))));
  }

  /** The scale it opens with, smaller only while it would not fit. */
  private scale(yaw: number, pitch: number, subject = this.subject): number {
    const key = `${String(subject.storey)}/${String(subject.room)}`;
    const largest = this.largest.get(key) ?? this.fits(CORNER, HOME_PITCH, subject);
    this.largest.set(key, largest);
    const all = Math.min(largest, this.fits(yaw, pitch, subject));
    return subject.room === null ? all
      : Math.min(all, this.scale(yaw, pitch, {storey: null, room: null}) * ROOM_CLOSEST);
  }

  private fitted(yaw = this.view.yaw, pitch = this.view.pitch): View {
    const lifts = this.lifts(yaw, pitch);
    const {x0, y0, x1, y1} = this.box(yaw, pitch, lifts);
    const z = this.subject.storey === null ? 0 : lifts[this.subject.storey] ?? 0;
    const [x, y] = planned((x0 + x1) / 2, (y0 + y1) / 2 + z * Math.cos(pitch), yaw, pitch);
    return {x, y, z, yaw, pitch, zoom: Math.log(this.scale(yaw, pitch)), lifts};
  }

  // ---- Between house and sheet -----------------------------------------------------------------------------------
  project([x, y]: Point, z: number): Spot {
    const {view, middle} = this, s = Math.exp(view.zoom);
    const [across, down] = lies([x - view.x, y - view.y], view.yaw, view.pitch);
    return {x: middle.x + across * s, y: middle.y + (down - (z - view.z) * Math.cos(view.pitch)) * s};
  }

  /** The point of the plan under a point of the sheet, at a height. */
  under({x, y}: Spot, z?: number, view = this.view): Point {
    const {middle} = this, s = Math.exp(view.zoom);
    const [px, py] = planned((x - middle.x) / s, (y - middle.y) / s + ((z ?? view.z) - view.z) * Math.cos(view.pitch),
      view.yaw, view.pitch);
    return [view.x + px, view.y + py];
  }

  /** The storey under a point of the sheet, the uppermost first. */
  private storeyAt(at: Spot): number | null {
    for (let index = this.house.storeys.length - 1; index >= 0; index--) {
      if (this.subject.storey !== null && this.subject.storey !== index) continue;
      if (inside(this.house.storeys[index]?.outline ?? [], this.under(at, this.view.lifts[index]))) return index;
    }
    return null;
  }

  roomAt(at: Spot): number | null {
    const {rooms} = this.house;
    for (let index = rooms.length - 1; index >= 0; index--) {
      const room = rooms[index];
      if (!room || (this.subject.storey !== null && this.subject.storey !== room.storey)) continue;
      if (inside(room.outline, this.under(at, this.view.lifts[room.storey]))) return index;
    }
    return null;
  }

  // ---- Rest ------------------------------------------------------------------------------------------------------
  /** The view with `point` of the plan under `at`, and never further out than the house reaches. */
  private over(view: View, point: Point, at: Spot, hold: boolean): View {
    const s = Math.exp(view.zoom), {yaw, pitch} = view;
    const [px, py] = planned((at.x - this.middle.x) / s, (at.y - this.middle.y) / s, yaw, pitch);
    const [across, down] = lies([point[0] - px, point[1] - py], yaw, pitch);
    const {x0, y0, x1, y1} = this.box(yaw, pitch, view.lifts, {storey: this.subject.storey, room: null});
    // Nowhere to go with all of it in view; closer, its edge comes a little way in over the sheet's, never further.
    const loose = clamp((s / this.scale(yaw, pitch, {storey: this.subject.storey, room: null}) - 1) / 0.6, 0, 1);
    const rise = view.z * Math.cos(pitch);
    const reached = (value: number, from: number, to: number, size: number) => {
      const mid = (from + to) / 2, sheet = size / s;
      const room = Math.max(0, (to - from - sheet) / 2) + sheet * 0.2 * loose;
      return hold ? soft(value, mid - room, mid + room, size / 3 / s) : clamp(value, mid - room, mid + room);
    };
    const [x, y] = planned(reached(across, x0, x1, this.size.w), reached(down - rise, y0, y1, this.size.h) + rise,
      yaw, pitch);
    return {...view, x, y};
  }

  /** The nearest view that may stand still, keeping what is under `around` there. */
  private resting(view: View, around: Spot): View {
    const yaw = goodYaw(view.yaw), pitch = clamp(view.pitch, ...PITCHES);
    this.flying = !this.centred;
    if (this.centred) return this.fitted(yaw, pitch);
    const least = Math.log(this.scale(yaw, pitch, {storey: this.subject.storey, room: null}));
    if (view.zoom <= least + 0.01) {
      this.centred = true;
      this.subject = {storey: this.subject.storey, room: null};
      return this.fitted(yaw, pitch);
    }
    return this.over({...view, yaw, pitch, zoom: Math.min(view.zoom, this.closest())},
      this.under(around, view.z, view), around, false);
  }

  private closest() {
    return Math.log(this.scale(CORNER, HOME_PITCH, {storey: null, room: null}) * CLOSEST);
  }

  // ---- Fingers ---------------------------------------------------------------------------------------------------
  /** A finger takes hold: everything stops, and turns round what is under `at` from now on. */
  take(at: Spot = this.middle): Point {
    // Taken on its way, it is where it is.
    if (this.flying) this.centred = false;
    this.stop();
    if (!this.centred) {
      const storey = this.storeyAt(at);
      if (storey !== null) {
        // The same view, said from that storey's floor.
        const z = this.view.lifts[storey] ?? 0;
        const [x, y] = this.under(this.middle, z);
        this.view = {...this.view, x, y, z};
        this.stop();
      }
    }
    return this.under(at);
  }

  /** One finger went (dx, dy) from where it took hold of `start`. */
  turn(start: View, dx: number, dy: number) {
    const yaw = start.yaw + dx * TURN;
    const pitch = soft(start.pitch + dy * TILT, ...PITCHES, 0.24);
    this.view = this.centred ? this.fitted(yaw, pitch) : {...start, yaw, pitch};
    this.stop();
  }

  /** Two fingers hold `point` of the plan at `at`, this much closer and further round than at `start`. */
  pinch(start: View, point: Point, at: Spot, closer: number, round: number) {
    this.centred = false;
    const least = Math.log(this.scale(start.yaw, start.pitch, {storey: this.subject.storey, room: null}));
    const zoom = soft(start.zoom + Math.log(closer), least, this.closest(), 0.4);
    this.view = this.over({...start, zoom, yaw: start.yaw - round}, point, at, true);
    this.stop();
  }

  /** The fingers have pulled it away from one storey: the whole house is wanted. */
  get leaves() {
    const {storey} = this.subject;
    return storey !== null && !this.centred && Math.exp(this.view.zoom) <
      this.scale(this.view.yaw, this.view.pitch, {storey, room: null}) * LEAVES;
  }

  /** Let go: the turn (`turned`) or the move goes on at the finger's speed (px/s) and comes to rest. */
  letGo(speed: Spot, turned: boolean, around: Spot = this.middle) {
    const {view} = this, s = Math.exp(view.zoom);
    const way = turned ? [0, 0] as Point : planned(-speed.x / s, -speed.y / s, view.yaw, view.pitch);
    const spin = turned ? {yaw: speed.x * TURN, pitch: speed.y * TILT} : {yaw: 0, pitch: 0};
    const thrown = {...view, x: view.x + way[0] / GLIDE, y: view.y + way[1] / GLIDE, yaw: view.yaw + spin.yaw / GLIDE,
      pitch: view.pitch + spin.pitch / GLIDE};
    this.target = this.resting(thrown, around);
    this.speed = [way[0], way[1], 0, spin.yaw, spin.pitch, 0, ...view.lifts.map(() => 0)];
    const before = numbers(thrown);
    this.thrown = true;
    this.rates = numbers(this.target).map((value, index) => value === before[index] ? GLIDE : EDGE);
  }

  // ---- Moves of its own ------------------------------------------------------------------------------------------
  /** The car has come or gone: room is made for it, or it is no longer kept. */
  park(car: boolean, still: boolean) {
    if (car === this.car) return;
    this.car = car;
    this.largest.clear();
    if (this.centred) this.look(this.subject, still);
  }

  /** Goes to a room, a storey or the whole house, seen from the same side. */
  look(subject: Subject, still: boolean) {
    this.subject = subject;
    this.centred = true;
    const {yaw, pitch} = this.target;
    const target = this.fitted(goodYaw(yaw),
      subject.storey === null ? HOME_PITCH : clamp(pitch, ...PITCHES));
    if (still) {
      this.jumpTo(target);
      return;
    }
    this.target = target;
    this.flying = true;
    this.thrown = false;
    this.rates = numbers(target).map(() => MOVE);
  }

  private jumpTo(view: View) {
    this.view = view;
    this.stop();
  }

  private stop() {
    this.target = this.view;
    this.speed = numbers(this.view).map(() => 0);
    this.flying = false;
    this.thrown = false;
  }

  /** Everything is where it goes, at once. */
  finish() {
    this.jumpTo(this.target);
  }

  /** Let go and not yet at rest. */
  get gliding() {
    return this.moving && this.thrown;
  }

  get moving() {
    return this.view !== this.target;
  }

  /** One step of `dt` seconds. */
  step(dt: number) {
    if (!this.moving) return;
    const to = numbers(this.target);
    const left = {far: false};
    const next = numbers(this.view).map((value, index) => {
      const w = this.rates[index] ?? MOVE, goal = to[index] ?? value, off = value - goal;
      const push = (this.speed[index] ?? 0) + w * off, fade = Math.exp(-w * dt), fine = FINE[index] ?? 1;
      const rest = (off + push * dt) * fade;
      const speed = ((this.speed[index] ?? 0) - w * push * dt) * fade;
      this.speed[index] = speed;
      if (Math.abs(rest * fine) > 0.06 || Math.abs(speed * fine) > 2) left.far = true;
      return goal + rest;
    });
    if (!left.far) {
      this.finish();
      return;
    }
    const view = viewOf(next);
    // Turning, the house stands in the middle all the way.
    this.view = this.centred && !this.flying ? this.fitted(view.yaw, view.pitch) : view;
  }
}

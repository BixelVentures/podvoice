// The house on its sheet: keeps the camera and the names over house-paint.ts's dots, and takes the fingers. One finger
// turns the house (thrown, it glides), two bring it closer, move it and turn it around themselves, a tap on a room goes
// there, a tap beside it or a double tap shows everything. A frame is asked for only while something moves.
import {Velocity} from '../../ui/rest-gesture';
import {TAP_SLOP, touchesHeld} from '../../ui/tap';
import {onPanelInterrupt} from '../interrupt';
import {Camera} from './house-camera';
import type {Spot, Subject, View} from './house-camera';
import {TALL} from './house-model';
import type {House} from './house-model';
import {paintHouse} from './house-paint';
import type {Inks, Look, Rgb} from './house-paint';
import {Walls} from './house-walls';
import type {Point} from '../../lib/ha/house';

/** What is not looked at steps back: another room, and the storeys below; those above are lifted away. */
const BESIDE_ROOM = 0.42;
const STOREY_BELOW = 0.1;

/** Air round the storeys' keys. */
const KEYS_AIR = 14;
const DOUBLE_MS = 320;
const DOUBLE_PX = 40;
/** Two fingers turn the house only when they mean to (radians). */
const TWIST = 0.16;
/** The air between a storey's name and its corner, and between two names. */
const BESIDE = 14;
const APART = 4;

/** The car as Home Assistant has it: told of now, or only known to be there. */
export type CarSeen = 'known' | 'unknown';

/** The page's own colours (styles/tokens.css), as the chip wants them. */
function inksOf(node: Element): Inks & {seen: Record<CarSeen, Rgb>} {
  const style = getComputedStyle(node);
  const ink = (name: string, fallback: string) => {
    const hex = /^#([0-9a-f]{6})$/i.exec(style.getPropertyValue(name).trim())?.[1] ?? fallback;
    const part = (at: number) => parseInt(hex.slice(at, at + 2), 16) / 255;
    return [part(0), part(2), part(4)] as const;
  };
  const seen = {known: ink('--color-pv-car-parked', '5E6B63'), unknown: ink('--color-pv-car-unknown', '8C918D')};
  return {quiet: ink('--color-pv-ink-3', '5F5E5A'), dim: ink('--color-pv-light-track', 'E2B04A'),
    bright: ink('--color-pv-light-dot', 'C08410'), tire: ink('--color-pv-ink', '18181A'), car: seen.unknown, seen};
}

export interface HouseParts {
  /** The area that takes the fingers; the canvas fills it. */
  area: HTMLElement;
  canvas: HTMLCanvasElement;
  rooms: readonly (HTMLElement | null)[];
  storeys: readonly (HTMLElement | null)[];
  /** No motion of its own: every move is there at once. */
  still: () => boolean;
  /** Another storey, or all of them (null), is looked at. */
  onStorey: (storey: number | null) => void;
  /** The storeys' keys over the lower right corner. */
  keys: HTMLElement | null;
  /** The car to begin with; null: none, or it is out driving. */
  car: CarSeen | null;
}

/** Two fingers' middle, how far apart they are and which way they lie; one finger is its own middle. */
interface Grip extends Spot {
  apart: number;
  way: number;
}

interface Hand {
  view: View;
  at: Grip;
  /** What of the plan was under it. */
  point: Point;
  /** How far two fingers have gone round, and how much of it turned nothing. */
  round: number;
  idle: number | null;
  way: number;
}

/** The way from one angle to another, the short way round. */
const arc = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

export function stageHouse(house: House, parts: HouseParts) {
  const {area, canvas} = parts;
  const size = {w: 0, h: 0};
  let dots = 1;
  const camera = new Camera(house);
  let subject: Subject = {storey: null, room: null};
  // The looks now and where they are going: every room's, then every storey's own (its stairs and rim).
  const calm = (): Look => ({lit: 0, level: 0, near: 0, there: 1});
  const looks = [...[...house.rooms, ...house.storeys].map(calm), {...calm(), there: 0}];
  const carAt = looks.length - 1;
  const walls = new Walls(house);
  const inks = inksOf(area);
  let car: CarSeen | null = null;
  const wanted = looks.map(calm);
  let levels: readonly (number | null)[] = [];
  let frame: number | null = null;
  let last = 0;

  const painter = paintHouse(canvas, house, inks, () => { draw(); });

  // ---- Names -----------------------------------------------------------------------------------------------------
  // Each name's size on the sheet, whether it is shown, and how far it has stepped aside for another.
  const tags = [...parts.rooms, ...parts.storeys].map(node => ({node, w: 0, h: 0, shown: false, aside: 0, to: 0}));
  const measureNames = () => {
    for (const tag of tags) {
      tag.w = tag.node?.offsetWidth ?? 0;
      tag.h = tag.node?.offsetHeight ?? 0;
    }
  };
  /** Where every name wants to be: a room's on its floor, a storey's beside its leftmost corner. */
  const spots = (): Spot[] => [
    ...house.rooms.map(room => camera.project(room.label, camera.view.lifts[room.storey] ?? 0)),
    ...house.storeys.map((storey, index) => {
      const corners = storey.outline.map(corner => camera.project(corner, camera.view.lifts[index] ?? 0));
      const x = Math.min(...corners.map(corner => corner.x));
      // Two corners share the leftmost place while the house is turned from one to the other.
      const weights = corners.map(corner => Math.exp((x - corner.x) / 30));
      const y = corners.reduce((sum, corner, at) => sum + corner.y * (weights[at] ?? 0), 0) /
        weights.reduce((sum, weight) => sum + weight, 0);
      return {x: x - BESIDE - (tags[house.rooms.length + index]?.w ?? 0) / 2, y};
    }),
  ];
  /** Names that would meet step aside, up and down only, the more the more they would have covered each other. */
  const stepAside = (at: readonly Spot[]) => {
    for (const tag of tags) tag.to = 0;
    for (let round = 0; round < 8; round++) {
      tags.forEach((a, i) => {
        if (!a.shown) return;
        tags.slice(i + 1).forEach((b, k) => {
          const p = at[i], q = at[i + 1 + k];
          if (!b.shown || !p || !q) return;
          const beside = (a.w + b.w) / 2 + APART - Math.abs(p.x - q.x);
          const over = q.y + b.to - p.y - a.to;
          const covered = (a.h + b.h) / 2 + APART - Math.abs(over);
          if (beside <= 0 || covered <= 0) return;
          const step = Math.min(covered, beside) / 2 * (over < 0 ? -1 : 1);
          a.to -= step;
          b.to += step;
        });
      });
    }
    // The lowest storey's name goes over or under the car, whichever is nearer.
    const tag = tags[house.rooms.length], spot = at[house.rooms.length];
    if (!car || !house.car || !tag?.shown || !spot) return;
    const feet = house.car.map(corner => camera.project(corner, 0));
    const roof = house.car.map(corner => camera.project(corner, TALL));
    const all = [...feet, ...roof], over = tag.w / 2 + APART, high = tag.h / 2 + APART;
    if (Math.max(...feet.map(({x}) => x)) < spot.x - over || Math.min(...feet.map(({x}) => x)) > spot.x + over) return;
    const above = Math.min(...all.map(({y}) => y)) - high - spot.y;
    const under = Math.max(...all.map(({y}) => y)) + high - spot.y;
    if (above < tag.to && under > tag.to) tag.to = -above < under ? above : under;
  };

  // ---- Drawing ---------------------------------------------------------------------------------------------------
  /** `ease`: how far the names have come on their way aside, 0-1. True: they are not there yet. */
  const draw = (ease = 1): boolean => {
    if (!size.w) return false;
    painter?.paint(camera.view, camera.middle, dots, looks, walls.standing);
    const at = spots();
    stepAside(at);
    let more = false;
    tags.forEach((tag, index) => {
      const spot = at[index];
      if (!tag.node || !spot) return;
      const left = tag.to - tag.aside;
      if (Math.abs(left) < 0.3) tag.aside = tag.to;
      else {
        tag.aside += left * ease;
        more = more || ease < 1;
      }
      tag.node.style.transform =
        `translate(${spot.x.toFixed(2)}px,${(spot.y + tag.aside).toFixed(2)}px) translate(-50%,-50%)`;
    });
    return more;
  };
  const aim = () => {
    wanted.forEach((look, index) => {
      const room = house.rooms[index];
      const level = levels[index] ?? null;
      const storey = room ? room.storey : index === carAt ? 0 : index - house.rooms.length;
      look.lit = level === null ? 0 : 1;
      // A room that goes dark keeps its strength while its colour leaves.
      if (level !== null) look.level = level;
      look.near = room && subject.room === index ? 1 : 0;
      look.there = subject.storey === null || subject.room === index ? 1
        : storey > subject.storey ? 0 : storey < subject.storey ? STOREY_BELOW
          : subject.room === null ? 1 : BESIDE_ROOM;
      if (index === carAt && !car) look.there = 0;
    });
  };
  // Every name of what is looked at; one name in a room.
  const turnTo = (next: Subject) => {
    if (next.storey !== subject.storey) parts.onStorey(next.storey);
    subject = next;
    tags.forEach((tag, index) => {
      const room = house.rooms[index];
      tag.shown = room
        ? (next.room === null ? next.storey === null || next.storey === room.storey : next.room === index)
        : next.storey === null;
      tag.node?.toggleAttribute('data-away', !tag.shown);
      if (room) tag.node?.toggleAttribute('data-near', next.room === index);
    });
    area.dataset.focus = next.room === null ? '' : String(next.room);
    measureNames();
    aim();
  };

  // ---- Frames ----------------------------------------------------------------------------------------------------
  const step = (now: number) => {
    frame = null;
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    const still = parts.still();
    const part = still ? 1 : 1 - Math.exp(-dt * 13);
    let more = false;
    looks.forEach((look, index) => {
      const to = wanted[index];
      if (!to) return;
      for (const key of ['lit', 'level', 'near', 'there'] as const) {
        const left = to[key] - look[key];
        if (Math.abs(left) < 0.01) look[key] = to[key];
        else {
          look[key] += left * part;
          more = true;
        }
      }
    });
    camera.step(dt);
    if (walls.step(camera.view.yaw, subject.room, still ? null : dt)) more = true;
    if (draw(part)) more = true;
    if (more || camera.moving) go();
  };
  const go = () => {
    if (frame !== null) return;
    if (!last || performance.now() - last > 100) last = performance.now();
    frame = requestAnimationFrame(step);
  };

  // ---- Places ----------------------------------------------------------------------------------------------------
  const show = (next: Subject) => {
    turnTo(next);
    camera.look(next, parts.still());
    go();
  };
  const showRoom = (room: number | null) => {
    show({room, storey: room === null ? null : house.rooms[room]?.storey ?? null});
  };
  const measure = () => {
    const w = area.clientWidth, h = area.clientHeight;
    if (!w || !h || (w === size.w && h === size.h)) return;
    size.w = w;
    size.h = h;
    // The page itself may be drawn larger or smaller (lib/ui/stage.ts).
    dots = Math.min(2, (window.devicePixelRatio || 1) * area.getBoundingClientRect().width / w || 1);
    canvas.width = Math.round(w * dots);
    canvas.height = Math.round(h * dots);
    const {keys} = parts;
    camera.resize(w, h, keys ? {w: w - keys.offsetLeft + KEYS_AIR, h: h - keys.offsetTop + KEYS_AIR} : undefined);
    walls.step(camera.view.yaw, subject.room, null);
    measureNames();
    draw();
  };

  // ---- Fingers ---------------------------------------------------------------------------------------------------
  const fingers = new Map<number, Spot>();
  let hand: Hand | null = null;
  let velocity = new Velocity();
  let from: Spot = {x: 0, y: 0};
  // `slack`: one finger that has not moved yet turns nothing; `tap`: lifted now, it is a tap; `spent`: this touch does
  // nothing more.
  let slack = false;
  let tap = false;
  let spent = false;
  let tapped: (Spot & {at: number}) | null = null;

  const local = (event: PointerEvent) => {
    const box = area.getBoundingClientRect();
    const k = box.width / size.w || 1;
    return {x: (event.clientX - box.left) / k, y: (event.clientY - box.top) / k};
  };
  const grip = (): Grip => {
    const [a, b] = [...fingers.values()];
    if (!a) return {x: 0, y: 0, apart: 0, way: 0};
    return b ? {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.max(24, Math.hypot(a.x - b.x, a.y - b.y)),
      way: Math.atan2(b.y - a.y, b.x - a.x)} : {...a, apart: 0, way: 0};
  };
  const take = () => {
    const at = grip();
    const point = camera.take(at.apart ? at : undefined);
    hand = {view: camera.view, at, point, round: 0, idle: null, way: at.way};
    velocity = new Velocity();
    velocity.add(performance.now(), at.x, at.y);
  };
  const settle = (speed: Spot = {x: 0, y: 0}, turned = true, around?: Spot) => {
    hand = null;
    if (camera.leaves) {
      show({storey: null, room: null});
      return;
    }
    camera.letGo(speed, turned, around);
    if (parts.still()) camera.finish();
    go();
  };
  const press = (at: Spot) => {
    const now = performance.now();
    const twice = tapped && now - tapped.at < DOUBLE_MS && Math.hypot(at.x - tapped.x, at.y - tapped.y) < DOUBLE_PX;
    tapped = twice ? null : {...at, at: now};
    showRoom(twice ? null : walls.roomAt(at, subject.storey, (point, storey, up) =>
      camera.project(point, (camera.view.lifts[storey] ?? 0) + up)) ?? camera.roomAt(at));
  };
  const down = (event: PointerEvent) => {
    if (!size.w || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if (!fingers.size) {
      // A finger on a gliding house only stops it.
      tap = !camera.gliding;
      spent = false;
    }
    fingers.set(event.pointerId, local(event));
    if (fingers.size > 2) {
      spent = true;
      if (hand) settle();
    }
    if (spent) return;
    slack = fingers.size === 1;
    if (!slack) {
      tap = false;
      // Two fingers look at the storey, not at one room.
      if (subject.room !== null) {
        turnTo({storey: subject.storey, room: null});
        camera.subject = subject;
        go();
      }
    }
    from = local(event);
    take();
  };
  const move = (event: PointerEvent) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, local(event));
    if (spent) return;
    const now = grip();
    if (slack) {
      if (Math.hypot(now.x - from.x, now.y - from.y) <= TAP_SLOP) return;
      slack = false;
      tap = false;
      // From here, so the house does not leap the slop.
      take();
      return;
    }
    if (!hand) return;
    velocity.add(performance.now(), now.x, now.y);
    if (now.apart) {
      hand.round += arc(hand.way, now.way);
      hand.way = now.way;
      if (hand.idle === null && Math.abs(hand.round) > TWIST) hand.idle = hand.round;
      camera.pinch(hand.view, hand.point, now, now.apart / hand.at.apart,
        hand.idle === null ? 0 : hand.round - hand.idle);
    } else camera.turn(hand.view, now.x - hand.at.x, now.y - hand.at.y);
    go();
  };
  const up = (event: PointerEvent) => {
    if (!fingers.has(event.pointerId)) return;
    const called = event.type === 'pointercancel' || touchesHeld();
    if (called) spent = true;
    const at = fingers.get(event.pointerId) ?? {x: 0, y: 0};
    const around = grip();
    fingers.delete(event.pointerId);
    if (spent) {
      if (hand) settle();
      return;
    }
    const speed = velocity.get(performance.now());
    const pace = {x: speed.x * 1000, y: speed.y * 1000};
    if (around.apart) {
      // Two fingers let go: the house comes to rest. One that stays turns it only once it moves again.
      settle(pace, false, around);
      slack = true;
      from = [...fingers.values()][0] ?? from;
    } else if (tap) {
      hand = null;
      press(at);
    } else if (hand) settle(slack ? undefined : pace);
  };
  const win = window;
  area.addEventListener('pointerdown', down);
  win.addEventListener('pointermove', move);
  win.addEventListener('pointerup', up);
  win.addEventListener('pointercancel', up);
  const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
  watch?.observe(area);
  // The browser may let go of the picture while the page is away.
  const awake = onPanelInterrupt(() => { draw(); });
  const park = (next: CarSeen | null, still: boolean) => {
    car = house.car && next;
    if (car) painter?.tint(inks.seen[car]);
    camera.park(car !== null, still);
    aim();
  };
  park(parts.car, true);
  turnTo(subject);
  Object.assign(looks[carAt] ?? {}, wanted[carAt]);
  measure();

  return {
    showRoom,
    showStorey(storey: number | null) { show({storey, room: null}); },
    /** How bright each room is (0-1), or null: dark, or nobody knows. */
    light(next: readonly (number | null)[]) {
      levels = next;
      aim();
      go();
    },
    /** The car as it is known now; null: it is not here. */
    car(next: CarSeen | null) {
      park(next, parts.still());
      go();
    },
    room: () => subject.room,
    destroy() {
      if (frame !== null) cancelAnimationFrame(frame);
      watch?.disconnect();
      awake();
      painter?.destroy();
      area.removeEventListener('pointerdown', down);
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', up);
      win.removeEventListener('pointercancel', up);
    },
  };
}

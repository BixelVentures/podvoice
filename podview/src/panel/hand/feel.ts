// How the wall answers a hand, once per screen picture. This is the one place to change the feel; it reads the
// practice's wall and engine and writes styles, two canvases and the page's scroller.
//
//  - The wall steps back a little; the held thing rises, and its shadow falls below it in the wall's own squares.
//  - Leaning, it tips that way, squares fill the gap, and the next thing begins to rise.
//  - The hand itself stands with its finger tips on what it holds and goes with it: a step is the hand's own way from
//    one thing to the next. Closed, it presses the thing down, lifts the volume, and takes the page along.
//
// An element takes part by its data attributes: data-hand="<id>" (data-kind, data-part, and --hand-dot, its dots'
// tone) with a data-hand-body and a data-hand-veil inside, in a data-hand-layer="<page>" with a data-hand-scroll.
import type {MotionValue} from 'motion/react';
import type {Frame} from './camera';
import type {Lean, Pull} from './engine';
import type {Rgb} from './hand-drawing';
import {Glass} from './hand-glass';
import {Hands, words} from './hand-live';
import type {Point} from './poses';
import type {PageId, Practice, Surface} from './practice';
import {DIRECTION, GRID, openPen, paintEdge, paintLevel, paintShadow} from './squares';
import type {Box} from './squares';
import type {Kind, Thing} from './wall';

export const LOOK = {
  /** The hand: its palm, px. */
  palm: 86,
  /** px of page per palm of hand: a list, a page on its way home, a cover on its way to the next. */
  scroll: 550, page: 330, cover: 460,
  /** So much of a palm the drawn hand goes along when it steers nothing, px. */
  stray: 150,
  veil: 0.3, veilDark: 0.12,
  day: '#E9E7E2', night: '#17171A',
} as const;
/** The player's cover, in the player (ui/Player.tsx). */
export const COVER = {x: 60, y: 84, size: 252};

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const smooth = (value: number) => {
  const k = clamp(value);
  return k * k * (3 - 2 * k);
};
const px = (value: number) => `${value.toFixed(2)}px`;
const rgb = (hex: string): Rgb => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;

/** Goes to its goal as a critically damped spring, `quick` a second. */
class Spring {
  value: number;
  speed = 0;
  constructor(value = 0) { this.value = value; }
  to(goal: number, quick: number, seconds: number) {
    this.speed += ((goal - this.value) * quick * quick - 2 * quick * this.speed) * seconds;
    this.value += this.speed * seconds;
    if (Math.abs(goal - this.value) < 0.001 && Math.abs(this.speed) < 0.01) this.set(goal);
    return this.value;
  }
  set(value: number) {
    this.value = value;
    this.speed = 0;
  }
}

/** A thing's own node, and how far it has risen. */
interface Lift {
  node: HTMLElement;
  body: HTMLElement | null;
  veil: HTMLElement | null;
  tone: string;
  round: number;
  up: Spring;
  x: number;
  y: number;
}
interface Moment {now: number; seconds: number; held: boolean; pull: Pull | null; lean: Lean | null}

export class Feel implements Surface {
  private at = 0;
  private size = {w: 0, h: 0};
  private scale = 1;
  private stale = true;
  private things = new Map<string, Thing>();
  private readonly lifts = new Map<string, Lift>();
  private layer: HTMLElement | null = null;
  private scroller: HTMLElement | null = null;
  /** The scroller's own place, finer than whole px, and where it is on its way to. */
  private scroll = {at: 0, from: null as number | null, goal: null as number | null, speed: 0, spot: {x: 0, y: 0}};
  private page: {id: PageId; x: MotionValue<number>} | null = null;
  private readonly pageX = new Spring();
  private readonly cover = new Spring();
  private song = 0;
  private readonly blob = {left: new Spring(), top: new Spring(), right: new Spring(), bottom: new Spring(),
    height: new Spring(), round: 24, reach: 30, side: 0, on: false};
  private readonly level = {show: 0, at: 0, id: '', words: [] as Box[]};
  private readonly hands = new Hands();
  private readonly hand = {picture: null as Frame | null, there: 0, shut: 0, key: '',
    slow: {x: 0, y: 0}, last: {x: 0, y: 0}, slip: {x: 0, y: 0}};
  private drew = false;

  private readonly root: HTMLElement;
  private readonly practice: Practice;
  private readonly under: HTMLCanvasElement;
  private readonly over: HTMLCanvasElement;
  private readonly glass: Glass;
  /** Reduced motion: the thing is held or not; nothing tips or grows. */
  private readonly still: boolean;

  constructor(root: HTMLElement, practice: Practice, {under, over, glass, still}:
    {under: HTMLCanvasElement; over: HTMLCanvasElement; glass: HTMLCanvasElement; still: boolean}) {
    this.root = root;
    this.practice = practice;
    this.under = under;
    this.over = over;
    this.glass = new Glass(glass);
    this.still = still;
    this.song = practice.store.getState().music.at;
    practice.surface = this;
  }

  close() {
    this.glass.close();
    this.practice.surface = null;
  }

  /** The page changed: read where things stand before the next picture. */
  touch() { this.stale = true; }

  /** The open page's own way to the side. */
  bind(id: PageId, x: MotionValue<number>) {
    this.page = {id, x};
    this.pageX.set(0);
  }

  // ---- the page's scroller

  run(speed: number) { this.scroll.speed = -speed * LOOK.scroll; }

  stop() {
    this.scroll.speed = 0;
    this.scroll.goal = null;
  }

  follow(id: string) {
    const thing = this.things.get(id);
    const {scroller} = this;
    if (!thing || !scroller?.contains(this.lifts.get(id)?.node ?? null)) return;
    const view = this.box(scroller);
    // Room below for the hand that holds it.
    const low = thing.y + thing.h - (view.y + view.h - 130);
    const high = view.y + 24 - thing.y;
    if (low > 0 || high > 0) this.scroll.goal = (this.scroll.goal ?? scroller.scrollTop) + (low > 0 ? low : -high);
    this.scroll.at = scroller.scrollTop;
  }

  private box(node: Element): Box {
    const from = this.root.getBoundingClientRect();
    const own = node.getBoundingClientRect();
    const {scale} = this;
    return {x: (own.left - from.left) / scale, y: (own.top - from.top) / scale, w: own.width / scale,
      h: own.height / scale};
  }

  private measure() {
    this.clear.id = '';
    const {root, practice} = this;
    const {page, ringing} = practice.store.getState();
    this.stale = false;
    this.size = {w: root.offsetWidth, h: root.offsetHeight};
    this.scale = root.getBoundingClientRect().width / (this.size.w || 1) || 1;
    const name = ringing ? 'alarm' : page ?? 'home';
    this.layer = [...root.querySelectorAll<HTMLElement>(`[data-hand-layer="${name}"]`)].at(-1) ?? null;
    this.scroller = this.layer?.querySelector<HTMLElement>('[data-hand-scroll]') ?? null;
    const view = this.scroller ? this.box(this.scroller) : null;
    const nodes = [...this.layer?.querySelectorAll<HTMLElement>('[data-hand]') ?? []];
    if (!ringing) nodes.push(...root.querySelectorAll<HTMLElement>('[data-hand="player"]'));
    this.things = new Map(nodes.map(node => {
      const id = node.dataset.hand ?? '';
      const box = this.box(node);
      const inside = view && this.scroller?.contains(node);
      const seen = !inside || (box.y + box.h > view.y + 24 && box.y < view.y + view.h - 24);
      if (this.lifts.get(id)?.node !== node) this.adopt(id, node);
      return [id, {id, kind: (node.dataset.kind ?? 'plain') as Kind, part: node.dataset.part ?? name, seen, ...box}];
    }));
    practice.wall.place([...this.things.values()]);
  }

  private adopt(id: string, node: HTMLElement) {
    const old = this.lifts.get(id);
    if (old) this.settle(old);
    const body = node.querySelector<HTMLElement>('[data-hand-body]');
    const round = parseFloat(getComputedStyle(body?.firstElementChild ?? node).borderTopLeftRadius) || 24;
    this.lifts.set(id, {node, body, veil: node.querySelector<HTMLElement>('[data-hand-veil]'), x: 0, y: 0,
      tone: getComputedStyle(node).getPropertyValue('--hand-dot').trim() || '#5F5E5A', up: new Spring(),
      round: Math.min(round, 32)});
  }

  private settle({node, body, veil, up}: Lift) {
    up.set(0);
    node.style.zIndex = '';
    if (body) body.style.transform = '';
    if (veil) veil.style.opacity = '0';
  }

  // ---- one screen picture

  tick(now: number) {
    const seconds = Math.min(0.034, Math.max(0, now - (this.at || now)) / 1000);
    this.at = now;
    if (this.stale) this.measure();
    const {practice} = this;
    const {phase} = practice.store.getState();
    const awake = phase === 'awake' || phase === 'holding';
    const moment: Moment = {now, seconds, held: phase === 'holding', pull: practice.engine.pull(now),
      lean: awake && phase !== 'holding' ? practice.engine.lean(now) : null};
    this.scrolled(moment);
    const slid = this.slide(moment);
    const focus = awake && !slid ? practice.wall.focus : null;
    const thing = focus === null ? null : this.things.get(focus) ?? null;
    const share = moment.lean ? smooth((moment.lean.share - 0.25) / 0.75) : 0;
    const next = moment.lean?.to && share > 0 ? this.things.get(moment.lean.to) ?? null : null;
    this.shade(moment, thing);
    this.raise(moment, thing, next, share);
    this.covers(moment, thing);
    this.paint(moment, thing, next, share);
  }

  private scrolled({seconds, held, pull}: Moment) {
    const {scroll, scroller, practice} = this;
    if (!scroller) return;
    const {wall} = practice;
    const pulled = held && pull?.axis === 'y' && wall.thing()?.kind === 'plain';
    const before = scroller.scrollTop;
    if (pulled) {
      if (scroll.from === null) {
        scroll.from = before;
        scroll.spot = wall.middle();
      }
      scroll.at = scroll.from - pull.moved * LOOK.scroll;
    } else {
      scroll.from = null;
      if (scroll.speed) {
        scroll.at += scroll.speed * seconds;
        scroll.speed *= Math.exp(-3.6 * seconds);
        if (Math.abs(scroll.speed) < 25) scroll.speed = 0;
      } else if (scroll.goal !== null) {
        scroll.at += (scroll.goal - scroll.at) * (1 - Math.exp(-14 * seconds));
        if (Math.abs(scroll.goal - scroll.at) < 0.5) scroll.goal = null;
      } else {
        scroll.at = before;
        return;
      }
    }
    const most = scroller.scrollHeight - scroller.clientHeight;
    // Past an end it gives a little, and holds.
    if (scroll.at < 0 || scroll.at > most) {
      if (!pulled) scroll.speed = 0;
      scroll.at = clamp(scroll.at, 0, most);
      scroll.goal = null;
    }
    scroller.scrollTop = scroll.at;
    if (Math.abs(scroller.scrollTop - before) < 0.01) return;
    this.measure();
    if (pulled || scroll.speed) practice.keep(scroll.spot);
  }

  // The page goes home with the hand, and back again if it did not come far enough.
  private slide({seconds, held, pull}: Moment) {
    const {page, pageX, practice} = this;
    const open = practice.store.getState().page;
    if (open === null || page?.id !== open) {
      pageX.set(0);
      return false;
    }
    const pulls = held && pull?.axis === 'x' && practice.wall.thing()?.kind !== 'music' && practice.wall.home;
    const goal = pulls ? Math.max(0, pull.moved * LOOK.page) : 0;
    if (pulls) pageX.set(goal);
    else pageX.to(0, 16, seconds);
    const x = pageX.value < 0.3 ? 0 : pageX.value;
    if (page.x.get() !== x) page.x.set(x);
    return x > 3;
  }

  // The shadow follows the held thing, its leading edges quicker: it stretches from thing to thing.
  private shade({seconds, held, lean}: Moment, thing: Thing | null) {
    const {blob} = this;
    const by = lean ? DIRECTION[lean.way].x * lean.share : 0;
    if (thing) {
      const goal = {left: thing.x, right: thing.x + thing.w, top: thing.y, bottom: thing.y + thing.h};
      for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
        const spring = blob[edge];
        if (!blob.on || this.still) spring.set(goal[edge]);
        const leading = edge === 'left' || edge === 'top' ? goal[edge] < spring.value : goal[edge] > spring.value;
        spring.to(goal[edge], leading ? 30 : 16, seconds);
      }
      const near = Math.min(1, seconds * 14);
      blob.on = true;
      blob.reach += ((thing.h < 100 ? 10 : 30) - blob.reach) * near;
      blob.round += ((this.lifts.get(thing.id)?.round ?? 24) - blob.round) * near;
    }
    blob.side += (by * 14 - blob.side) * Math.min(1, seconds * 18);
    blob.height.to(thing ? held ? 0.5 : 1 : 0, thing ? 16 : 11, seconds);
    if (!thing && blob.height.value < 0.02) {
      blob.height.set(0);
      blob.on = false;
    }
  }

  private raise({seconds, held, pull, lean}: Moment, thing: Thing | null, next: Thing | null, share: number) {
    const dark = this.practice.store.getState().ringing;
    const veiled = (dark ? LOOK.veilDark : LOOK.veil) * Math.min(1, this.blob.height.value * 1.1);
    for (const [id, lift] of this.lifts) {
      const own = id === thing?.id;
      const goal = own ? held ? 0.55 : 1 : id === next?.id ? share * 0.4 : 0;
      const {up, body, veil, node} = lift;
      if (!goal && !up.value && !up.speed) continue;
      const height = this.still ? (up.set(goal), goal) : up.to(goal, own ? 24 : 18, seconds);
      const box = this.things.get(id);
      if (!box || (!goal && height < 0.01)) {
        this.settle(lift);
        continue;
      }
      const way = own && lean ? DIRECTION[lean.way] : null;
      const tip = way && lean ? lean.share * (lean.to ? 9 : 5) : 0;
      const pulled = own && held && pull?.axis === 'x' && box.kind !== 'music' ? clamp(pull.moved * 60, -12, 12) : 0;
      const near = Math.min(1, seconds * 26);
      lift.x += ((way ? way.x * tip : pulled) - lift.x) * near;
      lift.y += ((way ? way.y * tip : 0) - lift.y) * near;
      node.style.zIndex = own ? '31' : '30';
      if (veil) veil.style.opacity = (veiled * (1 - smooth(height * (held ? 1.9 : 1.05)))).toFixed(3);
      if (!body || this.still) continue;
      const grow = 1 + height * Math.min(0.07, 12 / Math.max(box.w, box.h));
      const wide = box.w < 400 ? 1 : 0.5;
      body.style.transform = `perspective(1400px) translate(${px(lift.x)}, ${px(lift.y - 5 * height)}) ` +
        `scale(${grow.toFixed(4)}) rotateY(${(lift.x * 0.32 * wide).toFixed(2)}deg) ` +
        `rotateX(${(-lift.y * 0.32).toFixed(2)}deg)`;
    }
  }

  // The cover follows the hand, with the next one behind it.
  private covers({seconds, held, pull}: Moment, thing: Thing | null) {
    const {cover} = this;
    const {music} = this.practice.store.getState();
    if (music.at !== this.song) {
      const by = music.at - this.song;
      if (Math.abs(by) === 1) cover.value += by * COVER.size;
      this.song = music.at;
    }
    const pulls = held && pull?.axis === 'x' && thing?.kind === 'music';
    if (pulls) cover.set(clamp(pull.moved * LOOK.cover, -COVER.size, COVER.size));
    else if (cover.value) cover.to(0, this.still ? 60 : 14, seconds);
    const strip = this.root.querySelector<HTMLElement>('[data-hand-covers]');
    if (strip) strip.style.transform = cover.value ? `translateX(${px(cover.value)})` : '';
  }

  // ---- the canvases

  private paint(moment: Moment, thing: Thing | null, next: Thing | null, share: number) {
    const {blob, size, practice, pageX} = this;
    const {ringing} = practice.store.getState();
    const at = this.stand(moment, thing, next);
    const busy = blob.on || pageX.value > 3 || at !== null || this.level.show > 0;
    if (!busy && !this.drew) return;
    this.drew = busy;
    const under = openPen(this.under, size.w, size.h);
    const over = openPen(this.over, size.w, size.h);
    if (!under || !over) return;
    if (pageX.value > 3 && this.layer) paintEdge(under, pageX.value, size.h, '#8C8A85');
    if (blob.on) {
      const height = blob.height.value;
      under.fillStyle = ringing ? LOOK.night : LOOK.day;
      under.globalAlpha = (ringing ? LOOK.veilDark : LOOK.veil) * Math.min(1, height * 1.1);
      under.fillRect(0, 0, size.w, size.h);
      under.globalAlpha = 1;
      const edges = {left: blob.left.value, top: blob.top.value, right: blob.right.value, bottom: blob.bottom.value};
      const speed = Math.max(...[blob.left, blob.top, blob.right, blob.bottom].map(edge => Math.abs(edge.speed)));
      paintShadow(under, size, {edges, round: blob.round, tone: this.tone(thing?.id), height, reach: blob.reach,
        side: blob.side, hurry: clamp(speed / 1500), towards: next ? {box: next, share} : null});
    }
    this.amount(over, moment, thing);
    const {hand, glass} = this;
    const lit = glass.begin(size.w, size.h);
    if (!at) return;
    const palm = LOOK.palm * (0.92 + 0.08 * hand.there) * (1 - 0.03 * hand.shut);
    this.hands.draw(lit ? glass : over, moment.now, (_center, side) =>
      // The tips stand there; the palm is below them, on the little finger's side.
      ({x: at.x + (side === 'right' ? 1 : -1) * LOOK.palm * 0.42, y: at.y + LOOK.palm * 0.62, palm}),
    {grid: GRID, tone: rgb(this.tone(thing?.id)), held: hand.shut, there: hand.there, night: ringing ? 1 : 0,
      clear: this.free(thing)});
  }

  private lastTone = '#5F5E5A';
  private tone(id?: string) {
    if (id !== undefined) this.lastTone = this.lifts.get(id)?.tone ?? this.lastTone;
    return this.lastTone;
  }

  /** Where an amount stands up: the player's cover, or the whole thing. */
  private place(thing: Thing): Box & {round: number} {
    if (thing.kind === 'music') {
      return {x: thing.x + COVER.x, y: thing.y + COVER.y, w: COVER.size, h: COVER.size, round: 20};
    }
    return {...thing, round: this.lifts.get(thing.id)?.round ?? 24};
  }

  private value(id: string) {
    const {volume, lamps} = this.practice.store.getState();
    if (id === 'player') return volume / 100;
    const own = id.startsWith('lamp-') ? lamps[Number(id.slice(5))] : undefined;
    return (own ?? Math.max(...lamps)) / 100;
  }

  private amount(pen: CanvasRenderingContext2D, {seconds, held, pull}: Moment, thing: Thing | null) {
    const {level} = this;
    // A row is too low for it: its own slider shows.
    const shows = held && pull?.axis !== 'x' && thing && thing.kind !== 'plain' && thing.h > 150;
    level.show += ((shows ? 1 : 0) - level.show) * Math.min(1, seconds * 15);
    if (level.show < 0.02) level.show = 0;
    if (shows && level.id !== thing.id) {
      level.id = thing.id;
      level.at = this.value(thing.id);
    }
    const own = this.things.get(level.id);
    if (!level.show || !own) {
      level.id = '';
      return;
    }
    if (shows) level.words = own.kind === 'music' ? [] : this.text(own.id);
    level.at += (this.value(level.id) - level.at) * Math.min(1, seconds * 26);
    const tone = own.kind === 'music' ? '#F7F6F3' : this.tone(own.id);
    paintLevel(pen, this.place(own), level.at, level.show, tone, level.words);
  }

  private text(id: string): Box[] {
    const body = this.lifts.get(id)?.body;
    if (!body) return [];
    const boxes: Box[] = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      const from = this.root.getBoundingClientRect();
      const own = range.getBoundingClientRect();
      if (own.width) boxes.push({x: own.left - from.left, y: own.top - from.top, w: own.width, h: own.height});
    }
    return boxes;
  }

  // ---- the hand

  private clear = {id: '', of: words([])};
  /** The held thing's words shine through the hand. */
  private free(thing: Thing | null) {
    if (thing && this.clear.id !== thing.id) this.clear = {id: thing.id, of: words(this.text(thing.id))};
    return this.clear.of;
  }

  /** Where thumb and index finger take hold of a thing: its lower right corner, as one holds a card. */
  private grasp(thing: Thing): Point {
    const {x, y, w, h} = this.place(thing);
    return {x: x + w - 38, y: y + h - (h < 130 ? h * 0.1 : 14)};
  }

  /** Where the finger tips are on the wall, px, or null when there is no hand to draw. */
  private stand(moment: Moment, thing: Thing | null, next: Thing | null): Point | null {
    const {hand, practice, size} = this;
    const {view} = practice;
    const {now, seconds, held} = moment;
    const {phase} = practice.store.getState();
    const awake = phase === 'awake' || phase === 'holding';
    const fresh = this.look(now);
    // A hand that is lost goes back into the wall by itself (hand-live.ts).
    if (view?.points || !practice.picture) {
      const goal = awake ? 1 : Math.min(1, (view?.waking ?? 0) * 1.5);
      hand.there += (goal - hand.there) * (1 - Math.exp(-seconds / (goal > hand.there ? 0.05 : 0.12)));
    }
    hand.shut += ((held ? 1 : 0) - hand.shut) * (1 - Math.exp(-seconds / 0.04));
    if (hand.there < 0.01) return null;
    const at = practice.engine.place(now);
    if (fresh) hand.slow = at;
    const slowly = 1 - Math.exp(-seconds / 0.7);
    hand.slow = {x: hand.slow.x + (at.x - hand.slow.x) * slowly, y: hand.slow.y + (at.y - hand.slow.y) * slowly};
    const own = thing ?? this.things.get(practice.wall.focus ?? '') ?? null;
    const from = own ? this.grasp(own) : {x: size.w / 2, y: size.h / 2};
    const {by, key} = this.away(moment, own, next, from, at);
    const place = {x: from.x + by.x, y: from.y + by.y};
    // The hand is where it is at once. Only a change of what it stands on is evened out.
    if (key !== hand.key) {
      hand.slip = fresh ? {x: 0, y: 0} : {x: hand.last.x - place.x, y: hand.last.y - place.y};
      hand.key = key;
    }
    const left = Math.exp(-seconds / 0.06);
    hand.slip = {x: hand.slip.x * left, y: hand.slip.y * left};
    hand.last = {x: place.x + hand.slip.x, y: place.y + hand.slip.y};
    return hand.last;
  }

  /** A new camera picture goes to the drawing at once. True when this hand has just come. */
  private look(now: number) {
    const {hand, practice: {picture}} = this;
    if (picture === hand.picture) return false;
    const fresh = !picture || !hand.picture || picture.now - hand.picture.now > 400;
    hand.picture = picture;
    if (picture) {
      const seen = picture.hands.slice(0, 1).map(({points, side = 'right'}) => ({points, side}));
      this.hands.add(seen, now, picture.aspect, picture.taken);
    }
    return fresh;
  }

  /** How far the hand has gone from what it holds, px, and what that way is counted from. */
  private away({held, pull, lean}: Moment, thing: Thing | null, next: Thing | null, from: Point, at: Point):
  {by: Point; key: string} {
    const {hand, practice} = this;
    const id = thing?.id ?? '';
    if (held && pull) {
      if (!pull.axis) return {by: {x: 0, y: 0}, key: `${id} held`};
      const amount = pull.axis === 'y' && thing && thing.kind !== 'plain';
      if (amount) {
        // It lifts the level's own surface.
        const rise = thing.h > 150 ? this.place(thing).h * 0.05 : 5;
        return {by: {x: 0, y: -clamp(pull.clicks * rise, -90, 150)}, key: `${id} amount`};
      }
      // The list runs under it; what lies there is held.
      if (pull.axis === 'y') return {by: {x: 0, y: clamp(pull.moved * 60, -36, 36)}, key: 'scroll'};
      const gain = thing?.kind === 'music' ? LOOK.cover : practice.wall.home ? LOOK.page : 60;
      return {by: {x: clamp(pull.moved * gain, -260, 700), y: 0}, key: `${id} pull`};
    }
    if (lean) {
      const way = DIRECTION[lean.way];
      const to = next ?? (lean.to ? this.things.get(lean.to) : null);
      // One step of the hand is its whole way from this thing to the next.
      const goal = to ? this.grasp(to) : {x: from.x + way.x * 16, y: from.y + way.y * 16};
      return {by: {x: (goal.x - from.x) * lean.share, y: (goal.y - from.y) * lean.share}, key: `${id} ${lean.way}`};
    }
    const stray = {x: (at.x - hand.slow.x) * LOOK.stray, y: (at.y - hand.slow.y) * LOOK.stray};
    return {by: {x: clamp(stray.x, -160, 160), y: clamp(stray.y, -160, 160)}, key: `${id} free`};
  }
}


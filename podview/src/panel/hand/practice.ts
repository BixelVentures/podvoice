// A made-up Hjem to practise on: what a hand's steps and pinches do to it. Nothing here reaches Home Assistant.
// Every picture from the camera comes in through `frame`. The store is what React shows; the engine and the wall are
// read by the drawing (feel.ts) on every screen picture.
import {create} from 'zustand';
import type {Frame} from './camera';
import {HandEngine} from './engine';
import type {HandEvent, HandView, Hint, Phase} from './engine';
import type {Point} from './poses';
import {Wall} from './wall';

/** The pages that open, by the tile that opens them. */
export const PAGES = {
  weather: 'Vejr', robot: 'Robotstøvsuger', lights: 'Lys', car: 'Tesla', queue: 'Kø', tasks: 'Pligter',
  recipe: 'Burgerboller', radio: 'Radio',
} as const;
export type PageId = keyof typeof PAGES;
const isPage = (id: string): id is PageId => id in PAGES;

export const SONGS = ['Langsom morgen', 'Sidste færge', 'Grønne bakker', 'Blå time', 'Rolig vind', 'Nattog',
  'Havregrød', 'Tynd is', 'Regn på ruden', 'Månelyst', 'Cykel hjem', 'Kaffe først', 'Oktober', 'Fyrskib',
  'Den lange vej', 'Vinterbad', 'Små lys', 'Hjemad'] as const;
export const STATIONS = ['Havnens Radio', 'Jazz ved bordet', 'Klassisk aften', 'Nyheder hele dagen', 'Gamle plader',
  'Børnenes time'] as const;
const LISTS = {songs: SONGS, stations: STATIONS} as const;
export type ListId = keyof typeof LISTS;
/** Which one a place in the list is; past either end it begins again. */
export function placeIn(list: ListId, at: number) {
  const {length} = LISTS[list];
  return (at % length + length) % length;
}

const CLICK = 5;                      // per cent
/** The volume may rise so much in one visit; more needs the glass, or a hand that was down. */
const LOUDER = 20;
export const RINGS_AFTER_MS = 5000;
/** Asleep this long on Hjem, and the hold is back at the player. */
export const FORGET_MS = 20_000;
/** A hand that never opens for this long hangs down or holds something: the camera looks for another one. */
const REST_MS = 2000;
const percent = (value: number) => Math.max(0, Math.min(100, value));

export interface Snapshot {
  phase: Phase;
  hint: Hint;
  focus: string | null;
  page: PageId | null;
  playing: boolean;
  volume: number;
  music: {list: ListId; at: number};
  lamps: readonly number[];
  /** The recipe's steps that are done. */
  steps: number;
  /** Seconds left; 0 while it rings; none: null. */
  timer: number | null;
  ringing: boolean;
}

/** What the page moves itself: its scroller. */
export interface Surface {
  /** Let go while it moved: palms a second, down is positive. */
  run: (speed: number) => void;
  stop: () => void;
  /** Bring it into sight. */
  follow: (id: string) => void;
}

export class Practice {
  readonly wall = new Wall();
  readonly engine = new HandEngine(this.wall);
  readonly store = create<Snapshot>(() => ({
    phase: 'away', hint: null, focus: null, page: null, playing: true, volume: 30, music: {list: 'songs', at: 0},
    lamps: [60, 40, 80, 30], steps: 1, timer: null, ringing: false,
  }));
  surface: Surface | null = null;
  view: HandView | null = null;
  /** The last picture with a hand, for its drawing. */
  picture: Frame | null = null;
  private readonly held = new Map<PageId | null, string>();
  private ringsAt: number | null = null;
  private asleepAt: number | null = null;
  private restFrom: number | null = null;
  private before = {volume: 0, lamps: [] as readonly number[]};
  /** The loudest this visit, set when it is first touched. */
  private ceiling: number | null = null;

  constructor() { this.wall.hold('player'); }

  frame(picture: Frame) {
    const {now, hands} = picture;
    if (hands.length) this.picture = picture;
    const {view, events} = this.engine.update(now, hands);
    this.view = view;
    for (const event of events) this.on(event, now);
    this.tick(now);
    this.publish({phase: view.phase, hint: view.hint});
  }

  /** How far a nudge must go: 1 is usual. */
  pace(stride: number) { this.engine.stride = stride; }

  /** Time passes, with or without a hand. */
  tick(now: number) {
    if (this.asleepAt !== null && now - this.asleepAt > FORGET_MS) {
      this.asleepAt = null;
      if (this.get().page === null && !this.get().ringing) this.wall.hold('player');
    }
    if (this.ringsAt === null) return;
    const timer = Math.max(0, Math.ceil((this.ringsAt - now) / 1000));
    if (timer !== this.get().timer) this.publish({timer});
    if (timer > 0) return;
    this.ringsAt = null;
    this.engine.drop();
    this.surface?.stop();
    this.remember();
    this.wall.home = false;
    this.wall.hold('stop');
    this.publish({ringing: true});
  }

  /** The page ran under the hand: it holds what lies in that place now. */
  keep(spot: Point) {
    this.wall.settle(spot);
    this.publish({});
  }

  /** The camera is off: no hand. */
  dark() {
    this.engine.reset();
    this.view = null;
    this.picture = null;
    this.restFrom = null;
    this.publish({phase: 'away', hint: null});
  }

  /** True once each time a hand has been there for a while without opening. */
  resting(now: number) {
    if (this.view?.phase !== 'seen' || this.view.hint !== 'open') this.restFrom = null;
    else this.restFrom ??= now;
    if (this.restFrom === null || now - this.restFrom < REST_MS) return false;
    this.restFrom = now;
    return true;
  }

  private get() { return this.store.getState(); }

  private publish(next: Partial<Snapshot>) {
    const before = this.get();
    const all: Partial<Snapshot> = {...next, focus: this.wall.focus};
    if ((Object.keys(all) as (keyof Snapshot)[]).some(key => all[key] !== before[key])) this.store.setState(all);
  }

  private on(event: HandEvent, now: number) {
    switch (event.type) {
      case 'wake':
        this.asleepAt = null;
        break;
      case 'sleep':
        this.asleepAt = now;
        this.ceiling = null;
        this.surface?.stop();
        break;
      case 'take': {
        const {volume, lamps} = this.get();
        this.before = {volume, lamps};
        this.surface?.stop();
        break;
      }
      case 'step':
        this.surface?.follow(event.id);
        break;
      case 'turn':
        this.turn(this.wall.focus ?? '', event.clicks);
        break;
      case 'run':
        this.surface?.run(event.speed);
        break;
      case 'did':
        if (event.what === 'amount') this.turn(event.id, event.clicks);
        else if (event.what === 'home') this.goHome();
        else if (event.what === 'next' || event.what === 'previous') this.skip(event.what === 'next' ? 1 : -1);
        else if (event.what === 'press') this.press(event.id, now);
    }
  }

  private turn(id: string, clicks: number) {
    const by = clicks * CLICK;
    const {volume, lamps} = this.before;
    if (id === 'player') {
      this.ceiling ??= percent(volume + LOUDER);
      this.publish({volume: Math.min(this.ceiling, percent(volume + by))});
    } else this.publish({lamps: lamps.map((lamp, index) =>
      id === 'lights' || id === `lamp-${String(index)}` ? percent(lamp + by) : lamp)});
  }

  private skip(by: number) {
    const {music: {list, at}} = this.get();
    this.publish({music: {list, at: at + by}, playing: true});
  }

  private press(id: string, now: number) {
    const {playing, timer, lamps} = this.get();
    const [what = '', number = ''] = id.split('-');
    const index = Number(number);
    if (id === 'player') this.publish({playing: !playing});
    else if (id === 'back') this.goHome();
    else if (id === 'timer') {
      // A timer that runs is never stopped by hand.
      if (timer === null) this.startTimer(now, RINGS_AFTER_MS);
    } else if (id === 'stop') this.endTimer();
    else if (id === 'more') {
      this.endTimer();
      this.startTimer(now, 60_000);
    } else if (what === 'song') this.publish({music: {list: 'songs', at: index}, playing: true});
    else if (what === 'station') this.publish({music: {list: 'stations', at: index}, playing: true});
    else if (what === 'step') this.publish({steps: index < this.get().steps ? index : index + 1});
    else if (what === 'lamp') this.publish({lamps: lamps.map((lamp, at) => at === index ? lamp ? 0 : 60 : lamp)});
    else if (isPage(id)) this.open(id);
  }

  private startTimer(now: number, ms: number) {
    this.ringsAt = now + ms;
    this.publish({timer: Math.ceil(ms / 1000)});
  }

  private endTimer() {
    const {page} = this.get();
    this.wall.home = page !== null;
    this.wall.hold(this.held.get(page) ?? 'player');
    this.publish({ringing: false, timer: null});
  }

  private remember() {
    if (this.wall.focus) this.held.set(this.get().page, this.wall.focus);
  }

  private open(page: PageId) {
    this.remember();
    this.wall.home = true;
    const {music, steps} = this.get();
    const own: Partial<Record<PageId, string>> = {
      weather: 'weather-now', lights: 'lamp-0', recipe: `step-${String(steps)}`,
      queue: `song-${String(music.list === 'songs' ? placeIn('songs', music.at) : 0)}`,
      radio: `station-${String(music.list === 'stations' ? placeIn('stations', music.at) : 0)}`,
    };
    this.wall.hold(own[page] ?? 'back');
    this.publish({page});
  }

  // Back to the tile one came from.
  private goHome() {
    const {page} = this.get();
    if (!page) return;
    this.surface?.stop();
    this.wall.home = false;
    this.wall.hold(page);
    this.publish({page: null});
  }
}

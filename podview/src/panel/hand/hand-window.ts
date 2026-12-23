// What the finder gets to see. Never the whole sharp picture: MediaPipe shrinks whatever it gets to 192 points across by
// picking single pixels (GL_LINEAR, no mipmap), so a large picture makes it blind, and a wide one makes a hand tiny.
// It gets a window, shrunk smoothly here: first windows that search, then one that stays on the hand that was found.
// One hand at a time, so a second person in the picture cannot take over.
//
// Places are in picture heights: x from 0 to the aspect, y from 0 to 1, not mirrored. Points come out as in model.ts.
import type {Point} from './poses';

export const WINDOW = {
  /** The canvas's side in px: a palm is then 64, and the finder's own cut (3.8 palms) about 240; it wants 224. */
  px: 512,
  searchPx: 288,
  /** The window's side in palms. The hand may move 2 palms (20 cm) either way before it has to follow. */
  palms: 8,
  smallest: 0.2,
  /** How far from the window's middle (in sides) the hand may be before the window moves, and grow or shrink. */
  stray: 0.2, scale: 1.45,
  /** Pictures without the hand before the search starts, and how much the window widens meanwhile. */
  lost: 5, widen: 1.35,
} as const;

interface Found {points: Point[]; score: number; side: 'right' | 'left'}
/** MediaPipe's HandLandmarker in VIDEO mode with numHands: 1. */
interface Finder {
  detectForVideo: (image: HTMLCanvasElement, now: number) => {
    landmarks: Point[][]; handedness: {score: number; categoryName: string}[][];
  };
}
interface Box {x: number; y: number; w: number; h: number}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const middle = (points: readonly Point[]) => {
  const at = (index: number) => points[index] ?? {x: 0, y: 0};
  const [wrist, index, long, little] = [at(0), at(5), at(9), at(17)];
  return {x: (wrist.x + index.x + long.x + little.x) / 4, y: (wrist.y + index.y + long.y + little.y) / 4,
    palm: Math.max(Math.hypot(wrist.x - long.x, wrist.y - long.y), 1.25 * Math.hypot(index.x - little.x, index.y - little.y))};
};

export class HandWindow {
  private readonly finder: Finder;
  private readonly canvases = [0, 1].map(() => document.createElement('canvas'));
  private aspect = 4 / 3;
  private box: Box | null = null;
  private hand: {x: number; y: number; palm: number; vx: number; vy: number; at: number} | null = null;
  private missed = 0;
  private turn = 0;
  private last: {x: number; y: number; palm: number} | null = null;
  private clock = 0;
  private moved = false;
  private passed: {x: number; y: number; palm: number; until: number}[] = [];

  constructor(finder: Finder) { this.finder = finder; }

  /** This hand is not the one (it never opened, it hangs down): look for another, and leave this one alone for a while. */
  pass(now: number, ms = 1500) {
    if (this.hand) this.passed.push({x: this.hand.x, y: this.hand.y, palm: this.hand.palm, until: now + ms});
    this.release();
  }

  private release() {
    this.hand = null;
    this.box = null;
    this.missed = 0;
    this.turn = 0;
  }

  /** One picture: the hand, mirrored and in picture heights (as model.ts gives it), or null. */
  look(video: HTMLVideoElement, now: number): Found | null {
    const {videoWidth: width, videoHeight: height} = video;
    if (!width || !height) return null;
    this.aspect = width / height;
    if (this.hand) this.follow(now);
    const searching = !this.hand;
    const box = this.box ?? this.place();
    const px = searching ? WINDOW.searchPx : WINDOW.px;
    this.cut(video, box, px, height);
    let found = this.ask(box, now);
    // The window has just moved: the finder looked where the hand was in the old one. Now it looks everywhere.
    if (!found && this.moved) found = this.ask(box, now);
    this.moved = false;
    this.passed = this.passed.filter(spot => spot.until > now);
    if (!found) {
      if (this.hand && ++this.missed >= WINDOW.lost) this.release();
      return null;
    }
    const place = middle(found.points);
    const near = (spot: {x: number; y: number; palm: number}) =>
      Math.hypot(spot.x - place.x, spot.y - place.y) < 1.5 * spot.palm;
    if (searching && this.passed.some(near)) return null;
    const before = this.hand;
    const seconds = before ? Math.max(0.004, (now - before.at) / 1000) : 1;
    const share = before && this.missed === 0 ? 0.5 : 0;
    this.hand = {...place, at: now,
      vx: before ? before.vx + ((place.x - before.x) / seconds - before.vx) * share : 0,
      vy: before ? before.vy + ((place.y - before.y) / seconds - before.vy) * share : 0};
    this.last = place;
    this.missed = 0;
    if (searching) this.box = box;       // it stays put for now: moving it costs a second look
    return {...found, points: found.points.map(point => ({...point, x: this.aspect - point.x}))};
  }

  private follow(now: number) {
    const {hand, box} = this;
    if (!hand || !box) return;
    const ahead = clamp((now - hand.at) / 1000, 0, 0.1);
    const x = hand.x + hand.vx * ahead;
    const y = hand.y + hand.vy * ahead;
    const want = clamp(WINDOW.palms * hand.palm * WINDOW.widen ** this.missed, WINDOW.smallest, 1);
    const side = Math.max(box.w, box.h);
    const next = this.fit(x + hand.vx * 0.06, y + hand.vy * 0.06, want);
    const off = Math.max(Math.abs(x - box.x - box.w / 2), Math.abs(y - box.y - box.h / 2)) / side;
    const wrong = want / side > WINDOW.scale || side / want > WINDOW.scale;
    // At the picture's edge the window cannot come closer: then there is nothing to gain by moving it.
    const shift = Math.hypot(next.x - box.x, next.y - box.y) / side;
    if (wrong || (off > WINDOW.stray && shift > 0.06)) {
      this.box = next;
      this.moved = true;
    }
  }

  /** Where to look for a new hand: where it was last, the whole picture, windows for a near hand, then for a far one. */
  private place(): Box {
    const {aspect, last} = this;
    const list: Box[] = [];
    if (last) list.push(this.fit(last.x, last.y, clamp(WINDOW.palms * last.palm, WINDOW.smallest, 1)));
    list.push({x: 0, y: 0, w: aspect, h: 1});
    for (const y of [0.36, 0.66]) for (const x of [0.5, 0.22, 0.78]) list.push(this.fit(x * aspect, y, 0.62));
    const round = Math.floor(this.turn / (list.length + 4));
    for (let i = 0; i < 4; i++) {
      const spot = round * 4 + i;
      list.push(this.fit((0.14 + 0.24 * (spot % 4)) * aspect, 0.25 + 0.25 * (Math.floor(spot / 4) % 3), 0.36));
    }
    const box = list[this.turn % list.length] ?? {x: 0, y: 0, w: aspect, h: 1};
    this.turn += 1;
    return box;
  }

  private fit(x: number, y: number, side: number): Box {
    const w = Math.min(side, this.aspect);
    const h = Math.min(side, 1);
    return {x: clamp(x - w / 2, 0, this.aspect - w), y: clamp(y - h / 2, 0, 1 - h), w, h};
  }

  // The window out of the picture, never halved more than once a step, so every pixel counts.
  private cut(video: HTMLVideoElement, box: Box, px: number, height: number) {
    const [target, helper] = this.canvases;
    if (!target || !helper) return;
    const ratio = px / Math.max(box.w, box.h);
    const w = Math.round(box.w * ratio);
    const h = Math.round(box.h * ratio);
    if (target.width !== w || target.height !== h) {
      target.width = w;
      target.height = h;
    }
    const pen = target.getContext('2d', {alpha: false});
    if (!pen) return;
    pen.imageSmoothingEnabled = true;
    pen.imageSmoothingQuality = 'high';
    const from = [box.x * height, box.y * height, box.w * height, box.h * height] as const;
    if (from[3] <= 2 * h) {
      pen.drawImage(video, ...from, 0, 0, w, h);
      return;
    }
    let step = {w: 2 * w, h: 2 * h};
    while (from[3] > 2 * step.h) step = {w: 2 * step.w, h: 2 * step.h};
    if (helper.width < step.w) helper.width = step.w;
    if (helper.height < step.h) helper.height = step.h;
    const aid = helper.getContext('2d', {alpha: false});
    if (!aid) return;
    aid.imageSmoothingQuality = 'high';
    aid.drawImage(video, ...from, 0, 0, step.w, step.h);
    while (step.h > 2 * h) {
      aid.drawImage(helper, 0, 0, step.w, step.h, 0, 0, step.w / 2, step.h / 2);
      step = {w: step.w / 2, h: step.h / 2};
    }
    pen.drawImage(helper, 0, 0, step.w, step.h, 0, 0, w, h);
  }

  private ask(box: Box, now: number): Found | null {
    const [target] = this.canvases;
    if (!target) return null;
    this.clock = Math.max(this.clock + 1, Math.round(now));      // the finder wants every time to be later than the last
    const got = this.finder.detectForVideo(target, this.clock);
    const points = got.landmarks[0];
    if (!points) return null;
    const side = got.handedness[0]?.[0];
    return {score: side?.score ?? 0, side: side?.categoryName === 'Right' ? 'right' : 'left',
      points: points.map(({x, y, z = 0}) => ({x: box.x + x * box.w, y: box.y + y * box.h, z: z * box.w}))};
  }
}

// How the page answers a hand: everything that leans, lifts, follows and lights up, and how the dotted hand looks.
// This is the one place to change the feel; it reads the session's `live` and `stage` and writes styles, once a frame.
//
// An element takes part by its data attributes: data-hand="<target>" (something to aim at) with a
// data-hand-body, data-hand-shadow and data-hand-light inside, data-hand-cover="<track>" (a cover in the strip),
// data-hand-volume (the rail) and data-hand-page (the opened page). A thing's --hand-dot is its dots' tone, for the
// wave when the screen wakes.
import {openPen, paintHand, paintWave} from './hand-dots';
import type {Rgb, WaveField} from './hand-dots';
import type {Point} from './poses';
import type {Session} from './session';
import {MUSIC, pushed} from './stage';
import type {Target} from './stage';

export const LOOK = {
  grid: 9,
  /** The palm as drawn, px: in practice, and the pointer's (a third) with its finer grid. */
  palm: 112, pointer: 38, pointerGrid: 4,
  seen: [104, 102, 98] as Rgb,
  awake: [23, 23, 26] as Rgb,
  grip: [255, 122, 92] as Rgb,
  caught: [47, 122, 85] as Rgb,
  under: '#F7F6F3',
  /** The aimed thing comes forward. */
  /** By this share, and never by more px than this across. */
  lift: 0.06, grow: 20, press: 0.045, lean: 7, dim: 0.22,
  /** The cover's way per palm of pull, and from one cover to the next, px. */
  pull: 210, coverStep: 290,
  /** The hand stands on what it aims at; this much of its way between two things shows. */
  stray: 0.35,
  waveMs: 620,
  /** Awake: one wave through the tiles' dots, px a second, its width and how strong. */
  wakeSpeed: 1050, wakeBand: 130, wakeAlpha: 0.5,
} as const;

const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const px = (value: number) => `${value.toFixed(2)}px`;

// Follows a value smoothly: half the way left in `half` ms, whatever the frame rate.
class Follow {
  value: number;
  private readonly half: number;
  constructor(value: number, half: number) {
    this.value = value;
    this.half = half;
  }
  to(goal: number, ms: number, still = false) {
    this.value = still ? goal : goal + (this.value - goal) * 2 ** (-ms / this.half);
    if (Math.abs(this.value - goal) < 0.0005) this.value = goal;
    return this.value;
  }
}

interface Part {
  id: string;
  body: HTMLElement | null;
  shadow: HTMLElement | null;
  light: HTMLElement | null;
  lift: Follow;
}

export class Feel {
  private at = 0;
  private parts: Part[] = [];
  private box = {w: 0, h: 0};
  private targets: Target[] = [];
  private fields: WaveField[] = [];
  private wake = {at: -Infinity, x: 0, y: 0};
  private hand = {x: new Follow(0, 55), y: new Follow(0, 55), alpha: new Follow(0, 110), awake: new Follow(0, 90),
    held: new Follow(0, 45), size: new Follow(1, 160),
    gather: new Follow(0, 60)};
  private points: Point[] = [];
  private press = new Follow(0, 45);
  private track = new Follow(0, 70);
  private rail = new Follow(0, 70);
  private volume = new Follow(30, 45);
  private page = new Follow(0, 85);
  private push = {x: new Follow(0, 45), y: new Follow(0, 45), far: new Follow(0, 60)};
  private opened: Target | null = null;
  private drew = false;
  /** The dotted hand is shown. */
  showHand = true;

  private readonly root: HTMLElement;
  private readonly session: Session;
  private readonly canvas: HTMLCanvasElement | null;
  private readonly still: boolean;
  private readonly pointer: boolean;

  /** `pointer`: the hand is small and stands by what it aims at; otherwise it is large and over it (practice). */
  constructor(root: HTMLElement, session: Session, canvas: HTMLCanvasElement | null,
    {still, pointer}: {still: boolean; pointer: boolean}) {
    this.pointer = pointer;
    this.root = root;
    this.session = session;
    this.canvas = canvas;
    this.still = still;
    this.track.value = session.stage.track;
    this.measure();
  }

  /** Reads where everything stands; again after the page's layout changed. */
  measure() {
    const {root} = this;
    const frame = root.getBoundingClientRect();
    this.box = {w: root.offsetWidth, h: root.offsetHeight};
    const scale = frame.width / (this.box.w || 1) || 1;
    const nodes = [...root.querySelectorAll<HTMLElement>('[data-hand]')];
    this.parts = nodes.map(node => ({
      id: node.dataset.hand ?? '', body: node.querySelector<HTMLElement>('[data-hand-body]'),
      shadow: node.querySelector<HTMLElement>('[data-hand-shadow]'),
      light: node.querySelector<HTMLElement>('[data-hand-light]'), lift: new Follow(0, 85),
    }));
    this.targets = nodes.map(node => {
      const box = node.getBoundingClientRect();
      return {id: node.dataset.hand ?? '', w: box.width / scale, h: box.height / scale,
        x: (box.left + box.width / 2 - frame.left) / scale, y: (box.top + box.height / 2 - frame.top) / scale};
    });
    this.fields = this.targets.map((target, index) => {
      const node = nodes[index];
      const tone = node ? getComputedStyle(node).getPropertyValue('--hand-dot').trim() : '';
      return {x: target.x - target.w / 2, y: target.y - target.h / 2, w: target.w, h: target.h,
        tone: tone || '#8C8A85'};
    });
    const step = (key: 'x' | 'y', fallback: number) => {
      const places = [...new Set(this.targets.map(target => Math.round(target[key] / 40) * 40))].sort((a, b) => a - b);
      const gaps = places.slice(1).map((place, index) => place - (places[index] ?? 0));
      return gaps.length ? Math.max(120, gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length) : fallback;
    };
    this.session.stage.place(this.targets, {x: step('x', 300), y: step('y', 300)});
  }

  tick(now: number) {
    const ms = Math.min(100, now - (this.at || now));
    this.at = now;
    const {view} = this.session.live;
    const awake = view?.phase === 'awake' || view?.phase === 'holding';
    const grip = view?.phase === 'holding' ? view.grip : null;
    const press = this.press.to(grip ? 1 : 0, ms, this.still);
    this.tiles(ms, awake, press);
    this.music(ms, grip ? {dx: grip.axis === 'x' ? grip.dx : 0, volume: grip.axis === 'y'} : null, press);
    this.opening(ms, grip ? {dx: grip.dx, dy: grip.dy, far: pushed(grip)} : null);
    this.drawn(now, ms, awake, grip);
  }

  // The aimed thing comes forward and leans towards the hand; the rest steps back a little.
  private tiles(ms: number, awake: boolean, press: number) {
    const {stage} = this.session;
    const lifts = this.parts.map(part =>
      part.lift.to(awake && !stage.open && stage.focus === part.id ? 1 : 0, ms, this.still));
    const most = Math.max(0, ...lifts);
    this.parts.forEach((part, index) => {
      const target = this.targets[index];
      const lift = lifts[index] ?? 0;
      const across = target ? clamp((stage.cursor.x - target.x) / target.w, -0.5, 0.5) * 2 : 0;
      const down = target ? clamp((stage.cursor.y - target.y) / target.h, -0.5, 0.5) * 2 : 0;
      if (part.body) {
        const lean = this.still ? 0 : LOOK.lean * lift;
        const grow = Math.min(LOOK.lift, LOOK.grow / (target?.w ?? 1));
        const scale = 1 + grow * lift - LOOK.press * press * lift;
        part.body.style.transform = lift < 0.002 ? '' : `perspective(1100px) scale(${scale.toFixed(4)}) ` +
          `rotateY(${(across * lean).toFixed(2)}deg) rotateX(${(-down * lean).toFixed(2)}deg)`;
        part.body.style.opacity = (1 - LOOK.dim * (most - lift)).toFixed(3);
      }
      if (part.shadow) part.shadow.style.opacity = (lift * (1 - 0.5 * press)).toFixed(3);
      if (part.light) {
        part.light.style.opacity = lift.toFixed(3);
        part.light.style.background = `radial-gradient(circle 240px at ${(50 + across * 40).toFixed(1)}% ` +
          `${(50 + down * 40).toFixed(1)}%, rgba(255,255,255,.22), rgba(255,255,255,0))`;
      }
    });
  }

  // The cover follows the hand; past the point it goes on to the next one, before it back again.
  private music(ms: number, grip: {dx: number; volume: boolean} | null, press: number) {
    const {stage} = this.session;
    const own = stage.focus === MUSIC && !stage.open;
    const pull = grip && own ? clamp(grip.dx * LOOK.pull / LOOK.coverStep, -0.92, 0.92) : 0;
    const at = this.track.to(stage.track - pull, ms, this.still && !grip);
    for (const cover of this.root.querySelectorAll<HTMLElement>('[data-hand-cover]')) {
      const off = Number(cover.dataset.handCover) - at;
      const near = clamp(1 - Math.abs(off));
      cover.style.transform = `translateX(${px(off * LOOK.coverStep)}) scale(${(0.86 + 0.14 * near).toFixed(4)})`;
      cover.style.opacity = clamp(1.25 - Math.abs(off)).toFixed(3);
    }
    const rail = this.rail.to(grip?.volume && own ? 1 : 0, ms, this.still);
    const volume = this.volume.to(stage.volume, ms, this.still);
    const bar = this.root.querySelector<HTMLElement>('[data-hand-volume]');
    if (bar) {
      bar.style.height = px(6 + 34 * rail);
      bar.style.borderRadius = px(3 + 9 * rail);
      const fill = bar.firstElementChild;
      if (fill instanceof HTMLElement) fill.style.width = `${volume.toFixed(2)}%`;
    }
    const strip = this.root.querySelector<HTMLElement>('[data-hand-strip]');
    if (strip) strip.style.scale = (1 - 0.02 * press * (own ? 1 : 0)).toFixed(4);
  }

  // A tile opens from where it stands. While it is held it shrinks and follows the hand away.
  private opening(ms: number, grip: {dx: number; dy: number; far: number} | null) {
    const {stage} = this.session;
    const page = this.root.querySelector<HTMLElement>('[data-hand-page]');
    if (stage.open) this.opened = stage.target(stage.open);
    const open = this.page.to(stage.open ? 1 : 0, ms, this.still);
    const held = stage.open && grip ? grip : {dx: 0, dy: 0, far: 0};
    const x = this.push.x.to(clamp(held.dx, -1.4, 1.4) * 150, ms);
    const y = this.push.y.to(clamp(-held.dy, -1.4, 1.4) * 150, ms);
    const far = this.push.far.to(clamp(held.far, 0, 1.5), ms);
    if (!page) return;
    const from = this.opened;
    page.style.visibility = open < 0.004 ? 'hidden' : 'visible';
    if (!from || open < 0.004) return;
    const [w, h] = [page.offsetWidth, page.offsetHeight];
    const [left, top] = [page.offsetLeft + w / 2, page.offsetTop + h / 2];
    const scale = Math.min(from.w / w, from.h / h) * (1 - open) + open - 0.2 * far * open;
    page.style.transform = `translate(${px((from.x - left) * (1 - open) + x)}, ` +
      `${px((from.y - top) * (1 - open) + y)}) scale(${scale.toFixed(4)})`;
    page.style.opacity = clamp(open * 2.4 - 0.35 * far).toFixed(3);
  }

  // The hand in dots. Before it is awake its dots lie loose and gather as it is held still; awake it is whole and ink;
  // asleep or gone it comes apart again. In practice it is large, where the camera sees it, and awake it stands on what
  // it aims at. As the pointer it is small and stands by the corner of the thing it aims at.
  private drawn(now: number, ms: number, awake: boolean, grip: {dx: number; dy: number} | null) {
    const {canvas, hand, box, pointer} = this;
    if (!canvas) return;
    const {stage, live} = this.session;
    const {view} = live;
    const seen = !!view?.points && !!view.center;
    const gather = this.still ? 1 : hand.gather.to(awake ? 1 : seen ? view.waking : 0, ms);
    const alpha = hand.alpha.to(seen && this.showHand ? 1 : 0, ms);
    const waking = now - live.wokeAt;
    const waved = !this.still && waking >= 0 && waking * LOOK.wakeSpeed / 1000 < Math.hypot(box.w, box.h) + 200;
    if (alpha < 0.01 && !waved && !this.drew) return;
    const pen = openPen(canvas, box.w, box.h);
    if (!pen) return;
    this.drew = alpha >= 0.01 || waved;
    const palm = pointer ? LOOK.pointer : LOOK.palm;
    if (seen && view.center && view.points) {
      const first = this.points.length === 0 || alpha < 0.05;
      const {center, size} = view;
      const goal = this.stand(awake, center, grip, palm);
      hand.x.to(clamp(goal.x, palm * 1.25, box.w - palm), ms, first);
      hand.y.to(clamp(goal.y, palm, box.h - palm * 0.55), ms, first);
      const wanted = view.points.map(point => ({x: (point.x - center.x) / size, y: (point.y - center.y) / size}));
      const share = first ? 1 : 1 - 2 ** (-ms / 32);
      this.points = wanted.map((point, index) => {
        const last = this.points[index] ?? point;
        return {x: last.x + (point.x - last.x) * share, y: last.y + (point.y - last.y) * share};
      });
    }
    if (live.wokeAt !== this.wake.at) {
      const target = stage.target();
      this.wake = {at: live.wokeAt, x: this.showHand || !target ? hand.x.value : target.x,
        y: this.showHand || !target ? hand.y.value - palm * 0.6 : target.y};
    }
    if (waved) {
      const at = waking * LOOK.wakeSpeed / 1000;
      const fade = 1 - at / (Math.hypot(box.w, box.h) + 200);
      paintWave(pen, this.wake, at, LOOK.wakeBand, LOOK.wakeAlpha * Math.sqrt(fade), LOOK.grid, this.fields);
    }
    if (alpha < 0.01) return;
    const wide = hand.awake.to(awake ? 1 : 0, ms);
    const held = hand.held.to(grip ? 1 : 0, ms);
    const size = palm * hand.size.to(awake || pointer ? 1 : 0.9, ms);
    const tone = LOOK.seen.map((part, i) => part + ((LOOK.awake[i] ?? 0) - part) * wide) as unknown as Rgb;
    const wave = this.still ? 0 : (now - live.didAt) / LOOK.waveMs;
    paintHand(pen, this.points.map(point => ({x: hand.x.value + point.x * size, y: hand.y.value + point.y * size})), {
      grid: pointer ? LOOK.pointerGrid : LOOK.grid, tone, grip: LOOK.grip, held, gather,
      alpha: alpha * (0.6 + 0.4 * wide), air: 0.55, under: LOOK.under,
      wave: wave > 0 && wave < 1 ? wave : 0, waveTone: LOOK.caught,
    });
  }

  private stand(awake: boolean, center: Point, grip: {dx: number; dy: number} | null, palm: number): Point {
    const {stage, live} = this.session;
    const {box} = this;
    const aimed = stage.target() ?? {...stage.cursor, w: 0, h: 0};
    const stray = {x: (stage.cursor.x - aimed.x) * LOOK.stray, y: (stage.cursor.y - aimed.y) * LOOK.stray};
    if (this.pointer) {
      const held = {x: grip ? clamp(grip.dx, -1.4, 1.4) * 80 : 0, y: grip ? clamp(-grip.dy, -1.2, 1.2) * 60 : 0};
      const corner = stage.open ? {x: box.w * 0.88, y: box.h * 0.82}
        : {x: aimed.x + aimed.w / 2 - palm * 0.35, y: aimed.y + aimed.h / 2 - palm * 0.1};
      return {x: corner.x + stray.x * 0.5 + held.x, y: corner.y + stray.y * 0.5 + held.y};
    }
    if (!awake) return {x: (0.14 + 0.72 * center.x / live.aspect) * box.w, y: (0.2 + 0.7 * center.y) * box.h};
    return {x: aimed.x + stray.x + (grip ? clamp(grip.dx, -1.4, 1.4) * LOOK.pull : 0),
      y: aimed.y + stray.y + palm * 1.35 - (grip ? clamp(grip.dy, -1.2, 1.2) * 130 : 0)};
  }
}

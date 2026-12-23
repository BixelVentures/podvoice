// A hand in PodView's own dots, as the weather's cloud and the robot's arcs (ui/DotMaterial.tsx): squares on a grid,
// full inside the hand and shrinking out into the air around it. Drawn from the 21 points the finder gives; the
// camera's picture is never shown.
import type {Point} from './poses';

export type Rgb = readonly [number, number, number];

const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [7, 8], [9, 10], [10, 11], [11, 12], [13, 14], [14, 15],
  [15, 16], [17, 18], [18, 19], [19, 20]] as const;
// 21 and 22 are the wrist's two sides (the finder knows only its middle).
const PALM = [21, 1, 5, 9, 13, 17, 22] as const;
const NONE: Point = {x: 0, y: 0};

export interface HandLook {
  grid: number;
  tone: Rgb;
  /** The tone of the finger tips that hold on, and how much they do (0–1). */
  grip: Rgb;
  held: number;
  /** 0–1 */
  alpha: number;
  /** How far the air around the hand is dotted, in palms. */
  air: number;
  /** What lies under each dot, so the hand reads on a dark cover too (none: nothing). */
  under?: string;
  /** 1: the hand is whole. Below, its dots lie loose around it, small, on their way in (0: all the way out). */
  gather?: number;
  /** A caught gesture: a ring of `waveTone` running out from the finger tips (0–1; none: 0). */
  wave?: number;
  waveTone?: Rgb;
}

function toSegment(x: number, y: number, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const k = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - a.x - k * dx, y - a.y - k * dy);
}

function toPalm(x: number, y: number, edge: readonly Point[]) {
  let inside = false;
  let near = Infinity;
  let b = edge.at(-1) ?? NONE;
  for (const a of edge) {
    if (a.y > y !== b.y > y && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    near = Math.min(near, toSegment(x, y, a, b));
    b = a;
  }
  return inside ? -near : near;
}

const mixed = (a: Rgb, b: Rgb, k: number) =>
  `rgb(${[0, 1, 2].map(i => String(Math.round((a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * k))).join(',')})`;

// The same number (0–1) for the same place, scattered.
function chance(x: number, y: number) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

/** One place the wave runs through, in its own tone. */
export interface WaveField {x: number; y: number; w: number; h: number; tone: string}

/** The wave when the screen wakes: a band of dots `at` px out from `from`, on the same grid, through each field. */
export function paintWave(pen: CanvasRenderingContext2D, from: Point, at: number, band: number, alpha: number,
  grid: number, fields: readonly WaveField[]) {
  for (const {x: left, y: top, w, h, tone} of fields) {
    pen.fillStyle = tone;
    for (let y = Math.ceil((top + 8) / grid) * grid + grid / 2; y < top + h - 8; y += grid) {
      for (let x = Math.ceil((left + 8) / grid) * grid + grid / 2; x < left + w - 8; x += grid) {
        const off = (Math.hypot(x - from.x, y - from.y) - at) / band;
        // Steep in front, long behind.
        const crest = off > 0 ? Math.exp(-9 * off * off) : Math.exp(-1.6 * off * off);
        const size = grid * 0.8 * crest;
        if (size < 1) continue;
        pen.globalAlpha = alpha * crest;
        pen.beginPath();
        pen.roundRect(x - size / 2, y - size / 2, size, size, size * 0.22);
        pen.fill();
      }
    }
  }
  pen.globalAlpha = 1;
}

/** Paints the hand at `points` (px). The caller clears. */
export function paintHand(pen: CanvasRenderingContext2D, points: readonly Point[], look: HandLook) {
  const {grid, tone, grip, held, alpha, air, under, wave = 0, waveTone = tone, gather = 1} = look;
  const p = (index: number) => points[index] ?? NONE;
  const palm = Math.hypot(p(0).x - p(9).x, p(0).y - p(9).y) || 1;
  const along = {x: (p(0).x - p(9).x) / palm, y: (p(0).y - p(9).y) / palm};
  const wrist = [1, -1].map(side => {
    const across = (p(5).x < p(17).x ? -1 : 1) * side;
    return {x: p(0).x + along.y * across * palm * 0.29 + along.x * palm * 0.16,
      y: p(0).y - along.x * across * palm * 0.29 + along.y * palm * 0.16};
  });
  const all = [...points, ...wrist];
  const edge = PALM.map(index => all[index] ?? NONE);
  const bones = BONES.map(([a, b]) => [p(a), p(b)] as const);
  const thick = Math.max(grid * 0.42, palm * 0.125);
  const reach = palm * air * gather;
  const tips = {x: (p(4).x + p(8).x) / 2, y: (p(4).y + p(8).y) / 2};
  const xs = all.map(point => point.x);
  const ys = all.map(point => point.y);
  const margin = reach + thick;
  const first = (low: number) => Math.floor((low - margin) / grid) * grid + grid / 2;
  const [x0, y0, x1, y1] = [first(Math.min(...xs)), first(Math.min(...ys)), Math.max(...xs) + margin,
    Math.max(...ys) + margin];
  const ring = wave * palm * 3.4;
  // A dot's own way out is told by its place in the hand, not on the screen, so it stays itself as the hand moves.
  const home = {x: Math.round(p(9).x / grid), y: Math.round(p(9).y / grid)};
  const loose = (1 - gather) ** 1.5;
  const dots: {x: number; y: number; size: number; color: string; faint: boolean}[] = [];
  for (let y = y0; y < y1; y += grid) {
    for (let x = x0; x < x1; x += grid) {
      let away = toPalm(x, y, edge) - thick * 0.55;
      for (const [a, b] of bones) away = Math.min(away, toSegment(x, y, a, b) - thick);
      if (away > reach) continue;
      const inside = away <= 0;
      const fromTips = Math.hypot(x - tips.x, y - tips.y) / palm;
      const lit = held * Math.max(0, 1 - fromTips / 0.75);
      const near = wave > 0 && wave < 1 ? Math.exp(-(((fromTips * palm - ring) / (palm * 0.45)) ** 2)) * (1 - wave) : 0;
      let size = inside ? grid * (0.62 + 0.2 * Math.min(1, -away / thick)) : grid * 0.44 * (1 - away / reach) ** 1.7;
      size *= 1 + (inside ? 0.14 : 0.9) * Math.max(near, lit * (inside ? 1 : 0.35));
      size = Math.min(size, grid * 0.94);
      if (size < 0.8) continue;
      if (loose > 0.002) {
        const own = chance(Math.floor(x / grid) - home.x, Math.floor(y / grid) - home.y);
        const angle = own * 40;
        const out = loose * palm * (0.18 + 0.85 * ((own * 7.3) % 1));
        // They fall a little as they come apart.
        dots.push({x: x + Math.cos(angle) * out, y: y + Math.sin(angle) * out * 0.8 + loose * palm * 0.22,
          size: size * (1 - 0.5 * loose), color: mixed(tone, grip, lit), faint: !inside || own < loose * 0.45});
        continue;
      }
      const color = near > 0.12 ? mixed(tone, waveTone, Math.min(1, near * 1.8)) : mixed(tone, grip, lit);
      dots.push({x, y, size, color, faint: !inside});
    }
  }
  if (under && gather > 0.9) {
    pen.fillStyle = under;
    pen.globalAlpha = alpha * 0.9 * (gather - 0.9) * 10;
    pen.beginPath();
    for (const dot of dots) {
      if (!dot.faint) pen.rect(dot.x - grid / 2, dot.y - grid / 2, grid, grid);
    }
    pen.fill();
  }
  for (const dot of dots) {
    pen.fillStyle = dot.color;
    pen.globalAlpha = alpha * (dot.faint ? 0.5 : 1);
    pen.beginPath();
    pen.roundRect(dot.x - dot.size / 2, dot.y - dot.size / 2, dot.size, dot.size, dot.size * 0.22);
    pen.fill();
  }
  pen.globalAlpha = 1;
}

/** The canvas at the screen's own sharpness, cleared and scaled to px; null where there is no canvas (tests). */
export function openPen(canvas: HTMLCanvasElement, width: number, height: number) {
  const pen = canvas.getContext('2d');
  if (!pen) return null;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  pen.clearRect(0, 0, width, height);
  return pen;
}

// The wall's own squares, as the held thing uses them: its shadow, the gap towards the next thing filling up, the
// edge of a page on its way home, and an amount standing up inside the thing. All on one fixed grid.
import type {Way} from './wall';

export const GRID = 9;

export interface Box {x: number; y: number; w: number; h: number}
export interface Edges {left: number; top: number; right: number; bottom: number}

const HALF = GRID / 2;
/** How far a place is from a rounded box: below 0 inside it. */
function outside(x: number, y: number, {left, top, right, bottom}: Edges, round: number) {
  const across = Math.abs(x - (left + right) / 2) - (right - left) / 2 + round;
  const down = Math.abs(y - (top + bottom) / 2) - (bottom - top) / 2 + round;
  return Math.hypot(Math.max(across, 0), Math.max(down, 0)) + Math.min(Math.max(across, down), 0) - round;
}
export const edgesOf = ({x, y, w, h}: Box): Edges => ({left: x, top: y, right: x + w, bottom: y + h});

function square(pen: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const side = Math.round(size * 2) / 2;
  if (side < 1) return;
  pen.beginPath();
  pen.roundRect(x - side / 2, y - side / 2, side, side, Math.min(1.4, side / 4));
  pen.fill();
}

export interface Shadow {
  /** The held thing as its shadow follows it. */
  edges: Edges;
  round: number;
  tone: string;
  /** 0–1 */
  height: number;
  /** How far it falls, px. */
  reach: number;
  /** px to the side, away from the lean. */
  side: number;
  /** 0–1: smaller squares while it hurries. */
  hurry: number;
  /** The thing one leans towards, and how much. */
  towards: {box: Box; share: number} | null;
}

/** The light comes from above: the shadow lies under the lower edge only, narrower than the thing. */
export function paintShadow(pen: CanvasRenderingContext2D, wall: {w: number; h: number}, shadow: Shadow) {
  const {edges, height, side, towards} = shadow;
  const round = Math.min(shadow.round, 26);
  const reach = shadow.reach * height;
  const most = 6.6 * height * (1 - 0.55 * shadow.hurry);
  const foot = {left: edges.left + 16 - side, right: edges.right - 16 - side, top: edges.bottom - 52,
    bottom: edges.bottom + (shadow.reach < 20 ? 0 : 3 * height)};
  const next = towards ? edgesOf(towards.box) : null;
  const first = (value: number) => Math.floor((value - 60) / GRID) * GRID + HALF;
  pen.fillStyle = shadow.tone;
  for (let y = first(next ? edges.top : edges.bottom); y < edges.bottom + 60; y += GRID) {
    for (let x = first(edges.left); x < edges.right + 60; x += GRID) {
      if (x < 2 || x > wall.w - 2 || y < 2 || y > wall.h - 2) continue;
      const off = outside(x, y, foot, round);
      let size = off < 0 ? most : off < reach ? most * (1 - off / reach) ** 1.25 : 0;
      if (next && towards) {
        const own = outside(x, y, edges, 20);
        const other = outside(x, y, next, 20);
        if (own > -2 && own < 26 && other > -14 && other < 18) {
          size = Math.max(size, 6.4 * towards.share * (1 - Math.max(0, other) / 26) * (other < 0 ? 1 + other / 14 : 1));
        }
      }
      if (size > 0.8) square(pen, x, y, size);
    }
  }
}

/** The near edge of a page that is pulled away, on what lies under it. */
export function paintEdge(pen: CanvasRenderingContext2D, x: number, height: number, tone: string) {
  const reach = Math.min(40, x);
  pen.fillStyle = tone;
  pen.globalAlpha = 0.45;
  for (let at = Math.floor((x - reach) / GRID) * GRID + HALF; at < x - 1; at += GRID) {
    const size = 4.4 * Math.max(0, 1 - (x - at) / reach) ** 1.1;
    for (let y = HALF; y < height; y += GRID) square(pen, at, y, size);
  }
  pen.globalAlpha = 1;
}

/** An amount (0–1) as squares standing up in a box; `words` are left clear. */
export function paintLevel(pen: CanvasRenderingContext2D, box: Box & {round: number}, amount: number, alpha: number,
  tone: string, words: readonly Box[]) {
  const top = box.y + box.h * (1 - amount);
  const inner = {left: box.x + 5, top: box.y + 5, right: box.x + box.w - 5, bottom: box.y + box.h - 5};
  pen.fillStyle = tone;
  pen.globalAlpha = 0.76 * alpha;
  for (let y = Math.ceil(Math.max(box.y, top - GRID) / GRID) * GRID + HALF; y < box.y + box.h; y += GRID) {
    for (let x = Math.ceil(box.x / GRID) * GRID + HALF; x < box.x + box.w; x += GRID) {
      if (outside(x, y, inner, box.round) > -2) continue;
      if (words.some(word => x > word.x - 7 && x < word.x + word.w + 7 && y > word.y - 5 && y < word.y + word.h + 5)) {
        continue;
      }
      const under = y - top;
      // Full at the surface, lighter below it.
      square(pen, x, y, (under < 0 ? 6.6 * (1 + under / GRID) : 3.1 + 3.7 * Math.exp(-under / 26)) * alpha);
    }
  }
  pen.globalAlpha = 1;
}

export const DIRECTION: Record<Way, {x: number; y: number}> =
  {left: {x: -1, y: 0}, right: {x: 1, y: 0}, up: {x: 0, y: -1}, down: {x: 0, y: 1}};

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

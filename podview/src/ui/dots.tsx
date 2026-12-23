// A picture made of dots: it is painted small, one pixel per dot, and every pixel is drawn as a soft square whose size
// follows how solid it is. That is the same grain Chad is made of, so he can sit in the picture. A picture is drawn
// once and then stands still; only a changed value (the pot's level, a filled share) moves it, on the smooth spring.
// In the evening look the whites step back and what is nearly black is lifted off the dark table; a picture with its
// own night (data-daylight) is the same all day.
import {animate, useMotionValue, useReducedMotion} from 'motion/react';
import {useEffect, useLayoutEffect, useRef} from 'react';
import {useEveningLook} from '../lib/hooks/evening';
import {TRANSITION} from '../lib/motion/tokens';
import {cx} from './tv';

export type Pen = CanvasRenderingContext2D;
/** Paints the picture in dots: `w` × `h` pixels are the dots, `value` is what the picture shows (0–1). */
export type Paint = (pen: Pen, w: number, h: number, value: number) => void;

const DOT = 8;
/** How much of its place a dot fills when it is this solid (0-1): the grain every picture of dots shares. */
export const grain = (solid: number) => .2 + .68 * solid;
const FAINT = 14;
// The evening: how much light is left in a dot, and what the darkest ones move towards.
const DUSK = .86;
const DARK = 96;
const LIFTED = [164, 148, 128] as const;

function eveningOf(rgb: readonly [number, number, number]) {
  const lift = .8 * Math.max(0, 1 - Math.max(...rgb) / DARK);
  return rgb.map((part, index) => Math.round(part * DUSK * (1 - lift) + (LIFTED[index] ?? 0) * lift)) as
    [number, number, number];
}

function draw(canvas: HTMLCanvasElement, small: HTMLCanvasElement, paint: Paint, value: number, dot: number,
  evening: boolean) {
  const pen = small.getContext('2d', {willReadFrequently: true});
  const out = canvas.getContext('2d');
  if (!pen || !out) return;
  const {width: w, height: h} = small;
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.clearRect(0, 0, w, h);
  pen.save();
  paint(pen, w, h, value);
  pen.restore();
  const {data} = pen.getImageData(0, 0, w, h);
  const scale = canvas.width / (w * dot);
  out.setTransform(scale, 0, 0, scale, 0, 0);
  out.clearRect(0, 0, w * dot, h * dot);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const at = (y * w + x) * 4;
      const alpha = data[at + 3] ?? 0;
      if (alpha < FAINT) continue;
      const size = dot * grain(alpha / 255);
      const inset = (dot - size) / 2;
      const rgb = [data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0] as [number, number, number];
      out.fillStyle = `rgb(${(evening ? eveningOf(rgb) : rgb).join()})`;
      out.beginPath();
      out.roundRect(x * dot + inset, y * dot + inset, size, size, size * .3);
      out.fill();
    }
  }
}

export function Dots({width, height, paint, value = 1, dot = DOT, className}: {
  width: number; height: number; paint: Paint; value?: number; dot?: number; className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const small = useRef<HTMLCanvasElement | null>(null);
  const reduced = useReducedMotion() ?? false;
  const evening = useEveningLook();
  const shown = useMotionValue(value);
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node) return;
    small.current ??= document.createElement('canvas');
    small.current.width = Math.round(width / dot);
    small.current.height = Math.round(height / dot);
    const dusk = evening && !node.closest('[data-daylight]');
    const render = (at: number) => {
      if (small.current) draw(node, small.current, paint, at, dot, dusk);
    };
    render(shown.get());
    return shown.on('change', render);
  }, [dot, evening, height, paint, shown, width]);
  useEffect(() => {
    if (reduced) {
      shown.set(value);
      return;
    }
    const move = animate(shown, value, TRANSITION.smooth);
    return () => { move.stop(); };
  }, [reduced, shown, value]);
  return <canvas ref={canvas} aria-hidden="true" width={width * 2} height={height * 2}
    className={cx('pointer-events-none block', className)} style={{width, height}} />;
}

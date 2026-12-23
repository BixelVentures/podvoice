// The small drawing beside a gesture: a dotted hand making it, in a loop while it is the one to practise.
import {useReducedMotion} from 'motion/react';
import {useEffect, useRef} from 'react';
import {openPen, paintHand} from './hand-dots';
import type {HandLook, Rgb} from './hand-dots';
import {drawnHand, movement} from './poses';
import type {Key} from './poses';
import type {GestureId} from './words';

const [W, H] = [104, 88];
const SIZE = 31;
// The middle of the palm, in palm lengths from the drawing's middle.
const key = (t: number, x: number, y: number, pose: Key['pose'], size = 1): Key =>
  ({t, x, y, size, pose: pose ?? 'open'});

/** Each movement, the moment its still picture shows, and the way the arrow of dots points. */
const MOVES: Record<GestureId, {keys: readonly Key[]; still: number; way: readonly [number, number] | null}> = {
  wake: {way: null, still: 720, keys: [key(0, 0, 0.6, 'open'), key(3000, 0, 0.6, 'open')]},
  next: {way: [-1, 0], still: 700, keys: [key(0, 0.75, 0.55, 'open'), key(350, 0.75, 0.55, 'open'),
    key(650, 0.75, 0.55, 'pinch'), key(1450, -0.65, 0.55, 'pinch'), key(1700, -0.65, 0.55, 'open'),
    key(2400, -0.65, 0.55, 'open')]},
  previous: {way: [1, 0], still: 700, keys: [key(0, -0.65, 0.55, 'open'), key(350, -0.65, 0.55, 'open'),
    key(650, -0.65, 0.55, 'pinch'), key(1450, 0.75, 0.55, 'pinch'), key(1700, 0.75, 0.55, 'open'),
    key(2400, 0.75, 0.55, 'open')]},
  pause: {way: null, still: 620, keys: [key(0, 0, 0.55, 'open'), key(450, 0, 0.55, 'open'), key(620, 0, 0.55, 'pinch'),
    key(760, 0, 0.55, 'pinch'), key(960, 0, 0.55, 'open'), key(2000, 0, 0.55, 'open')]},
  volume: {way: [0, -1], still: 700, keys: [key(0, 0, 0.95, 'open'), key(350, 0, 0.95, 'open'),
    key(650, 0, 0.95, 'pinch'), key(1450, 0, 0.15, 'pinch'), key(2000, 0, 0.95, 'pinch'), key(2250, 0, 0.95, 'open'),
    key(2700, 0, 0.95, 'open')]},
  open: {way: null, still: 700, keys: [key(0, -0.9, 0.7, 'open'), key(700, 0.05, 0.6, 'open'),
    key(1000, 0.05, 0.6, 'open'), key(1170, 0.05, 0.6, 'pinch'), key(1320, 0.05, 0.6, 'pinch'),
    key(1520, 0.05, 0.6, 'open'), key(2300, 0.05, 0.6, 'open')]},
  back: {way: [1, -1], still: 700, keys: [key(0, -0.35, 0.8, 'open'), key(350, -0.35, 0.8, 'open'),
    key(650, -0.35, 0.8, 'pinch'), key(1350, 0.6, 0.35, 'pinch', 1.1), key(1600, 0.6, 0.35, 'open', 1.1),
    key(2300, 0.6, 0.35, 'open', 1.1)]},
};

/** The first gesture is no movement: the dots gather, the hand stands, and it comes apart again. */
const gathered = (t: number) =>
  t < 250 ? 0 : t < 1050 ? (t - 250) / 800 : t < 2300 ? 1 : Math.max(0, 1 - (t - 2300) / 500);

const LOOK = {grid: 4, grip: [255, 122, 92], alpha: 1, air: 0.4} as const satisfies Partial<HandLook>;

export function GestureDrawing({gesture, playing, tone, scale = 1}: {gesture: GestureId; playing: boolean;
  tone: Rgb; scale?: number}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion() ?? false;
  const moves = playing && !reduced;
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const {keys, still, way} = MOVES[gesture];
    const {at, end} = movement(keys);
    const draw = (t: number) => {
      const pen = openPen(node, W * scale, H * scale);
      const hand = at(t);
      if (!pen || !hand) return;
      pen.scale(scale, scale);
      const place = {...hand, x: W / 2 + hand.x * SIZE * 0.62, y: H / 2 + hand.y * SIZE * 0.72, size: SIZE * hand.size};
      if (gesture === 'open') {
        pen.fillStyle = '#F2C14E';
        pen.beginPath();
        pen.roundRect(W - 34, 8, 28, 34, 6);
        pen.fill();
      }
      paintHand(pen, drawnHand(place), {...LOOK, grid: scale > 1 ? 3 : LOOK.grid, tone, held: hand.pose?.pinch ?? 0,
        gather: gesture === 'wake' ? gathered(t) : 1});
      if (!way || moves) return;
      const up = way[0] === 0;
      // Still: five dots say which way it goes.
      pen.fillStyle = `rgb(${LOOK.grip.join(',')})`;
      for (let dot = 0; dot < 4; dot++) {
        const [x, y] = up ? [W - 14, H / 2 - 4 - dot * 8]
          : [place.x + way[0] * (30 + dot * 8), place.y - SIZE * 0.9 + way[1] * (6 + dot * 7)];
        const size = 5.4 - dot;
        pen.fillRect(x - size / 2, y - size / 2, size, size);
      }
    };
    if (!moves) {
      draw(still);
      return;
    }
    const from = performance.now();
    let frame = 0;
    const next = (now: number) => {
      draw(Math.max(0, now - from) % end);
      frame = requestAnimationFrame(next);
    };
    frame = requestAnimationFrame(next);
    return () => { cancelAnimationFrame(frame); };
  }, [gesture, moves, tone, scale]);
  return <canvas ref={canvas} aria-hidden="true" className="block shrink-0"
    style={{width: W * scale, height: H * scale}} />;
}

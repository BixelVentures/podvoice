import {expect, it} from 'vitest';
import {covers, tremble} from './camera-measure';
import {FINDER_WIDE, shrunk} from './model';

/** A room with something everywhere, seen through a part of the lens (1: all of it). */
const room = (part: number) => {
  const [w, h] = [96, 72];
  const grey = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = 0.5 + ((i + 0.5) / w - 0.5) * part;
    const y = 0.5 + ((j + 0.5) / h - 0.5) * part;
    grey[j * w + i] = 120 + 50 * Math.sin(17 * x + 5 * y) + 40 * Math.cos(11 * y - 3 * x) + 30 * Math.sin(29 * x * y);
  }
  return {grey, w, h, aspect: 4 / 3, light: 120};
};

it('tells a cropped picture from the whole lens', () => {
  const crop = covers(room(1), room(0.55));
  expect(crop.width).toBeCloseTo(0.55, 1);
  expect(crop.match).toBeGreaterThan(0.9);
  expect(covers(room(1), room(1)).width).toBeCloseTo(1, 1);
});

it('counts the tremble of a hand, not a slow drift', () => {
  const at = (index: number) => index * 33;
  const drift = Array.from({length: 90}, (_, i) => ({at: at(i), x: i * 0.002, y: 0.5}));
  expect(tremble(drift)).toBeLessThan(1e-6);
  const shaking = drift.map((spot, i) => ({...spot, x: spot.x + (i % 2 ? 0.01 : -0.01)}));
  expect(tremble(shaking)).toBeGreaterThan(0.005);
});

it('gives the finder a smoothly shrunk picture, and a small one as it is', () => {
  const onto = document.createElement('canvas');
  const drawn: unknown[][] = [];
  const pen = {imageSmoothingQuality: 'low', drawImage: (...all: unknown[]) => { drawn.push(all); }};
  Object.assign(onto, {getContext: () => pen});
  const picture = (videoWidth: number, videoHeight: number) => ({videoWidth, videoHeight}) as HTMLVideoElement;
  const large = picture(1280, 960);
  expect(shrunk(large, onto)).toBe(onto);
  expect([onto.width, onto.height, pen.imageSmoothingQuality]).toEqual([FINDER_WIDE, 480, 'high']);
  expect(drawn).toEqual([[large, 0, 0, FINDER_WIDE, 480]]);
  const small = picture(640, 480);
  expect(shrunk(small, onto)).toBe(small);
});

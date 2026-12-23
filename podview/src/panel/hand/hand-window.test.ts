// The finder here is as blind as the real one: it sees a palm only when that fills enough of what it is given.
import {beforeEach, expect, it, vi} from 'vitest';
import {HandWindow} from './hand-window';
import {drawnHand, POSES} from './poses';

interface Spot {x: number; y: number; size: number}
const video = {videoWidth: 1920, videoHeight: 1440} as HTMLVideoElement;
let there: Spot[];
let given: {x: number; y: number; w: number; h: number};
let looks: number;
let eye: HandWindow;

const finder = {
  detectForVideo: () => {
    looks += 1;
    const spot = there.find(one => one.size / Math.max(given.w, given.h) > 0.09
      && one.x > given.x + one.size && one.x < given.x + given.w - one.size
      && one.y > given.y + one.size && one.y < given.y + given.h - one.size);
    if (!spot) return {landmarks: [], handedness: []};
    const points = drawnHand({...spot, pose: POSES.open})
      .map(point => ({x: (point.x - given.x) / given.w, y: (point.y - given.y) / given.h}));
    return {landmarks: [points], handedness: [[{score: 0.9, categoryName: 'Right'}]]};
  },
};

beforeEach(() => {
  there = [];
  looks = 0;
  // The first drawing out of the picture says which part the finder is given.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    drawImage: (from: unknown, x: number, y: number, w: number, h: number) => {
      if (from === video) given = {x: x / 1440, y: y / 1440, w: w / 1440, h: h / 1440};
    },
  }) as unknown as RenderingContext);
  eye = new HandWindow(finder);
});

const until = (from: number, pictures = 25) => {
  for (let i = 0; i < pictures; i++) if (eye.look(video, from + i * 33)) return i + 1;
  return null;
};

it('finds a hand a metre away, which is far too small in the whole picture', () => {
  there = [{x: 0.7, y: 0.4, size: 0.046}];
  expect(until(0)).toBeLessThanOrEqual(24);      // under a second
  expect(given.w).toBeLessThan(0.7);
});

it('stays with the hand while it moves, and gives its place in the mirror', () => {
  there = [{x: 0.5, y: 0.5, size: 0.08}];
  expect(until(0)).not.toBeNull();
  for (let i = 0; i < 30; i++) {
    there = [{x: 0.5 + i * 0.01, y: 0.5, size: 0.08}];
    expect(eye.look(video, 1000 + i * 33)).not.toBeNull();
  }
  const last = eye.look(video, 2000)?.points ?? [];
  const middle = last.reduce((sum, point) => sum + point.x, 0) / last.length;
  expect(middle).toBeGreaterThan(0.4);
  expect(middle).toBeLessThan(0.7);      // 0.79 from the left is 0.54 from the right
});

it('a larger hand beside it does not take over', () => {
  there = [{x: 0.4, y: 0.4, size: 0.06}];
  expect(until(0)).not.toBeNull();
  there = [{x: 1.05, y: 0.6, size: 0.12}, ...there];
  for (let i = 0; i < 20; i++) {
    const points = eye.look(video, 1000 + i * 33)?.points ?? [];
    expect(points[0]?.x ?? 0).toBeGreaterThan(0.8);
  }
});

it('leaves a hand that only hangs there, and finds the one that was raised', () => {
  there = [{x: 0.4, y: 0.7, size: 0.12}];
  expect(until(0)).not.toBeNull();
  there = [...there, {x: 0.95, y: 0.35, size: 0.1}];
  eye.pass(1000);
  let found: number | null = null;
  for (let i = 0; i < 30 && found === null; i++) found = eye.look(video, 1033 + i * 33)?.points[0]?.x ?? null;
  expect(found).toBeLessThan(0.6);
});

it('asks the finder once a picture while the hand stays inside the window', () => {
  there = [{x: 0.6, y: 0.5, size: 0.08}];
  until(0);
  for (let i = 0; i < 3; i++) eye.look(video, 900 + i * 33);
  looks = 0;
  for (let i = 0; i < 20; i++) eye.look(video, 1000 + i * 33);
  expect(looks).toBe(20);
});

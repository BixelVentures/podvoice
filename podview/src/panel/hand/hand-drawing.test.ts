import {describe, expect, it} from 'vitest';
import {Field, Rig, Sheet} from './hand-drawing';
import type {HandLook, Point, Side} from './hand-drawing';
import {Hands} from './hand-live';
import {POSES, drawnHand, mixPose} from './poses';

const LOOK: HandLook = {grid: 9, awake: 1, shut: 0, tone: [240, 150, 96], t: 0};
let seed = 1;
const chance = () => (seed = seed * 48271 % 2147483647) / 2147483647;
const noise = (points: readonly Point[], much: number) => points.map(point =>
  ({x: point.x + (chance() - 0.5) * much, y: point.y + (chance() - 0.5) * much}));

function drawn(points: readonly Point[], look: Partial<HandLook> = {}, rig = new Rig(), side: Side = 'right') {
  const field = new Field();
  const sheet = new Sheet();
  const whole = {...LOOK, ...look};
  rig.take(points, whole.t, side);
  field.build(rig, 4.5, 0, 0, 18);
  sheet.fill(field, rig, whole);
  return {rig, field, sheet};
}
/** The hand's area in px², as its squares cover the wall. */
function area({fine, cell}: Sheet) {
  let sum = 0;
  for (let i = 3; i < fine.cols * fine.rows * 4; i += 4) sum += ((fine.data[i] ?? 0) / 255 * cell) ** 2;
  return sum;
}
/** A pen that counts: how many squares, and the middle of them. */
function counter() {
  const got = {n: 0, x: 0};
  const pen = {beginPath() { /* */ }, fill() { /* */ }, roundRect(x: number, _y: number, side: number) {
    got.n += 1;
    got.x += x + side / 2;
  }} as unknown as CanvasRenderingContext2D;
  return {pen, got};
}

describe('the hand in the wall', () => {
  it('is the same picture for the same points', () => {
    const points = drawnHand({x: 300, y: 300, size: 105, pose: POSES.pinch});
    const [a, b] = [drawn(points, {shut: 0.6, t: 400}), drawn(points, {shut: 0.6, t: 400})];
    expect(a.sheet.fine.data).toEqual(b.sheet.fine.data);
    expect(a.sheet.wall.data).toEqual(b.sheet.wall.data);
  });

  it('keeps its size when the points tremble and when the hand turns away', () => {
    const rig = new Rig();
    const sizes: number[] = [];
    for (let i = 0; i < 240; i++) {
      const yaw = i < 120 ? 0 : (i - 120) / 120 * 0.6;
      rig.take(noise(drawnHand({x: 300, y: 300, size: 105, yaw}), 2.2), i * 16.7, 'right');
      if (i > 30) sizes.push(rig.size);
    }
    const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    expect(mean).toBeGreaterThan(100);
    expect((Math.max(...sizes) - Math.min(...sizes)) / mean).toBeLessThan(0.05);
  });

  it('glides over the squares: none jumps as the hand moves half a px at a time', () => {
    const rig = new Rig();
    let before = new Map<string, number>();
    let largest = 0;
    for (let i = 0; i < 40; i++) {
      const {fine, cell} = drawn(drawnHand({x: 300 + i * 0.5, y: 300, size: 105}), {t: i * 16.7}, rig).sheet;
      const now = new Map<string, number>();
      for (let n = 0; n < fine.cols * fine.rows; n++) {
        const side = (fine.data[4 * n + 3] ?? 0) / 255;
        const at = `${String(Math.round(fine.left / cell) + n % fine.cols)} ${
          String(Math.round(fine.top / cell) + Math.floor(n / fine.cols))}`;
        now.set(at, side * side);
      }
      if (i > 0) for (const [at, share] of now) largest = Math.max(largest, Math.abs(share - (before.get(at) ?? 0)));
      before = now;
    }
    expect(largest).toBeLessThan(0.3);
  });

  it('shows the thumb on the palm when the palm is seen, and behind the hand when the back is', () => {
    // The finder's own depth says the thumb is no nearer than the palm: then it would sink into it.
    const fist = drawnHand({x: 300, y: 300, size: 105, pose: {curl: [0, 0, 0, 0], thumb: 1, pinch: 0}})
      .map((point, i) => (i === 4 ? {x: 300, y: 290, z: 0.01} : i === 3 ? {x: 270, y: 300, z: 0} : {...point, z: 0}));
    const seen = (side: Side) => {
      const {field} = drawn(fist, {}, new Rig(), side);
      const tip = fist[4] ?? {x: 0, y: 0};
      const [i, j] = [Math.floor((tip.x - field.left) / field.cell), Math.floor((tip.y - field.top) / field.cell)];
      return field.part[j * field.cols + i];
    };
    expect(seen('left')).toBe(1);
    expect(seen('right')).not.toBe(1);
  });

  it('thins out for words without cutting', () => {
    const points = drawnHand({x: 300, y: 300, size: 105});
    const all = area(drawn(points).sheet);
    const kept = area(drawn(points, {clear: (_x, y) => (y > 260 && y < 330 ? 1 : 0)}).sheet);
    expect(kept).toBeLessThan(all * 0.9);
    expect(kept).toBeGreaterThan(all * 0.6);
  });
});

describe('the live hands', () => {
  const stand = (center: Point) => ({x: center.x * 1000, y: center.y * 1000, palm: 105});
  const look = {grid: 9, tone: [240, 150, 96]} as const;
  const at = (x: number, pose = POSES.open) => drawnHand({x, y: 0.5, size: 0.1, pose});

  it('comes and goes over time and never snaps', () => {
    const hands = new Hands();
    let before = 0;
    let step = 0;
    let goneAt = 0;
    for (let ms = 0; ms < 2600; ms += 1000 / 60) {
      if (ms < 1200) hands.add([{points: at(0.6), side: 'right'}], ms, 4 / 3);
      hands.draw(counter().pen, ms, stand, look);
      const awake = hands.hands[0]?.awake ?? 0;
      step = Math.max(step, Math.abs(awake - before));
      if (ms > 1200 && awake < 0.01 && !goneAt) goneAt = ms;
      before = awake;
    }
    expect(step).toBeLessThan(0.08);
    expect(goneAt - 1200).toBeGreaterThan(500);
    expect(goneAt - 1200).toBeLessThan(700);
  });

  // A camera is late, a browser may time it on another clock, and a finder may be slow: the hand is there all the same.
  it.each([
    ['the camera is 120 ms late', 33, 120], ['the camera runs on another clock', 33, 900_000],
    ['the finder takes 200 ms', 200, 60],
  ])('stands clear when %s', (_name, every, late) => {
    const hands = new Hands();
    let least = 1;
    let next = 0;
    for (let ms = 0; ms < 3000; ms += 1000 / 60) {
      if (ms >= next) {
        hands.add([{points: at(0.6), side: 'right'}], ms, 4 / 3, ms - late);
        next += every;
      }
      hands.draw(counter().pen, ms, stand, look);
      if (ms > 1500) least = Math.min(least, hands.hands[0]?.awake ?? 0);
    }
    expect(least).toBe(1);
  });

  it('is on its way out at the edge of the picture', () => {
    const hands = new Hands();
    for (let ms = 0; ms < 800; ms += 1000 / 60) {
      hands.add([{points: at(0.03), side: 'right'}], ms, 4 / 3);
      hands.draw(counter().pen, ms, stand, look);
    }
    expect(hands.hands[0]?.awake).toBeLessThan(0.7);
  });

  it('stays the same hand when the finder calls it left for some pictures', () => {
    const hands = new Hands();
    for (let i = 0; i < 90; i++) {
      hands.add([{points: at(0.6), side: i > 50 && i < 58 ? 'left' : 'right'}], i * 33, 4 / 3);
      hands.draw(counter().pen, i * 33, stand, look);
      expect(hands.hands).toHaveLength(1);
      expect(hands.hands[0]?.side).toBe('right');
      if (i > 20) expect(hands.hands[0]?.rig.back).toBeGreaterThan(0.8);
    }
  });

  it('keeps two hands apart whatever order they are found in', () => {
    const hands = new Hands();
    for (let i = 0; i < 60; i++) {
      const both = [{points: at(0.4), side: 'left' as const}, {points: at(0.9), side: 'right' as const}];
      hands.add(i % 2 ? both : [...both].reverse(), i * 33, 4 / 3);
      hands.draw(counter().pen, i * 33, stand, look);
    }
    expect(hands.hands).toHaveLength(2);
    for (const hand of hands.hands) expect(Math.abs((hand.center?.x ?? 0) - (hand.side === 'left' ? 0.4 : 0.9)))
      .toBeLessThan(0.05);
  });

  it('is one hand when the finder sees it twice', () => {
    const hands = new Hands();
    for (let i = 0; i < 30; i++) {
      const twice = [{points: at(0.61), side: 'left' as const}, {points: at(0.6), side: 'right' as const}];
      hands.add(i % 5 === 4 ? twice : twice.slice(1), i * 33, 4 / 3);
    }
    expect(hands.hands).toHaveLength(1);
  });

  it('stands still under a trembling finder', () => {
    const hands = new Hands();
    const places: number[] = [];
    for (let ms = 0; ms < 3000; ms += 1000 / 60) {
      if (Math.floor(ms / 33) !== Math.floor((ms - 1000 / 60) / 33)) {
        hands.add([{points: noise(at(0.6), 0.0011), side: 'right'}], ms, 4 / 3);
      }
      hands.draw(counter().pen, ms, stand, look);
      if (ms > 1000) places.push(hands.hands[0]?.rig.p[36] ?? 0);
    }
    const steps = places.slice(1).map((x, i) => Math.abs(x - (places[i] ?? x)));
    expect(Math.max(...steps)).toBeLessThan(0.4);
  });

  it('gathers squares before the fingers meet, and more as they do', () => {
    const near = (k: number) => {
      const hands = new Hands();
      const {pen} = counter();
      for (let ms = 0; ms < 500; ms += 1000 / 60) {
        hands.add([{points: at(0.6, mixPose(POSES.open, POSES.pinch, k)), side: 'right'}], ms, 4 / 3);
        hands.draw(pen, ms, stand, look);
      }
      return hands.hands[0]?.near ?? 0;
    };
    expect(near(0)).toBe(0);
    expect(near(0.7)).toBeGreaterThan(0.1);
    expect(near(1)).toBeGreaterThan(0.9);
  });
});

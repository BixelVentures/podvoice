import {describe, expect, it} from 'vitest';
import {axisOf, COMMIT_VELOCITY, EDGE_PT, liftOf, liftOffset, opens, pageStep, rubber, startsSwipe, Velocity}
  from './rest-gesture';

const H = 820;
const W = 1180;

describe('Ro’s swipe up', () => {
  it('never starts in the bottom 40 pt (the iPad’s own home gesture)', () => {
    expect(EDGE_PT).toBe(40);
    expect(startsSwipe(H - 41, H)).toBe(true);
    expect(startsSwipe(H - 40, H)).toBe(false);
    expect(startsSwipe(H - 5, H)).toBe(false);
    expect(startsSwipe(10, H)).toBe(true);
  });

  it('is a tap until it travels past the slop, then keeps the axis it chose', () => {
    expect(axisOf(6, -6)).toBeNull();
    expect(axisOf(3, -14)).toBe('y');
    expect(axisOf(-14, 3)).toBe('x');
  });

  it('follows the finger up 1:1, and rubber-bands down past its resting place', () => {
    expect(liftOffset(-200, H)).toBe(-200);
    expect(liftOffset(-2000, H)).toBe(-H);
    const down = liftOffset(200, H);
    expect(down).toBeGreaterThan(0);
    expect(down).toBeLessThan(200 * 0.55);
    expect(rubber(10_000, H)).toBeLessThan(H);
    expect(liftOf(-H / 2, H)).toBe(0.5);
    expect(liftOf(40, H)).toBe(0);
  });

  it('opens past a quarter of the height, or thrown up faster than 0.5; otherwise it springs back', () => {
    // Slowly, past a quarter: opens; under it: back.
    expect(opens(-(H * 0.25 + 1), 0, H)).toBe(true);
    expect(opens(-(H * 0.25 - 1), 0, H)).toBe(false);
    // A short throw up opens; the same distance let go slowly does not.
    expect(opens(-60, -(COMMIT_VELOCITY + 0.1), H)).toBe(true);
    expect(opens(-60, -(COMMIT_VELOCITY - 0.1), H)).toBe(false);
    // Far up but thrown back down: it stays.
    expect(opens(-H * 0.6, COMMIT_VELOCITY + 0.2, H)).toBe(false);
  });
});

describe('Ro’s photo swipe', () => {
  it('pages past a quarter of the width or thrown, in the finger’s direction', () => {
    expect(pageStep(-(W * 0.25 + 1), 0, W)).toBe(1);
    expect(pageStep(W * 0.25 + 1, 0, W)).toBe(-1);
    expect(pageStep(-100, 0, W)).toBe(0);
    expect(pageStep(-40, -0.8, W)).toBe(1);
    expect(pageStep(40, 0.8, W)).toBe(-1);
    // Dragged far left, then thrown back right: the previous, not the next.
    expect(pageStep(-W * 0.4, 0.8, W)).toBe(-1);
  });

  it('measures the finger’s velocity over its last 80 ms (a finger that rests first has none)', () => {
    const velocity = new Velocity();
    velocity.add(0, 0, 0);
    velocity.add(16, 0, -16);
    velocity.add(32, 0, -32);
    expect(velocity.get(32).y).toBeCloseTo(-1);
    expect(velocity.get(200)).toEqual({x: 0, y: 0});
  });
});

// @vitest-environment node
// The three-finger swipe as plain numbers (three-fingers.ts): which hands open the house, and which never do.
import {describe, expect, it} from 'vitest';
import {threeFingers} from './three-fingers';
import type {Finger} from './three-fingers';

const HAND: Finger[] = [{id: 1, x: 300, y: 400, r: 12}, {id: 2, x: 370, y: 350, r: 12}, {id: 3, x: 450, y: 370, r: 12}];
const at = (dx: number, dy: number, hand = HAND) => hand.map(finger => ({...finger, x: finger.x + dx, y: finger.y + dy}));

/** Three fingers land within 60 ms, travel (dx, dy) in `ms`, in steps of 16 ms, and lift together. */
function swipe(dx: number, dy: number, ms = 300, direction: 1 | -1 = 1, hand = HAND) {
  const seen = threeFingers();
  seen.down(hand.slice(0, 1), 0, direction);
  seen.down(hand.slice(0, 2), 30, direction);
  seen.down(hand, 60, direction);
  for (let t = 16; t <= ms; t += 16) {
    if (seen.move(at(dx * t / ms, dy * t / ms, hand), 60 + t)) return true;
  }
  return seen.up([], 60 + ms + 8);
}

describe('three fingers', () => {
  it('open to the right, and back to the left', () => {
    expect(swipe(160, 0)).toBe(true);
    expect(swipe(160, 60)).toBe(true);
    expect(swipe(-160, 0, 300, -1)).toBe(true);
  });

  it('open by a short throw, not by a short slow move', () => {
    expect(swipe(60, 5, 90)).toBe(true);
    expect(swipe(60, 5, 600)).toBe(false);
    expect(swipe(20, 0, 20)).toBe(false);
  });

  it('open by a throw a busy page heard of as one single move', () => {
    const hand = threeFingers();
    const at = (dx: number) => [1, 2, 3].map(id => ({id, x: 100 + id * 70 + dx, y: 400, r: 12}));
    for (let n = 1; n <= 3; n++) hand.down(at(0).slice(0, n), n * 20, 1);
    expect(hand.move(at(64), 144)).toBe(false);
    expect(hand.up(at(64).slice(1), 160)).toBe(false);
    expect(hand.up([], 160)).toBe(true);
  });

  it('never the other way, up, down or on a slant', () => {
    expect(swipe(-160, 0)).toBe(false);
    expect(swipe(160, 0, 300, -1)).toBe(false);
    expect(swipe(0, -200)).toBe(false);
    expect(swipe(0, 200)).toBe(false);
    expect(swipe(160, 130)).toBe(false);
  });

  it('never while the hand rests first or takes too long', () => {
    expect(swipe(160, 0, 2500)).toBe(false);
  });

  it('never one, two, four or five fingers', () => {
    for (const count of [1, 2, 4, 5]) {
      const hand = [...HAND, {id: 4, x: 520, y: 390, r: 12}, {id: 5, x: 580, y: 420, r: 12}].slice(0, count);
      expect(swipe(200, 0, 300, 1, hand), String(count)).toBe(false);
    }
    // A fourth finger that comes later ends it, also when it lifts again.
    const seen = threeFingers();
    seen.down(HAND, 0, 1);
    seen.down([...HAND, {id: 4, x: 520, y: 390, r: 12}], 40, 1);
    expect(seen.up(HAND, 80)).toBe(false);
    expect(seen.move(at(200, 0), 200)).toBe(false);
    expect(seen.up([], 220)).toBe(false);
    // The next hand starts afresh.
    seen.down(HAND, 400, 1);
    expect(seen.move(at(200, 0), 500)).toBe(true);
  });

  it('never fingers that did not land together', () => {
    const slow = threeFingers();
    slow.down(HAND.slice(0, 2), 0, 1);
    slow.down(HAND, 900, 1);
    expect(slow.held()).toBe(false);
    expect(slow.move(at(200, 0), 1000)).toBe(false);
    // The first finger was already dragging something.
    const drag = threeFingers();
    drag.down(HAND.slice(0, 1), 0, 1);
    drag.move([{id: 1, x: 340, y: 400, r: 12}], 100);
    drag.down([{id: 1, x: 340, y: 400, r: 12}, ...HAND.slice(1)], 150, 1);
    expect(drag.held()).toBe(false);
    expect(drag.move(at(300, 0), 300)).toBe(false);
  });

  it('never a pinch, a palm or two hands', () => {
    const pinch = threeFingers();
    pinch.down(HAND, 0, 1);
    const apart = HAND.map((finger, index) => ({...finger, x: finger.x + 60 + index * 70}));
    expect(pinch.move(apart, 100)).toBe(false);
    expect(pinch.move(at(300, 0), 200)).toBe(false);
    expect(swipe(200, 0, 300, 1, HAND.map((finger, index) => (index ? finger : {...finger, r: 70})))).toBe(false);
    expect(swipe(200, 0, 300, 1, HAND.map((finger, index) => (index ? finger : {...finger, x: 1000})))).toBe(false);
  });

  it('never when one finger stays behind, lifts midway or the system takes the hand', () => {
    const behind = threeFingers();
    behind.down(HAND, 0, 1);
    const two = HAND.map((finger, index) => (index ? {...finger, x: finger.x + 150} : finger));
    expect(behind.move(two, 100)).toBe(false);
    expect(behind.up([], 120)).toBe(false);
    const midway = threeFingers();
    midway.down(HAND, 0, 1);
    midway.move(at(60, 0), 60);
    expect(midway.up(at(60, 0).slice(1), 70)).toBe(false);
    expect(midway.move(at(300, 0).slice(1), 200)).toBe(false);
    expect(midway.up([], 400)).toBe(false);
    const cancelled = threeFingers();
    cancelled.down(HAND, 0, 1);
    cancelled.move(at(60, 0), 60);
    cancelled.cancel([]);
    expect(cancelled.held()).toBe(false);
    expect(cancelled.up([], 80)).toBe(false);
  });

  it('holds the page from the third finger until the last is up, only where it counts', () => {
    const seen = threeFingers();
    seen.down(HAND.slice(0, 2), 0, 1);
    expect(seen.held()).toBe(false);
    seen.down(HAND, 40, 1);
    expect(seen.held()).toBe(true);
    seen.move(at(0, -80), 100);
    seen.up(HAND.slice(0, 1), 140);
    expect(seen.held()).toBe(true);
    seen.up([], 160);
    expect(seen.held()).toBe(false);
    const elsewhere = threeFingers();
    elsewhere.down(HAND, 0, 0);
    expect(elsewhere.held()).toBe(false);
    expect(elsewhere.move(at(300, 0), 100)).toBe(false);
  });
});

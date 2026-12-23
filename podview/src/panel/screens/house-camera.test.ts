// The house's camera in numbers: nothing under a finger slips, and nobody can lose the house or get under it.
import {describe, expect, it} from 'vitest';
import {BOAT, PARKED} from '../../test/house';
import {apart, Camera, CLOSEST, CORNER_ROOM, goodYaw, HOME_PITCH, PITCHES} from './house-camera';
import {buildHouse} from './house-model';

const house = buildHouse(BOAT);
const camera = () => {
  const made = new Camera(house);
  made.resize(1132, 692);
  return made;
};
const rest = (made: Camera) => {
  let steps = 0;
  while (made.moving && steps++ < 2000) made.step(1 / 60);
  expect(made.moving).toBe(false);
  return steps;
};
/** Two fingers from `at`, to `to`: closer by `closer`, round by `round`. */
const pinch = (made: Camera, at: {x: number; y: number}, to: {x: number; y: number}, closer: number, round = 0) => {
  const point = made.take(at);
  const start = made.view;
  for (let n = 1; n <= 10; n++) {
    made.pinch(start, point, {x: at.x + (to.x - at.x) * n / 10, y: at.y + (to.y - at.y) * n / 10},
      closer ** (n / 10), round * n / 10);
  }
  return point;
};
const scale = (made: Camera) => Math.exp(made.view.zoom);
/** The part of the sheet the names stand on. */
const seen = (made: Camera) => house.rooms.filter(room => {
  const {x, y} = made.project(room.label, made.view.lifts[room.storey] ?? 0);
  return x > 0 && x < 1132 && y > 0 && y < 692;
}).length;

describe('the camera', () => {
  it('starts with every storey free of the others, from every side it can be turned to', () => {
    const made = camera();
    for (let yaw = -4; yaw < 4; yaw += 0.13) {
      for (const pitch of [...PITCHES, HOME_PITCH]) {
        const lifts = apart(house, yaw, pitch);
        expect(lifts[0]).toBe(0);
        expect(lifts[1]).toBeGreaterThan(0);
        made.view = {...made.view, yaw, pitch, lifts};
        // No point of the lower storey is under the upper one.
        const [low, high] = house.storeys;
        for (const corner of low?.outline ?? []) {
          const at = made.project(corner, 0);
          expect(high && made.roomAt(at) !== null && house.rooms[made.roomAt(at) ?? 0]?.storey === 1).toBe(false);
        }
      }
    }
  });

  it('makes room for the car while it is there, and only then', () => {
    const boat = buildHouse(PARKED);
    const made = new Camera(boat);
    made.resize(1132, 692);
    const alone = scale(made);
    made.park(true, true);
    expect(scale(made)).toBeLessThanOrEqual(alone);
    for (const corner of boat.car ?? []) {
      const at = made.project(corner, 0);
      expect(at.x).toBeGreaterThan(0);
      expect(at.x).toBeLessThan(1132);
      expect(at.y).toBeGreaterThan(0);
      expect(at.y).toBeLessThan(692);
    }
    made.park(false, true);
    expect(scale(made)).toBe(alone);
  });

  it('keeps every floor clear of the keys in the corner, from every side', () => {
    const made = new Camera(house);
    made.resize(1132, 692, {w: 170, h: 230});
    for (let yaw = -4; yaw < 4; yaw += 0.13) {
      made.turn(made.view, 0, 0);
      made.look({storey: null, room: null}, true);
      made.turn({...made.view, yaw}, 0, 0);
      house.storeys.forEach(({outline}, index) => {
        for (const corner of outline) {
          const at = made.project(corner, made.view.lifts[index] ?? 0);
          expect(at.x < 1132 - 170 + 0.1 || at.y < 692 - 230 + 0.1).toBe(true);
        }
      });
    }
  });

  it('what two fingers hold stays between them, closer, moved and turned', () => {
    const made = camera();
    pinch(made, {x: 566, y: 300}, {x: 566, y: 300}, 2);
    made.letGo({x: 0, y: 0}, false, {x: 566, y: 300});
    rest(made);
    const to = {x: 610, y: 330};
    const point = pinch(made, {x: 560, y: 300}, to, 1.2, 0.3);
    const at = made.project(point, made.view.z);
    expect(at.x).toBeCloseTo(to.x, 3);
    expect(at.y).toBeCloseTo(to.y, 3);
  });

  it('one finger takes over from two without a jump, and turns round what is in the middle', () => {
    const made = camera();
    pinch(made, {x: 500, y: 260}, {x: 540, y: 300}, 2.2, 0.2);
    const before = house.rooms.map(room => made.project(room.label, made.view.lifts[room.storey] ?? 0));
    made.take();
    const start = made.view;
    made.turn(start, 0, 0);
    house.rooms.forEach((room, index) => {
      const at = made.project(room.label, made.view.lifts[room.storey] ?? 0);
      expect(at.x).toBeCloseTo(before[index]?.x ?? 0, 6);
      expect(at.y).toBeCloseTo(before[index]?.y ?? 0, 6);
    });
    const point = made.under(made.middle);
    made.turn(start, 200, 40);
    const at = made.project(point, made.view.z);
    expect(at.x).toBeCloseTo(made.middle.x, 3);
    expect(at.y).toBeCloseTo(made.middle.y, 3);
  });

  it('is never seen from below or flat from the side, and rests where two walls stand', () => {
    for (const [dx, dy] of [[0, 9000], [0, -9000], [130, 0], [-400, 200], [7000, -50]] as const) {
      const made = camera();
      made.take();
      made.turn(made.view, dx, dy);
      expect(made.view.pitch).toBeGreaterThan(0.15);
      expect(made.view.pitch).toBeLessThan(1.4);
      made.letGo({x: dx, y: dy}, true);
      rest(made);
      expect(made.view.pitch).toBeGreaterThanOrEqual(PITCHES[0]);
      expect(made.view.pitch).toBeLessThanOrEqual(PITCHES[1]);
      expect(goodYaw(made.view.yaw)).toBeCloseTo(made.view.yaw, 6);
      const quarter = Math.PI / 2;
      const off = Math.abs(((made.view.yaw - quarter / 2) % quarter + quarter * 1.5) % quarter - quarter / 2);
      expect(off).toBeLessThanOrEqual(CORNER_ROOM + 1e-6);
      expect(seen(made)).toBe(4);
    }
  });

  it('is never lost: closer has an end, further away is the whole house, and a throw stops over it', () => {
    const whole = scale(camera());
    const made = camera();
    pinch(made, {x: 566, y: 300}, {x: 566, y: 300}, 40);
    made.letGo({x: 0, y: 0}, false);
    rest(made);
    expect(scale(made) / whole).toBeCloseTo(CLOSEST, 2);
    for (const speed of [{x: 9000, y: 0}, {x: -9000, y: 9000}, {x: 0, y: -30000}]) {
      const thrown = camera();
      pinch(thrown, {x: 566, y: 300}, {x: 566, y: 300}, 2);
      thrown.letGo(speed, false);
      rest(thrown);
      // Some of the house is under the middle of the sheet, or close by.
      const near = Math.min(...house.storeys.flatMap((storey, index) => storey.outline.map(corner => {
        const at = thrown.project(corner, thrown.view.lifts[index] ?? 0);
        return Math.hypot(at.x - thrown.middle.x, at.y - thrown.middle.y);
      })));
      expect(near).toBeLessThan(600);
    }
    pinch(made, {x: 566, y: 300}, {x: 566, y: 300}, 0.01);
    made.letGo({x: 0, y: 0}, false);
    rest(made);
    expect(scale(made)).toBeCloseTo(whole, 6);
    expect(seen(made)).toBe(4);
  });

  it('goes to a storey and a room, and pulled away from a storey it is the whole house again', () => {
    const made = camera();
    made.look({storey: 0, room: null}, false);
    rest(made);
    const storey = scale(made);
    made.look({storey: 0, room: 1}, false);
    rest(made);
    expect(scale(made)).toBeGreaterThan(storey);
    const room = house.rooms[1];
    expect(room && made.roomAt(made.project(room.label, 0))).toBe(1);
    // A storey that is not looked at is not touched.
    made.look({storey: 1, room: null}, true);
    expect(room && made.roomAt(made.project(room.label, 0))).not.toBe(1);
    expect(made.leaves).toBe(false);
    pinch(made, {x: 566, y: 300}, {x: 566, y: 300}, 0.6);
    expect(made.leaves).toBe(true);
  });

  it('a finger on a moving house holds it where it is', () => {
    const made = camera();
    made.look({storey: 1, room: 3}, false);
    for (let n = 0; n < 8; n++) made.step(1 / 60);
    const before = made.project([0, 0], 0);
    made.take();
    made.turn(made.view, 0, 0);
    expect(made.project([0, 0], 0).x).toBeCloseTo(before.x, 6);
    expect(made.project([0, 0], 0).y).toBeCloseTo(before.y, 6);
  });

  it('comes to rest in good time, however slow the frames are', () => {
    for (const rate of [15, 60, 120]) {
      const made = camera();
      made.look({storey: 0, room: 0}, false);
      let steps = 0;
      while (made.moving && steps++ < 2000) made.step(1 / rate);
      expect(steps / rate).toBeLessThan(1.6);
    }
  });
});

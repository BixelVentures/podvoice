import {beforeEach, describe, expect, it} from 'vitest';
import {FEEL, HandEngine} from './engine';
import type {HandEvent, HandView} from './engine';
import {drawnHand, movement} from './poses';
import type {Key} from './poses';
import {Wall} from './wall';
import type {Thing} from './wall';

const thing = (id: string, x: number, y: number, kind: Thing['kind'] = 'plain'): Thing =>
  ({id, kind, x, y, w: 100, h: 100, part: 'wall', seen: true});
//  tile   lamp   player
//  under
const THINGS = [thing('tile', 0, 0), thing('lamp', 120, 0, 'amount'), thing('player', 240, 0, 'music'),
  thing('under', 0, 120)];
const SIZE = 0.16;
const HAND = {x: 0.66, y: 0.5, size: SIZE};
/** So many palms to the side and down from where the hand began. */
const at = (dx = 0, dy = 0): Omit<Key, 't'> => ({...HAND, x: HAND.x + dx * SIZE, y: HAND.y + dy * SIZE});

let wall: Wall;
let engine: HandEngine;
let clock = 0;
let view: HandView;

/** Plays a movement at 30 pictures a second and gives back what happened. */
function play(...keys: Key[]): HandEvent[] {
  const {at: hand, end} = movement(keys);
  const events: HandEvent[] = [];
  for (let t = 0; t <= end; t += 33) {
    const drawn = hand(t);
    const now = engine.update(clock += 33, drawn ? [{points: drawnHand(drawn), score: 0.95, side: 'right'}] : []);
    view = now.view;
    events.push(...now.events);
  }
  return events;
}
const gone = (ms: number) => {
  const events: HandEvent[] = [];
  for (let t = 0; t < ms; t += 33) events.push(...engine.update(clock += 33, []).events);
  return events;
};
const wake = () => play({t: 0, ...at()}, {t: 900, ...at()});
const did = (events: HandEvent[]) => events.filter(event => event.type === 'did');
/** Closes the fingers where the hand is, moves so far, and opens them again. */
const grip = (dx: number, dy: number, from: [number, number] = [0, 0]) => {
  const there = at(from[0] + dx, from[1] + dy);
  const here = at(...from);
  return play({t: 0, ...here}, {t: 110, ...here, pose: 'pinch'}, {t: 400, ...here, pose: 'pinch'},
    {t: 1000, ...there, pose: 'pinch'}, {t: 1250, ...there, pose: 'pinch'}, {t: 1360, ...there}, {t: 1700, ...there});
};

beforeEach(() => {
  clock = 1000;
  wall = new Wall();
  wall.place(THINGS);
  wall.hold('tile');
  engine = new HandEngine(wall);
});

describe('the open hand', () => {
  it('wakes the wall when it is held still, and nothing before that', () => {
    expect(play({t: 0, ...at(), pose: 'fist'}, {t: 800, ...at(), pose: 'fist'})).toEqual([]);
    expect(wake().map(event => event.type)).toEqual(['wake']);
    expect(view.phase).toBe('awake');
  });

  it('does not wake as it passes by', () => {
    expect(play({t: 0, ...at(-3)}, {t: 900, ...at(3)})).toEqual([]);
  });

  it('goes to the next thing on a nudge of about two centimetres, and only one', () => {
    wake();
    expect(play({t: 0, ...at()}, {t: 260, ...at(0.2)}, {t: 700, ...at(0.2)}))
      .toEqual([{type: 'step', id: 'lamp', way: 'right'}]);
    expect(wall.focus).toBe('lamp');
  });

  it('shows the way it leans before it steps', () => {
    wake();
    play({t: 0, ...at()}, {t: 200, ...at(0.07)}, {t: 500, ...at(0.07)});
    expect(engine.lean(clock)).toMatchObject({way: 'right', to: 'lamp'});
    expect(engine.lean(clock)?.share).toBeGreaterThan(0.3);
    expect(wall.focus).toBe('tile');
  });

  it('needs a longer nudge with large steps, and a shorter one with small', () => {
    const steps = (stride: number, far: number) => {
      wall.hold('tile');
      engine = new HandEngine(wall);
      engine.stride = stride;
      wake();
      return play({t: 0, ...at()}, {t: 260, ...at(far)}, {t: 700, ...at(far)}).length;
    };
    expect([steps(1, 0.09), steps(0.7, 0.09)]).toEqual([0, 1]);
    expect([steps(1, 0.14), steps(1.6, 0.14)]).toEqual([1, 0]);
  });

  it('stands still while the hand talks, and goes back to what it rested on', () => {
    wake();
    play({t: 0, ...at()}, {t: 160, ...at(1.6, -0.4)}, {t: 340, ...at(-0.6, 0.3)}, {t: 520, ...at(1.2)},
      {t: 700, ...at(0)});
    expect(wall.focus).toBe('tile');
  });

  it('may be held still for four seconds while one looks, and then pinch at once', () => {
    wake();
    play({t: 0, ...at()}, {t: 4000, ...at()});
    expect(did(grip(0, 0))).toMatchObject([{what: 'press', id: 'tile'}]);
  });

  it('held still for so long that the wall sleeps, a nudge has it back at once, and is a step', () => {
    wake();
    play({t: 0, ...at()}, {t: 9000, ...at()});
    expect(view.phase).toBe('seen');
    expect(play({t: 0, ...at()}, {t: 300, ...at(0.17)}, {t: 700, ...at(0.17)}).map(event => event.type))
      .toEqual(['wake', 'step']);
    expect(wall.focus).toBe('lamp');
  });

  it('a hand that only sinks a little while it rests wakes nothing', () => {
    wake();
    play({t: 0, ...at()}, {t: 9000, ...at()});
    expect(play({t: 0, ...at()}, {t: 6000, ...at(0, 0.3)})).toEqual([]);
  });

  it('put down slowly, it takes nothing with it on its way', () => {
    wake();
    const steps = play({t: 0, ...at()}, {t: 900, ...at(0, 1.6)});
    expect(steps.map(event => event.type)).toContain('step');
    gone(500);
    expect(wall.focus).toBe('tile');
  });

  it('sleeps when it falls, when it is gone, and after five quiet seconds', () => {
    wake();
    expect(play({t: 0, ...at()}, {t: 250, ...at(0, 3)})).toEqual([{type: 'sleep'}]);
    gone(500);
    wake();
    expect(gone(500)).toEqual([{type: 'sleep'}]);
    wake();
    expect(play({t: 0, ...at()}, {t: FEEL.idleMs + 200, ...at()}).map(event => event.type)).toContain('sleep');
    // Still held up, it does not wake again by itself.
    expect(play({t: 0, ...at()}, {t: 1500, ...at()})).toEqual([]);
  });
});

describe('thumb and index finger together', () => {
  it('and open again: the thing is pressed', () => {
    wake();
    const events = grip(0, 0);
    expect(events[0]).toEqual({type: 'take', id: 'tile'});
    expect(did(events)).toEqual([{type: 'did', what: 'press', id: 'tile', clicks: 0}]);
  });

  it('lifted: more, a click at a time, and what stood before the fingers opened stands', () => {
    wall.hold('lamp');
    wake();
    const events = grip(0, -0.3);
    const [done] = did(events);
    expect(done).toMatchObject({what: 'amount', id: 'lamp'});
    expect(done?.clicks).toBeGreaterThanOrEqual(3);
    expect(events.filter(event => event.type === 'turn').at(-1)).toEqual({type: 'turn', clicks: done?.clicks});
  });

  it('pulled aside on the player: the next song, or the one before', () => {
    wall.hold('player');
    wake();
    expect(did(grip(-0.35, 0))).toEqual([expect.objectContaining({what: 'next'})]);
    play({t: 0, ...at(-0.35)}, {t: 1600, ...at(-0.35)});
    expect(did(grip(0.35, 0, [-0.35, 0]))).toEqual([expect.objectContaining({what: 'previous'})]);
  });

  it('pulled away from a tile: nothing', () => {
    wake();
    expect(did(grip(0.35, 0))).toEqual([expect.objectContaining({what: 'nothing'})]);
  });

  it('pulled to the right on a page: home', () => {
    wall.home = true;
    wake();
    expect(did(grip(0.35, 0))).toEqual([expect.objectContaining({what: 'home'})]);
  });

  it('lifted on something without an amount: the page follows, and runs on', () => {
    wake();
    play({t: 0, ...at()}, {t: 110, ...at(), pose: 'pinch'}, {t: 400, ...at(), pose: 'pinch'},
      {t: 800, ...at(0, -0.6), pose: 'pinch'});
    expect(engine.pull(clock)?.axis).toBe('y');
    expect(engine.pull(clock)?.moved).toBeLessThan(-0.35);
    const events = play({t: 0, ...at(0, -0.6), pose: 'pinch'}, {t: 200, ...at(0, -1), pose: 'pinch'},
      {t: 300, ...at(0, -1.1)}, {t: 600, ...at(0, -1.1)});
    expect(events).toEqual([{type: 'run', speed: expect.any(Number) as number}]);
    expect(events[0]?.type === 'run' ? events[0].speed : 0).toBeLessThan(-0.5);
  });

  it('takes what was held before the fingers began to close', () => {
    wake();
    // Closing drags the hand along.
    play({t: 0, ...at()}, {t: 120, ...at(0.13), pose: 'pinch'}, {t: 500, ...at(0.13), pose: 'pinch'},
      {t: 610, ...at(0.13)}, {t: 900, ...at(0.13)});
    expect(wall.focus).toBe('tile');
  });

  it('a hand that is lost or falls does nothing', () => {
    wake();
    play({t: 0, ...at()}, {t: 110, ...at(), pose: 'pinch'}, {t: 400, ...at(), pose: 'pinch'});
    expect(gone(600).map(event => event.type === 'did' ? event.what : event.type)).toEqual(['nothing', 'sleep']);
  });

  it('the way home after a lift moves nothing', () => {
    wall.hold('lamp');
    wake();
    grip(0, -0.3);
    expect(play({t: 0, ...at(0, -0.3)}, {t: 400, ...at()}, {t: 900, ...at()})).toEqual([]);
    expect(wall.focus).toBe('lamp');
  });
});

it('follows the raised hand near it, and not another that comes', () => {
  wake();
  const other = drawnHand({x: 0.2, y: 0.5, size: 0.2});
  const {view: now} = engine.update(clock += 33,
    [{points: other, score: 0.99}, {points: drawnHand(HAND), score: 0.8}]);
  expect(now.points?.[0]?.x).toBeCloseTo(HAND.x, 1);
});

it('says what it waits for', () => {
  play({t: 0, ...at(), pose: 'fist'}, {t: 300, ...at(), pose: 'fist'});
  expect(view.hint).toBe('open');
  gone(500);
  play({t: 0, ...at(), size: 0.04}, {t: 200, ...at(), size: 0.04});
  gone(500);
  expect(engine.update(clock += 33, []).view.hint).toBe('closer');
});

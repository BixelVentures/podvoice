// Whole hand movements, drawn (poses.ts) and played at 30 pictures a second through the logic the page runs on. This
// proves the rules, not the camera: how well a real hand is seen at a metre only the iPad can show.
import {beforeEach, describe, expect, it} from 'vitest';
import {HandEngine, RULES} from './engine';
import type {HandEvent, HandView, SeenHand} from './engine';
import {drawnHand, movement} from './poses';
import type {HandAt, Key, PoseName} from './poses';
import {MUSIC, Stage, STEP} from './stage';
import type {Did, Target} from './stage';

const FRAME = 1000 / 30;
// The music with one tile to its right, 300 px over; one more above that.
const TARGETS: Target[] = [{id: MUSIC, x: 200, y: 300, w: 200, h: 200}, {id: 'lights', x: 500, y: 300, w: 170, h: 200},
  {id: 'tasks', x: 500, y: 0, w: 170, h: 200}];
const PALM = 0.16;
const HOME = {x: 0.66, y: 0.5, size: PALM};

let engine: HandEngine;
let stage: Stage;
let now: number;
let done: Did[];
let seen: HandEvent['type'][];
let view: HandView;

// A small repeatable jitter, as a finder's own (about 1 % of the picture at a metre).
let seed = 1;
const noise = (size: number) => {
  seed = (seed * 16807) % 2147483647;
  return (seed / 2147483647 - 0.5) * 2 * size;
};
const see = (hand: HandAt, jitter = 0.002): SeenHand => ({side: hand.flip ? 'left' : 'right', score: 0.95,
  points: drawnHand(hand).map(point => ({x: point.x + noise(jitter), y: point.y + noise(jitter)}))});

function frame(hands: SeenHand[]) {
  now += FRAME;
  const answer = engine.update(now, hands);
  view = answer.view;
  seen.push(...answer.events.map(event => event.type));
  const did = stage.update(answer.view, answer.events);
  if (did) done.push(did);
}
/** Plays the hand through its places; `also` is in the picture meanwhile. */
function play(keys: readonly Key[], {jitter = 0.002, also = [] as HandAt[], every = 1} = {}) {
  const {at, end} = movement(keys);
  for (let t = 0, n = 0; t <= end; t += FRAME, n++) {
    const hand = at(t);
    if (n % every) now += FRAME;
    else frame([...(hand ? [see(hand, jitter)] : []), ...also.map(other => see(other, jitter))]);
  }
}
const nothing = (ms: number) => { for (let t = 0; t < ms; t += FRAME) frame([]); };
const key = (t: number, right: number, up: number, pose: PoseName, size = PALM): Key =>
  ({t, x: HOME.x + right * PALM, y: HOME.y - up * PALM, size, pose});
const wake = () => { play([key(0, 0, 0, 'open'), key(900, 0, 0, 'open')]); };
/** A pinch at the start, a way (in palms), and let go there. */
const pull = (right: number, up: number, size = PALM) => {
  play([key(0, 0, 0, 'open'), key(150, 0, 0, 'pinch'), key(350, 0, 0, 'pinch'), key(800, right, up, 'pinch', size),
    key(1000, right, up, 'pinch', size), key(1150, right, up, 'open', size), key(1500, right, up, 'open', size)]);
};

beforeEach(() => {
  engine = new HandEngine();
  stage = new Stage();
  stage.place(TARGETS, {x: 300, y: 300});
  now = 0;
  seed = 1;
  done = [];
  seen = [];
});

describe('waking', () => {
  it('needs an open hand held still for a moment before anything can be grabbed', () => {
    play([key(0, 0, 0, 'open'), key(300, 0, 0, 'open')]);
    expect(view.phase).toBe('waking');
    play([key(0, 0, 0, 'open'), key(500, 0, 0, 'open')]);
    expect(view.phase).toBe('awake');
  });

  it('a pinch without it does nothing, and neither does a hand on the move', () => {
    play([key(0, 0, 0, 'pinch'), key(900, -1.5, 0, 'pinch'), key(1100, -1.5, 0, 'open')]);
    engine.reset();
    play([key(0, -2, 0, 'open'), key(700, 2, 0, 'open')]);
    expect(done).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('a hand that scratches a nose never wakes it', () => {
    for (let i = 0; i < 4; i++) {
      play([key(0, 0, -2, 'relaxed'), key(400, 0.3, 0.5, 'relaxed'), key(520, 0.3, 0.6, 'point'),
        key(640, 0.35, 0.5, 'relaxed'), key(760, 0.3, 0.6, 'point'), key(900, 0.35, 0.5, 'pinch'),
        key(1050, 0.3, 0.5, 'relaxed'), key(1500, 0, -2, 'relaxed')]);
    }
    expect(seen).toEqual([]);
    expect(done).toEqual([]);
  });

  it('a hand that grows is on its way to the glass, to touch it', () => {
    play([key(0, 0, 0, 'open', 0.12), key(450, 0, 0, 'open', 0.17), key(800, 0, 0, 'open', 0.26)]);
    expect(seen).toEqual([]);
  });

  it('two raised hands are asked to be one', () => {
    play([key(0, 0, 0, 'open'), key(1200, 0, 0, 'open')], {also: [{x: 0.25, y: 0.5, size: PALM, flip: true}]});
    expect(view.hint).toBe('one');
    expect(seen).toEqual([]);
  });
});

describe('the music', () => {
  beforeEach(wake);

  it('pinch and pull left is the next song, right the one before', () => {
    pull(-1.2, 0);
    expect(done).toEqual(['next']);
    expect(stage.track).toBe(1);
    play([key(0, -1.2, 0, 'open'), key(500, 0, 0, 'open')]);
    pull(1.2, 0);
    expect(done).toEqual(['next', 'previous']);
    expect(stage.track).toBe(0);
  });

  it('the hand comes back after a pull without leaving the music, so five in a row are five', () => {
    for (let i = 0; i < 5; i++) {
      pull(-1.3, 0);
      play([key(0, -1.3, 0, 'open'), key(450, 0, 0, 'open'), key(600, 0, 0, 'open')]);
      expect(stage.focus).toBe(MUSIC);
    }
    expect(done).toEqual(['next', 'next', 'next', 'next', 'next']);
  });

  it('pulled back before letting go, nothing happens', () => {
    play([key(0, 0, 0, 'open'), key(150, 0, 0, 'pinch'), key(300, 0, 0, 'pinch'), key(700, -1.3, 0, 'pinch'),
      key(1200, -0.1, 0, 'pinch'), key(1450, -0.1, 0, 'pinch'), key(1600, -0.1, 0, 'open'),
      key(2000, -0.1, 0, 'open')]);
    expect(seen).toContain('drop');
    expect(done).toEqual([]);
    expect(stage.track).toBe(0);
  });

  it('a short pinch is pause, and once more is play', () => {
    const tap = () => { play([key(0, 0, 0, 'open'), key(120, 0, 0, 'pinch'), key(320, 0, 0, 'pinch'),
      key(440, 0, 0, 'open'), key(900, 0, 0, 'open')]); };
    tap();
    expect(done).toEqual(['pause']);
    expect(stage.playing).toBe(false);
    tap();
    expect(stage.playing).toBe(true);
  });

  it('a lift turns up while it moves and a drop turns down; the song stays', () => {
    pull(0.15, 1);
    expect(done).toEqual(['up']);
    expect(stage.volume).toBeGreaterThan(45);
    const loud = stage.volume;
    play([key(0, 0.15, 1, 'open'), key(500, 0, 0, 'open')]);
    pull(0, -0.8);
    expect(done).toEqual(['up', 'down']);
    expect(stage.volume).toBeLessThan(loud);
    expect(stage.track).toBe(0);
  });

  it('a hand lost in the middle of a pull or a lift lets go of nothing', () => {
    play([key(0, 0, 0, 'open'), key(150, 0, 0, 'pinch'), key(350, 0, 0, 'pinch'), key(800, -1.4, 0, 'pinch')]);
    expect(view.phase).toBe('holding');
    nothing(RULES.lostMs + 200);
    expect(view.phase).toBe('away');
    expect(done).toEqual([]);
    wake();
    play([key(0, 0, 0, 'open'), key(150, 0, 0, 'pinch'), key(350, 0, 0, 'pinch'), key(800, 0, 1.2, 'pinch')]);
    expect(stage.volume).toBeGreaterThan(30);
    nothing(RULES.lostMs + 200);
    expect(stage.volume).toBe(30);
    expect(done).toEqual([]);
  });

  it('two missing pictures in the middle of a pull do not cut it off', () => {
    play([key(0, 0, 0, 'open'), key(150, 0, 0, 'pinch'), key(350, 0, 0, 'pinch'), key(700, -0.9, 0, 'pinch')]);
    nothing(130);
    play([key(0, -0.95, 0, 'pinch'), key(200, -1.2, 0, 'pinch'), key(350, -1.2, 0, 'open'), key(700, -1.2, 0, 'open')]);
    expect(done).toEqual(['next']);
  });

  it('five times the shake sets nothing off in a hand that only stands there', () => {
    play([key(0, 0, 0, 'open'), key(6000, 0, 0, 'open')], {jitter: 0.01});
    expect(done).toEqual([]);
    expect(stage.focus).toBe(MUSIC);
  });

  it('a second hand that comes into the picture is not followed', () => {
    play([key(0, 0, 0, 'open'), key(150, 0, 0, 'pinch'), key(350, 0, 0, 'pinch'), key(800, -1.2, 0, 'pinch'),
      key(1000, -1.2, 0, 'pinch'), key(1150, -1.2, 0, 'open'), key(1500, -1.2, 0, 'open')],
    {also: [{x: 0.15, y: 0.6, size: PALM * 1.2, flip: true}]});
    expect(done).toEqual(['next']);
  });

  it('works at 10 pictures a second too', () => {
    const slow = {every: 3};
    play([key(0, 0, 0, 'open'), key(150, 0, 0, 'pinch'), key(500, 0, 0, 'pinch'), key(1000, -1.3, 0, 'pinch'),
      key(1300, -1.3, 0, 'pinch'), key(1450, -1.3, 0, 'open'), key(2000, -1.3, 0, 'open')], slow);
    expect(done).toEqual(['next']);
  });
});

describe('the tiles', () => {
  const aim = () => { play([key(0, 0, 0, 'open'), key(600, STEP, 0, 'open'), key(800, STEP, 0, 'open')]); };
  const tap = (right: number, up: number) => { play([key(0, right, up, 'open'), key(120, right, up, 'pinch'),
    key(320, right, up, 'pinch'), key(440, right, up, 'open'), key(900, right, up, 'open')]); };
  beforeEach(wake);

  it('one step of the hand is one thing over, whatever is on the screen in between', () => {
    aim();
    expect(stage.focus).toBe('lights');
    play([key(0, STEP, 0, 'open'), key(600, STEP, STEP, 'open'), key(800, STEP, STEP, 'open')]);
    expect(stage.focus).toBe('tasks');
    expect(done).toEqual([]);
  });

  it('does not flicker between two when the hand rests between them', () => {
    play([key(0, 0, 0, 'open'), key(600, STEP / 2, 0, 'open')]);
    const changes = new Set<string>();
    for (let i = 0; i < 90; i++) {
      frame([see({...HOME, x: HOME.x + STEP / 2 * PALM}, 0.004)]);
      changes.add(stage.focus);
    }
    expect(changes.size).toBe(1);
  });

  it('a short pinch opens the one aimed at; a pinch pushed away goes back', () => {
    aim();
    tap(STEP, 0);
    expect(done).toEqual(['open']);
    expect(stage.open).toBe('lights');
    // Towards the screen: the hand only grows.
    play([key(0, STEP, 0, 'open'), key(150, STEP, 0, 'pinch'), key(350, STEP, 0, 'pinch'),
      key(900, STEP, 0, 'pinch', PALM * 1.35), key(1100, STEP, 0, 'pinch', PALM * 1.35),
      key(1250, STEP, 0, 'open', PALM * 1.35), key(1600, STEP, 0, 'open', PALM * 1.35)]);
    expect(done).toEqual(['open', 'back']);
    expect(stage.open).toBeNull();
    expect(stage.focus).toBe('lights');
  });

  it('back works to a side too, and a small push lets the page stay', () => {
    aim();
    tap(STEP, 0);
    play([key(0, STEP, 0, 'open'), key(150, STEP, 0, 'pinch'), key(350, STEP, 0, 'pinch'),
      key(700, STEP + 0.4, 0, 'pinch'), key(900, STEP + 0.4, 0, 'pinch'), key(1050, STEP + 0.4, 0, 'open'),
      key(1400, STEP + 0.4, 0, 'open')]);
    expect(stage.open).toBe('lights');
    play([key(0, STEP, 0, 'open'), key(150, STEP, 0, 'pinch'), key(350, STEP, 0, 'pinch'),
      key(800, STEP + 1.1, 0, 'pinch'), key(1000, STEP + 1.1, 0, 'pinch'), key(1150, STEP + 1.1, 0, 'open'),
      key(1500, STEP + 1.1, 0, 'open')]);
    expect(done).toEqual(['open', 'back']);
  });

  it('a pull on a tile does nothing', () => {
    aim();
    play([key(0, STEP, 0, 'open'), key(150, STEP, 0, 'pinch'), key(350, STEP, 0, 'pinch'), key(800, 0, 0, 'pinch'),
      key(1000, 0, 0, 'pinch'), key(1150, 0, 0, 'open'), key(1500, 0, 0, 'open')]);
    expect(done).toEqual([]);
  });
});

it('a hand that rests open falls asleep, and does not wake by itself before it has moved', () => {
  wake();
  play([key(0, 0, 0, 'open'), key(RULES.restMs + 5000, 0, 0, 'open')], {jitter: 0.001});
  expect(seen).toEqual(['wake', 'sleep']);
  expect(view.waking).toBe(0);
  play([key(0, 0, 0, 'open'), key(300, 0, 0, 'fist'), key(500, 0, 0, 'fist'), key(800, 0, 0, 'open'),
    key(1700, 0, 0, 'open')]);
  expect(seen).toEqual(['wake', 'sleep', 'wake']);
});

it('says how far the waking has come, all the way from nothing', () => {
  const steps: number[] = [];
  for (let i = 0; i < 25; i++) {
    frame([see(HOME)]);
    steps.push(view.waking);
  }
  expect(steps[0]).toBeLessThan(0.1);
  expect(steps.at(-1)).toBe(1);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
  expect(steps.filter(step => step > 0.1 && step < 0.9).length).toBeGreaterThan(6);
});

it('a tired hand puts it to sleep, and a small hand far away is asked closer when it is gone', () => {
  wake();
  play([key(0, 0, 0, 'open'), key(400, 0, -1, 'fist'), key(400 + RULES.slackMs + 300, 0, -1, 'fist')]);
  expect(view.phase).toBe('seen');
  expect(seen).toEqual(['wake', 'sleep']);
  engine.reset();
  play([key(0, 0, 0, 'open', 0.05), key(300, 0, 0, 'open', 0.05)]);
  nothing(RULES.lostMs + 100);
  expect(view.hint).toBe('closer');
});

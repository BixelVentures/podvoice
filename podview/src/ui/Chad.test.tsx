import {act, fireEvent, render} from '@testing-library/react';
import type {ComponentProps} from 'react';
import {frame, frameSteps, MotionGlobalConfig, prefersReducedMotion} from 'motion/react';
import type {FrameData} from 'motion/react';
import {afterEach, expect, it, vi} from 'vitest';
import {useIdleHomeOnBattery} from '../lib/motion/idle-home';
import {Shown} from '../lib/motion/shown';
import {holdStill} from '../lib/motion/still';
import {Chad} from './Chad';

const initialMotion = prefersReducedMotion.current;

afterEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  prefersReducedMotion.current = initialMotion;
  act(() => { useIdleHomeOnBattery.setState(false); });
  if (vi.isFakeTimers()) vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function canvas() {
  const gradient = {addColorStop: vi.fn()};
  // Only his eyes are painted with a gradient (and no eye at all when they are shut).
  const eyes: number[] = [0];
  const ctx = {canvas: {width: 644}, fillStyle: '' as unknown, eyes,
    createLinearGradient: () => gradient, createRadialGradient: () => gradient, beginPath: vi.fn(),
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(() => { eyes.push(0); }), fillRect: vi.fn(),
    translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(), ellipse: vi.fn((_x: number, _y: number, _rx: number, ry: number) => {
      if (ctx.fillStyle === gradient) eyes[eyes.length - 1] = ry;
    }), stroke: vi.fn(), fill: vi.fn(),
    moveTo: vi.fn(), quadraticCurveTo: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  return ctx;
}

type Voice = ComponentProps<typeof Chad>['phase'];

/** Chad on a wall that draws 60 times a second, and what each drawing shows: where his face is, how he leans, how open
 *  his eyes are and where the dots over him stand. */
function wall(first: Voice, size: number) {
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  let now = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const jobs = new Set<(data: FrameData) => void>();
  vi.spyOn(frame, 'update').mockImplementation(job => { jobs.add(job); return job; });
  vi.spyOn(frameSteps.update, 'cancel').mockImplementation(job => { jobs.delete(job); });
  const view = render(<Chad phase={first} size={size} />);
  const drawings = () => ctx.clearRect.mock.calls.length;
  const look = () => {
    const from = ctx.clearRect.mock.invocationCallOrder.at(-1) ?? 0;
    const since = <T,>(mock: {mock: {calls: T[]; invocationCallOrder: number[]}}) =>
      mock.mock.calls.filter((_, i) => (mock.mock.invocationCallOrder[i] ?? 0) > from);
    const face = since(ctx.translate).at(-1) as [number, number];
    const eyes = ctx.eyes.at(-1) ?? 0;
    return {x: face[0], y: face[1], lean: 180 * Number(since(ctx.rotate).at(-1)?.[0]), eyes};
  };
  const steps: {x: number; y: number; lean: number; eyes: number}[] = [];
  const tick = (ms = 16.7) => {
    now += ms;
    const before = drawings();
    for (const job of [...jobs]) job({timestamp: now, delta: ms, isProcessing: true});
    if (drawings() > before) steps.push(look());
  };
  return {
    look, steps, tick, ctx, jobs,
    run(ms: number) { for (const end = now + ms; now < end;) tick(); },
    turn(phase: Voice, level = 0) {
      steps.length = 0;
      steps.push(look());
      view.rerender(<Chad phase={phase} size={size} level={level} />);
      steps.push(look());
    },
    /** The furthest any part of him went from one drawing to the next (his own units; 500 is the whole picture). */
    leap: () => Math.max(...steps.slice(1).flatMap((step, i) => {
      const last = steps[i] ?? step;
      return [Math.abs(step.x - last.x), Math.abs(step.y - last.y), Math.abs(step.lean - last.lean)];
    })),
    view,
  };
}

it('shares a decorative face across states, with a sparser dot field at topbar size', () => {
  const ctx = canvas();
  const view = render(<Chad phase="ready" size={52} className="shrink-0" />);
  const face = view.container.querySelector('canvas');
  expect(face?.getAttribute('aria-hidden')).toBe('true');
  expect(face?.classList.contains('shrink-0')).toBe(true);
  expect(face?.style.width).toBe('52px');
  expect(view.queryByRole('button')).toBeNull();
  const dots = ctx.ellipse.mock.calls.length;
  expect(dots).toBeGreaterThan(100);
  ctx.ellipse.mockClear();
  view.rerender(<Chad phase="listening" size={322} />);
  expect(view.container.querySelector('canvas')).toBe(face);
  expect(face?.style.height).toBe('322px');
  expect(ctx.ellipse.mock.calls.length).toBeGreaterThan(3 * dots);
  expect(ctx.save.mock.calls.length).toBe(ctx.restore.mock.calls.length);
});

it('stops on hide, resumes once and detaches the Motion callback when the screen leaves', () => {
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  const update = vi.spyOn(frame, 'update');
  const cancel = vi.spyOn(frameSteps.update, 'cancel');
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const scene = (shown: boolean) => <Shown value={shown}><Chad phase="ready" size={322} /></Shown>;
  const view = render(scene(false));
  expect(ctx.clearRect).not.toHaveBeenCalled();
  view.rerender(scene(true));
  expect(update).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  expect(cancel).toHaveBeenCalledWith(update.mock.calls[0]?.[0]);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  fireEvent(window, new Event('pageshow'));
  expect(update).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(cancel).toHaveBeenCalledWith(update.mock.calls[1]?.[0]);
  fireEvent(document, new Event('visibilitychange'));
  expect(update).toHaveBeenCalledTimes(2);
});

it('continues the current idle gesture after an app switch without repainting the initial pose', () => {
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
  const update = vi.spyOn(frame, 'update');
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  render(<Chad phase="ready" size={322} />);
  const step = update.mock.calls[0]?.[0];
  const tilt = () => Number(ctx.rotate.mock.calls.at(-1)?.[0]);
  const start = tilt();
  for (let at = 1016; at <= 2200; at += 16) step?.({timestamp: at, delta: 16, isProcessing: true});
  const leaning = tilt();
  const drawn = ctx.clearRect.mock.calls.length;
  expect(leaning - start).toBeGreaterThan(.05);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  fireEvent(window, new Event('pagehide'));
  now.mockReturnValue(64_000);
  hidden.mockReturnValue(false);
  fireEvent(window, new Event('pageshow'));
  fireEvent(document, new Event('visibilitychange'));
  expect(tilt()).toBe(leaning);
  expect(ctx.clearRect).toHaveBeenCalledTimes(drawn);
  expect(update).toHaveBeenCalledTimes(2);
  update.mock.calls[1]?.[0]({timestamp: 64_033, delta: 16, isProcessing: true});
  expect(ctx.clearRect).toHaveBeenCalledTimes(drawn + 1);
  expect(Math.abs(tilt() - leaning)).toBeLessThan(.015);
});

it('does not resume a listening gesture if the conversation ended while hidden', () => {
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const view = render(<Chad phase="listening" size={322} />);
  expect(ctx.rotate.mock.calls.at(-1)?.[0]).toBeLessThan(0);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  view.rerender(<Chad phase="ready" size={322} />);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  expect(ctx.rotate.mock.calls.at(-1)?.[0]).toBe(0);
});

it('preserves a still face across app switches but paints a phase change on return', () => {
  const ctx = canvas();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const view = render(<Chad phase="ready" size={322} />);
  fireEvent(window, new Event('pagehide'));
  fireEvent(window, new Event('pageshow'));
  expect(ctx.clearRect).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  view.rerender(<Chad phase="error" size={322} />);
  expect(ctx.clearRect).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  expect(ctx.clearRect).toHaveBeenCalledTimes(2);
});

it('paints each phase once with reduced motion, without chasing live levels', () => {
  MotionGlobalConfig.skipAnimations = false;
  prefersReducedMotion.current = true;
  const ctx = canvas();
  const update = vi.spyOn(frame, 'update');
  const view = render(<Chad phase="ready" size={322} />);
  for (const phase of ['starting', 'listening', 'thinking', 'speaking', 'interrupted', 'error'] as const) {
    view.rerender(<Chad phase={phase} size={322} level={0} />);
    view.rerender(<Chad phase={phase} size={322} level={1} />);
  }
  expect(ctx.clearRect).toHaveBeenCalledTimes(7);
  expect(update).not.toHaveBeenCalled();
});

it('opens the mouth only for measured output, without restarting Motion per sample', () => {
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  const update = vi.spyOn(frame, 'update');
  const view = render(<Chad phase="speaking" size={52} />);
  const step = update.mock.calls[0]?.[0];
  const opening = () => {
    const curves = ctx.quadraticCurveTo.mock.calls;
    return Number(curves.at(-1)?.[1]) - Number(curves.at(-2)?.[1]);
  };
  expect(opening()).toBe(0);
  let now = performance.now();
  const wait = (ms: number) => {
    for (const end = now + ms; now < end;) step?.({timestamp: now += 16, delta: 16, isProcessing: true});
  };
  wait(240);
  expect(opening()).toBe(0);
  view.rerender(<Chad phase="speaking" size={52} level={1} />);
  wait(300);
  expect(opening()).toBeGreaterThan(30);
  view.rerender(<Chad phase="speaking" size={52} level={Number.NaN} />);
  wait(460);
  expect(opening()).toBeLessThan(1);
  expect(update).toHaveBeenCalledTimes(1);
});

it('uncovers the existing frame after Ro without redrawing the dots or resetting the gesture', () => {
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  const update = vi.spyOn(frame, 'update');
  const scene = (shown: boolean, phase: 'ready' | 'listening' = 'ready') =>
    <Shown value={shown}><Chad phase={phase} size={322} /></Shown>;
  const view = render(scene(true));
  const dots = ctx.ellipse.mock.calls.length;
  view.rerender(scene(false));
  fireEvent(window, new Event('pageshow'));
  expect(update).toHaveBeenCalledTimes(1);
  view.rerender(scene(true));
  expect(ctx.ellipse).toHaveBeenCalledTimes(dots);
  expect(update).toHaveBeenCalledTimes(2);
  view.rerender(scene(false, 'listening'));
  expect(ctx.clearRect).toHaveBeenCalledTimes(1);
  view.rerender(scene(true, 'listening'));
  expect(ctx.clearRect).toHaveBeenCalledTimes(2);
  expect(ctx.rotate.mock.calls.at(-1)?.[0]).toBeLessThan(0);
});

it('sleeps between idle redraws on battery and resumes the same pose immediately on interaction', () => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  const update = vi.spyOn(frame, 'update').mockImplementation(callback => callback);
  const cancel = vi.spyOn(frameSteps.update, 'cancel');
  render(<Chad phase="ready" size={322} />);
  const step = () => update.mock.calls.at(-1)?.[0]({timestamp: performance.now(), delta: 16, isProcessing: true});
  for (let frames = 0; frames < 75; frames++) {
    vi.advanceTimersByTime(16);
    step();
  }
  const drawn = ctx.clearRect.mock.calls.length;
  const tilt = () => Number(ctx.rotate.mock.calls.at(-1)?.[0]);
  const lean = tilt();
  expect(lean).toBeGreaterThan(.05);
  const dots = ctx.ellipse.mock.calls.length;
  act(() => { useIdleHomeOnBattery.setState(true); });
  expect(cancel).toHaveBeenCalledWith(update.mock.calls[0]?.[0]);
  step(); // The previous frame may still be in progress.
  expect(ctx.ellipse.mock.calls.length).toBe(dots);
  vi.advanceTimersByTime(50);
  expect(update).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(40);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls.at(-1)?.[1]).toBeFalsy();
  step();
  expect(ctx.ellipse.mock.calls.length).toBeGreaterThan(dots + 800);
  expect(Math.abs(tilt() - lean)).toBeLessThan(.02);
  act(() => { useIdleHomeOnBattery.setState(false); });
  expect(update).toHaveBeenCalledTimes(3);
  expect(update.mock.calls.at(-1)?.[1]).toBe(true);
  vi.advanceTimersByTime(34);
  step();
  expect(ctx.clearRect).toHaveBeenCalledTimes(drawn + 2);
  vi.advanceTimersByTime(200);
  expect(update).toHaveBeenCalledTimes(3);
});

it('cancels the quiet delay on hide and never throttles an active conversation', () => {
  vi.useFakeTimers();
  MotionGlobalConfig.skipAnimations = false;
  useIdleHomeOnBattery.setState(true);
  const ctx = canvas();
  const update = vi.spyOn(frame, 'update').mockImplementation(callback => callback);
  const view = render(<Chad phase="ready" size={322} />);
  fireEvent(window, new Event('pagehide'));
  vi.advanceTimersByTime(1000);
  expect(update).not.toHaveBeenCalled();
  fireEvent(window, new Event('pageshow'));
  view.rerender(<Chad phase="listening" size={322} level={1} />);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0]?.[1]).toBe(true);
  vi.advanceTimersByTime(16);
  update.mock.calls[0]?.[0]({timestamp: performance.now(), delta: 16, isProcessing: true});
  expect(ctx.clearRect).toHaveBeenCalledTimes(3);
  view.rerender(<Chad phase="ready" size={322} />);
  view.unmount();
  vi.advanceTimersByTime(1000);
  expect(update).toHaveBeenCalledTimes(1);
});

it('holds its resting pose while a screen moves, and goes on from there', () => {
  MotionGlobalConfig.skipAnimations = false;
  const ctx = canvas();
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  const update = vi.spyOn(frame, 'update');
  render(<Chad phase="ready" size={322} />);
  const step = (timestamp: number) => { update.mock.calls[0]?.[0]({timestamp, delta: 16, isProcessing: true}); };
  step(1040);
  const drawn = ctx.clearRect.mock.calls.length;
  const tilt = Number(ctx.rotate.mock.calls.at(-1)?.[0]);
  const release = holdStill();
  for (let at = 1056; at < 1500; at += 16) step(at);
  expect(ctx.clearRect).toHaveBeenCalledTimes(drawn);
  release();
  step(1520);
  expect(ctx.clearRect).toHaveBeenCalledTimes(drawn + 1);
  expect(Math.abs(Number(ctx.rotate.mock.calls.at(-1)?.[0]) - tilt)).toBeLessThan(.02);
});

// The tap on Chad, and everything after it. One frame of the wall is 16.7 ms; a turn of his head takes a third of a second.
it.each([322, 52])('never jumps from one voice state to the next (%i px)', size => {
  const him = wall('ready', size);
  him.run(900);
  for (const phase of ['starting', 'listening', 'thinking', 'speaking', 'listening', 'followup', 'thinking', 'ready',
    'starting', 'error', 'ready'] as const) {
    him.turn(phase, .5);
    him.run(700);
    expect(him.leap(), phase).toBeLessThan(11);
  }
});

it('goes on from where he was when the page stood still while the microphone opened', () => {
  for (const stall of [120, 400, 800]) {
    const him = wall('ready', 322);
    him.run(900);
    him.turn('starting');
    him.tick(stall);
    const first = him.steps.at(-1);
    expect(Math.abs((first?.lean ?? 0) - (him.steps[0]?.lean ?? 0)), `${String(stall)} ms`).toBeLessThan(6);
    him.run(700);
    expect(him.leap()).toBeLessThan(6);
    expect(him.look().lean).toBeLessThan(-10);
    him.view.unmount();
    vi.restoreAllMocks();
  }
});

it('opens his eyes gently when the tap meets him in the middle of a blink', () => {
  const him = wall('ready', 322);
  while (him.look().eyes > 0) him.tick();
  him.turn('starting');
  him.run(400);
  const open = him.steps.map(step => step.eyes);
  expect(open[1]).toBe(0);
  expect(open.at(-1)).toBeGreaterThan(12);
  for (const [i, height] of open.entries()) if (i) expect(height - (open[i - 1] ?? 0)).toBeLessThan(6);
});

it('arrives in his panel with the expression he had in the bar, and turns from it', () => {
  const bar = wall('ready', 52);
  const rest = bar.look();
  bar.view.unmount();
  vi.restoreAllMocks();
  const him = wall('starting', 322);
  const first = him.look();
  expect(first.x).toBeCloseTo(rest.x);
  expect(first.y).toBeCloseTo(rest.y);
  expect(first.lean).toBeCloseTo(rest.lean);
  him.steps.push(first);
  him.run(600);
  expect(him.leap()).toBeLessThan(3);
  expect(him.look().lean).toBeLessThan(-10);
});

it('stands still in the bar again once he has settled there', () => {
  const him = wall('ready', 52);
  const rest = him.look();
  expect(him.jobs.size).toBe(0);
  him.turn('starting');
  him.run(500);
  him.turn('ready');
  expect(him.jobs.size).toBe(1);
  him.run(900);
  expect(him.jobs.size).toBe(0);
  expect(him.look()).toEqual(rest);
});

it('keeps the beat of the dots over him when Chad turns to thinking and back', () => {
  const him = wall('starting', 322);
  him.run(700);
  const dots = () => him.ctx.ellipse.mock.calls.slice(-20).filter(([x, y]) => y > 60 && y < 75 && x >= 222 && x <= 278)
    .map(([, y]) => y);
  const before = dots();
  him.turn('listening');
  him.tick();
  const after = dots();
  expect(before).toHaveLength(3);
  for (const [i, y] of after.entries()) expect(Math.abs(y - (before[i] ?? 0))).toBeLessThan(1);
});

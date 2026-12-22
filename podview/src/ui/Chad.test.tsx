import {act, fireEvent, render} from '@testing-library/react';
import {frame, frameSteps, MotionGlobalConfig, prefersReducedMotion} from 'motion/react';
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
  const ctx = {canvas: {width: 644},
    createLinearGradient: () => gradient, createRadialGradient: () => gradient, beginPath: vi.fn(),
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(),
    translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(), ellipse: vi.fn(), stroke: vi.fn(), fill: vi.fn(),
    moveTo: vi.fn(), quadraticCurveTo: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  return ctx;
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
  step?.({timestamp: 2000, delta: 16, isProcessing: true});
  const leaning = tilt();
  expect(leaning - start).toBeGreaterThan(.05);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  fireEvent(window, new Event('pagehide'));
  now.mockReturnValue(64_000);
  hidden.mockReturnValue(false);
  fireEvent(window, new Event('pageshow'));
  fireEvent(document, new Event('visibilitychange'));
  expect(tilt()).toBe(leaning);
  expect(ctx.clearRect).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenCalledTimes(2);
  update.mock.calls[1]?.[0]({timestamp: 64_033, delta: 16, isProcessing: true});
  expect(ctx.clearRect).toHaveBeenCalledTimes(3);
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
  const now = performance.now();
  step?.({timestamp: now + 240, delta: 16, isProcessing: true});
  expect(opening()).toBe(0);
  view.rerender(<Chad phase="speaking" size={52} level={1} />);
  step?.({timestamp: now + 540, delta: 16, isProcessing: true});
  expect(opening()).toBeGreaterThan(30);
  view.rerender(<Chad phase="speaking" size={52} level={Number.NaN} />);
  step?.({timestamp: now + 1000, delta: 16, isProcessing: true});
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
  vi.advanceTimersByTime(1000);
  step();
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
  expect(ctx.clearRect).toHaveBeenCalledTimes(4);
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

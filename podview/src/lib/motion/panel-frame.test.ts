import {expect, it, vi} from 'vitest';
import {requestMotionFrame, resumeMotionFrame} from './panel-frame';

it('replaces a lost Motion frame once and preserves the next batch even if WebKit delivers the old one', () => {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => frames.push(cb));
  const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
  const next = vi.fn();
  const batch = vi.fn(() => requestMotionFrame(next));
  resumeMotionFrame();
  expect(frames).toHaveLength(0);
  requestMotionFrame(batch);
  resumeMotionFrame();
  resumeMotionFrame();
  expect(cancel.mock.calls).toEqual([[1], [2]]);
  frames[0]?.(1);
  expect(batch).not.toHaveBeenCalled();
  frames[2]?.(2);
  frames[1]?.(3);
  frames[3]?.(4);
  expect(batch).toHaveBeenCalledExactlyOnceWith(2);
  expect(next).toHaveBeenCalledExactlyOnceWith(4);
  resumeMotionFrame();
  expect(frames).toHaveLength(4);
});

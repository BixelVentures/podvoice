import {expect, it, vi} from 'vitest';
import {recordFault} from './faults';
import {observeInteraction} from './interaction';
vi.mock('./faults', () => ({recordFault: vi.fn()}));

it('keeps Ro distinct, counts navigations, ignores ordinary taps and flags a long frame', () => {
  const input = {from: 'home', to: 'home', kind: 'ro-close', maxFrameMs: 74.4, over50: 1, frames: 18};
  observeInteraction(input);
  observeInteraction({...input, kind: 'tap'});
  observeInteraction({...input, kind: 'push', to: 'find', maxFrameMs: 24, over50: 0});
  expect(vi.mocked(recordFault).mock.calls).toEqual([
    ['ro_close', 'slow', 74, 'home'], ['navigation', 'ok', 24, 'find'],
  ]);
});

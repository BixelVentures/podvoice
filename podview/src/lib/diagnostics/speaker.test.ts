import {act, renderHook} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {useNav} from '../../panel/nav';
import {recordFault} from './faults';
import {useSpeakerFault} from './speaker';

vi.mock('./faults', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(), recordFault: vi.fn(),
}));
afterEach(() => { vi.useRealTimers(); });
it('counts a visible blocked catalogue once, not prewarm or normal discovery', () => {
  vi.useFakeTimers();
  const view = renderHook((ready: boolean) => { useSpeakerFault(ready, false); }, {initialProps: false});
  act(() => { vi.advanceTimersByTime(12000); useNav.getState().push('find'); });
  act(() => { vi.advanceTimersByTime(7900); });
  expect(recordFault).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(16100); });
  view.rerender(true);
  expect(vi.mocked(recordFault).mock.calls).toEqual([['speaker', 'timeout', 8000], ['speaker', 'recovered', 24000]]);
});

// The page's warm-up (prefetch.tsx): nothing before HA is linked, then one step at a time at an idle moment, and never
// while PREFETCH_PARALLEL reads are in flight (the wall iPad's freeze, 30 Nov: every page's reads at once).
import {QueryClientProvider, useQuery} from '@tanstack/react-query';
import {act, render} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createQueryClient} from '../lib/query/client';
import {PREFETCH_PARALLEL, PREFETCH_TIMING, Staggered} from './prefetch';

describe('the staggered warm-up', () => {
  const mounted: string[] = [];
  const answers = new Map<string, () => void>();
  const step = (name: string) => function Step() {
    mounted.push(name);
    useQuery({queryKey: ['warm', name], queryFn: () => new Promise<string>(resolve => {
      answers.set(name, () => {
        resolve(name);
      });
    })});
    return null;
  };
  const steps = ['a', 'b', 'c', 'd'].map(step);
  const unique = () => [...new Set(mounted)];

  beforeEach(() => {
    vi.useFakeTimers();
    PREFETCH_TIMING.stagger = true;
    mounted.length = 0;
    answers.clear();
  });
  afterEach(() => {
    PREFETCH_TIMING.stagger = false;
    vi.useRealTimers();
  });

  it('waits for HA, then mounts one step at a time, never with too many reads in flight', async () => {
    const client = createQueryClient();
    const view = (ready: boolean) => (
      <QueryClientProvider client={client}><Staggered steps={steps} ready={ready} /></QueryClientProvider>
    );
    const {rerender} = render(view(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(unique()).toEqual([]);
    rerender(view(true));
    // Hjem's own reads go first.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREFETCH_TIMING.firstMs - 100);
    });
    expect(unique()).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREFETCH_TIMING.idleTimeoutMs + 200);
    });
    expect(unique().length).toBeGreaterThan(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    // None answered: no more than PREFETCH_PARALLEL reads are ever in flight.
    expect(unique()).toHaveLength(PREFETCH_PARALLEL);
    expect(client.isFetching()).toBe(PREFETCH_PARALLEL);
    await act(async () => {
      answers.get('a')?.();
      await vi.advanceTimersByTimeAsync(PREFETCH_TIMING.retryMs + PREFETCH_TIMING.idleTimeoutMs);
    });
    expect(unique()).toEqual(['a', 'b', 'c']);
    await act(async () => {
      for (const answer of answers.values()) answer();
      await vi.advanceTimersByTimeAsync(10_000);
      for (const answer of answers.values()) answer();
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(unique()).toEqual(['a', 'b', 'c', 'd']);
  });
});

// The page's warm-up reads, staggered. Hjem paints first with only its own data; the reads other pages keep warm
// (Robot's cleaning state, the player's queue, Svar, Ro's album, Find musik's shelves) follow one at a time once Home
// Assistant is linked and the page is idle: each step waits for an idle moment (requestIdleCallback, at most
// `idleTimeoutMs`) and for fewer than PREFETCH_PARALLEL reads in flight. A wall iPad's cold start is then one screen's
// work, never every page's reads at once (the wall's freeze, 30 Nov).
import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';
import type {ComponentType} from 'react';

export const PREFETCH_PARALLEL = 2;
// Tests turn the stagger off (src/test/setup.ts): every step mounts with the shell, as before the stagger; the stagger
// itself has its own test (prefetch.test.tsx).
export const PREFETCH_TIMING = {
  stagger: true,
  // After the link is up: Hjem's own reads go first.
  firstMs: 1500,
  // The longest a step waits for an idle moment.
  idleTimeoutMs: 2000,
  // A step that found too many reads in flight looks again after this.
  retryMs: 300,
};

type Cancel = () => void;

/** `run` at the next idle moment (at most `timeout` ms away); a browser without requestIdleCallback uses a timer. */
export function whenIdle(run: () => void, timeout: number, win: Window = window): Cancel {
  if (typeof win.requestIdleCallback === 'function' && timeout > 0) {
    const id = win.requestIdleCallback(run, {timeout});
    return () => {
      win.cancelIdleCallback(id);
    };
  }
  const id = win.setTimeout(run, Math.min(timeout, 50));
  return () => {
    win.clearTimeout(id);
  };
}

/** Mounts `steps` one by one, each at an idle moment with fewer than PREFETCH_PARALLEL reads in flight. */
export function Staggered({steps, ready}: {steps: readonly ComponentType[]; ready: boolean}) {
  const client = useQueryClient();
  const [count, setCount] = useState(() => (PREFETCH_TIMING.stagger ? 0 : steps.length));
  useEffect(() => {
    if (!ready || count >= steps.length) return;
    let cancel: Cancel = () => undefined;
    let stopped = false;
    const attempt = () => {
      cancel = whenIdle(() => {
        if (stopped) return;
        if (client.isFetching() >= PREFETCH_PARALLEL) {
          const handle = setTimeout(attempt, PREFETCH_TIMING.retryMs);
          cancel = () => {
            clearTimeout(handle);
          };
          return;
        }
        setCount(value => value + 1);
      }, PREFETCH_TIMING.idleTimeoutMs);
    };
    const handle = setTimeout(attempt, count === 0 ? PREFETCH_TIMING.firstMs : 0);
    cancel = () => {
      clearTimeout(handle);
    };
    return () => {
      stopped = true;
      cancel();
    };
  }, [client, ready, count, steps.length]);
  return steps.slice(0, count).map((Step, index) => <Step key={index} />);
}

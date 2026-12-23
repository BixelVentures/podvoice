// Code that is its own chunk, loaded ahead of its first use by the page (screen-chunks.ts) or when something from it is
// first built. Once loaded it renders at once, with no Suspense fallback. A chunk that failed to load (HA busy, a short
// drop) is asked for a few times with a growing pause; then the screen's own boundary says so and offers »Prøv igen«
// (boundary.tsx), and the next build of a screen asks again.
import {createElement, use} from 'react';
import type {ComponentType} from 'react';

export interface LazyCode<Code> {
  preload: () => Promise<Code>;
  /** One component of the chunk. */
  part: <Props extends object>(pick: (code: Code) => ComponentType<Props>) => ComponentType<Props>;
  /** The last load failed for good, and nothing has brought the code since. */
  missing: () => boolean;
  loaded: () => boolean;
}

// The pauses between the asks of one load.
export const CHUNK_PAUSES_MS = [400, 1200];
// A failed load is the answer for this long: React renders a failed screen again at once, and that must not ask Home
// Assistant again. Shorter than the boundary's own first pause (screenRetryDelay).
export const CHUNK_FAILED_MS = 1000;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** `load` gets the number of asks before this one: a browser may remember a failed import for its URL. */
export function lazyCode<Code>(load: (attempt: number) => Promise<Code>, onMissing: () => void = () => undefined):
  LazyCode<Code> {
  let loaded: Code | null = null;
  let pending: Promise<Code> | null = null;
  let failedAt: number | null = null;
  let attempt = 0;
  const ask = () => load(attempt++);
  const loadPatiently = async () => {
    for (const ms of CHUNK_PAUSES_MS) {
      try {
        return await ask();
      } catch {
        await pause(ms);
      }
    }
    return ask();
  };
  const preload = () => {
    if (failedAt !== null && Date.now() - failedAt >= CHUNK_FAILED_MS) {
      failedAt = null;
      pending = null;
    }
    pending ??= loadPatiently().then(code => {
      loaded = code;
      return code;
    }, (error: unknown) => {
      failedAt = Date.now();
      onMissing();
      throw error;
    });
    return pending;
  };
  return {
    preload,
    part: <Props extends object>(pick: (code: Code) => ComponentType<Props>) => function Part(props: Props) {
      return createElement(pick(loaded ?? use(preload())), props);
    },
    missing: () => failedAt !== null && !loaded,
    loaded: () => loaded !== null,
  };
}

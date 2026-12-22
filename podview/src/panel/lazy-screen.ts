// A screen whose code is its own chunk, loaded when it is first built (its tile's prewarm or its push) or ahead of
// that by the page's warm-up (prefetch.tsx). Once loaded it renders at once, with no Suspense fallback. A chunk that
// failed to load (HA busy, a short drop) is asked for a few times with a growing pause; then the screen's own boundary
// says so and offers »Prøv igen« (boundary.tsx), and the next build of the screen asks again.
import {createElement, use} from 'react';
import type {ComponentType} from 'react';

export interface LazyScreen {
  Screen: ComponentType;
  preload: () => Promise<ComponentType>;
}

// The pauses between the asks of one load.
export const CHUNK_PAUSES_MS = [400, 1200];
// A failed load is the answer for this long: React renders a failed screen again at once, and that must not ask Home
// Assistant again. Shorter than the boundary's own first pause (screenRetryDelay).
export const CHUNK_FAILED_MS = 1000;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function loadPatiently(load: () => Promise<ComponentType>): Promise<ComponentType> {
  for (const ms of CHUNK_PAUSES_MS) {
    try {
      return await load();
    } catch {
      await pause(ms);
    }
  }
  return load();
}

export function lazyScreen(load: () => Promise<ComponentType>): LazyScreen {
  let loaded: ComponentType | null = null;
  let pending: Promise<ComponentType> | null = null;
  let failedAt: number | null = null;
  const preload = () => {
    if (failedAt !== null && Date.now() - failedAt >= CHUNK_FAILED_MS) {
      failedAt = null;
      pending = null;
    }
    pending ??= loadPatiently(load).then(component => {
      loaded = component;
      return component;
    }, (error: unknown) => {
      failedAt = Date.now();
      throw error;
    });
    return pending;
  };
  function Screen() {
    return createElement(loaded ?? use(preload()));
  }
  return {Screen, preload};
}

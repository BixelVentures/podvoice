// A screen whose code is its own chunk, loaded when it is first built (its tile's prewarm or its push) or ahead of
// that by the page's warm-up (prefetch.tsx). Once loaded it renders at once, with no Suspense fallback; a chunk that
// failed to load (HA busy) is fetched again the next time the screen is built.
import {createElement, use} from 'react';
import type {ComponentType} from 'react';

export interface LazyScreen {
  Screen: ComponentType;
  preload: () => Promise<ComponentType>;
}

export function lazyScreen(load: () => Promise<ComponentType>): LazyScreen {
  let loaded: ComponentType | null = null;
  let pending: Promise<ComponentType> | null = null;
  const preload = () => {
    pending ??= load().then(component => {
      loaded = component;
      return component;
    }, (error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
  function Screen() {
    return createElement(loaded ?? use(preload()));
  }
  return {Screen, preload};
}

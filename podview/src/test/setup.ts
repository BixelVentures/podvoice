import {cleanup} from '@testing-library/react';
import {MotionGlobalConfig} from 'motion/react';
import {afterEach, beforeAll} from 'vitest';
import {LINK_GRACE} from '../lib/ha/transport';
import {PREFETCH_TIMING} from '../panel/prefetch';
import {preloadScreens} from '../panel/screen-chunks';
import {HANDOVER} from '../panel/screens/Music';
import {queryClient} from '../lib/query/client';
import {DOUBLE_TAP} from '../ui/double-tap';

// A dropped link shows at once in tests; the 2 s grace has its own test (lib/ha/transport.test.ts).
LINK_GRACE.ms = 0;
// A speaker that stops shows as stopped at once in tests; the source hand-over's hold has its own test
// (panel/screens/music.test.tsx).
HANDOVER.ms = 0;
// Tests press faster than fingers; the double tap has its own tests (panel/screens/queue-menu.test.tsx).
DOUBLE_TAP.ms = 0;
// The page's warm-up reads all start with the shell in tests; their order and pace are panel/prefetch.test.tsx's.
PREFETCH_TIMING.stagger = false;
// The screens in their own chunks (panel/screen-chunks.ts) are loaded before a test starts, as the warm-up loads them
// on the wall before anyone opens them.
beforeAll(async () => {
  await preloadScreens();
});

afterEach(() => {
  cleanup();
  // Every test starts from an empty cache.
  queryClient.clear();
});

// React's act() is how tests flush renders the cache causes.
(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom rejects every cancelled animation's `finished` promise even when nobody awaits it (a browser only rejects
// a promise someone asked for). motion/react cancels superseded animations, so mark them handled here.
// Node-environment tests (// @vitest-environment node) have no DOM to patch.
if (typeof Element !== 'undefined') {
  const {animate} = Element.prototype as {animate: (this: Element, ...args: Parameters<Element['animate']>) => Animation};
  Element.prototype.animate = function (...args: Parameters<Element['animate']>) {
    const animation = animate.apply(this, args);
    animation.finished.catch(() => undefined);
    return animation;
  };
}

// happy-dom has no CSSTransition; React Aria's overlays ask whether a running animation is one.
if (typeof window !== 'undefined' && !('CSSTransition' in globalThis)) {
  (globalThis as {CSSTransition?: unknown}).CSSTransition = class CSSTransition extends Event {};
}

// happy-dom never advances motion/react's JavaScript animations of an element (springs on x, scale, layout): they
// would never finish, and an exit would never leave. Tests see every animation's end state at once (as WebKit does
// once it settles); the motion itself is proven in WebKit (tests/browser/ha_panel_actual_e2e.cjs).
MotionGlobalConfig.skipAnimations = true;

// The screen stack (docs/MOTION.md §1, P1). Each mounted screen is a layer with one motion value, `p`: how much it
// is shown (1 shown, 0 not). A change of screen springs the two layers it concerns to their new `p` on the same
// spring at the same moment (nav, quick for the music widget). A tap mid-flight retargets both from their
// current positions and velocities. Push and back are the same motion reversed. Every look (opacity, scale, the growing
// surface) is a function of `p`, written straight to the DOM: nothing re-renders per frame.
//
// Two ways to change screens:
// - »The widget grows« (a Hjem widget opens its screen, like iOS opening an app from its icon): a surface in the
//   widget's tint starts on the widget's exact rect and grows to the screen's area (the 736 column, or all 1132 for
//   a screen without the player). A copy of the widget rides the surface's corner and fades out in the first 40 %;
//   the screen fades in over the surface (with an 8 px settle) in the last 40 %; the rest of Hjem recedes to .1 and
//   .98. Back is the reverse, into the widget's rect as it is then.
// - »The photo flies« (a recipe's card opens the recipe): the screens cross-fade as below, and the card's photo grows
//   into the photo at the top of the page over them; back is the reverse (photo-flight.ts).
// - Everything else (Find musik from the player, Svar, a list row, Tilbage from a screen that did not grow) is a
//   plain cross-fade of the screen above. The mini player opens the queue on the player column’s fade.
// Nothing ever passes over the player column: each screen is clipped to its area, and a screen with the player
// keeps to its 736 column.
//
// Back is the topbar's »Tilbage«; there is no swipe back. Reduced motion: a short cross-fade (TRANSITION.reduced).
//
// A push normally waits for two frames of prewarm (while the finger is down, data-opens): the screen's
// first frame and the surface are laid out and painted while nothing moves yet. A back starts at once. A screen that
// is not shown is `inert`: out of the tab order and the accessibility tree.
import {animate, motion, MotionGlobalConfig, useMotionValue, useReducedMotion} from 'motion/react';
import type {MotionValue} from 'motion/react';
import type {ReactNode} from 'react';
import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {create} from 'zustand';
import {holdMeter} from '../lib/diagnostics/frame-meter';
import {resumeMotionFrame} from '../lib/motion/panel-frame';
import {holdStill} from '../lib/motion/still';
import {Shown, useShown} from '../lib/motion/shown';
import {EASE, TRANSITION} from '../lib/motion/tokens';
import {cx, SCROLL_GUTTER, ScrollFades, scrollClasses, useScrollEdges} from '../ui';
import {onPanelInterrupt} from './interrupt';
import {currentScreen, useNav} from './nav';
import type {NavState, ScreenId} from './nav';
import {codeOnItsWay} from './screen-chunks';
import {flyPhoto} from './photo-flight';
import type {Flight} from './photo-flight';

// The route the shell around the stack shows (its title and keys, the player column). It follows nav at once, except
// for a push whose screen is still being built: that waits with the screens until they move, so the title, the player
// and the screen are one motion (the player's place used to stand empty for up to 180 ms before anything moved).
export const useOnStage = create<NavState>(() => useNav.getState());
let holds: ((state: NavState) => boolean) | null = null;
const stage = () => {
  if (useOnStage.getState() !== useNav.getState()) useOnStage.setState(useNav.getState(), true);
};
useNav.subscribe(state => {
  if (!holds?.(state)) stage();
});

// The stack's width in stage px: the whole content width (Shell.tsx). A screen with the player keeps to the 736
// column; one without it (Opskrifter) has all 1132.
export const WIDTH = 1132;
export const COLUMN = 736;
// The scroll indicator's own lane right of the content (owner, 29 Nov): a screen's scroller is this much wider than
// its content, so the indicator runs in the gap beside the column and never over a card.
export const GUTTER = SCROLL_GUTTER;
// A screen out of sight is drawn at opacity .001, never 0: WebKit keeps the pixels of a layer it still draws, so
// showing it again repaints nothing.
export const WAITING = 0.001;
// The growing widget: its copy fades out over the first 55 % of the way while the screen fades in from 45 %, so the
// card always carries content (no blank plate mid-flight, as iOS never shows one); the screen starts late enough that
// it barely ghosts over the receding Hjem.
export const CONTENT_OUT = 0.55;
export const SCREEN_IN = 0.45;
const SETTLE = 8;
// Hjem behind a widget that grows: the other widgets recede to .1 and .98.
export const RECEDE_OPACITY = 0.1;
export const RECEDE_SCALE = 0.98;
// The spring rests when `p` is within .05 % of its target and still: the last step it takes to land is under a
// third of a pixel of the surface (owner, 30 Nov: no move may end in a visible step).
const REST = {restDelta: 0.0005, restSpeed: 0.02};
// The longest a screen's first frame waits for its pictures to be decoded.
const DECODE_MS = 150;
// A screen opened in the first moments, before its code is here (screen-chunks.ts), waits this long for it.
const CODE_MS = 1600;

// center: shown. under: the screen a back reveals. below: deeper in the stack. after: not in the stack (left by a
// back, or built ahead of its push).
export type Role = 'center' | 'under' | 'below' | 'after';
type Place = 'center' | 'before' | 'after';

// Hit-testable: the shown screen, once it is drawn at least half (MOTION.md: no invisible layer takes a tap).
export const HIT_OPACITY = 0.5;
export const hits = (role: Role, opacity: number): 'auto' | 'none' =>
  role === 'center' && opacity >= HIT_OPACITY ? 'auto' : 'none';

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export interface Look {
  opacity: number;
  y: number;
  scale: number;
}

// How a layer looks at `p` (0 not shown, 1 shown), as the upper or the lower screen of a move, when the move is a
// widget growing (`grow`) or a cross-fade.
export function look(p: number, upper: boolean, grow: boolean, reduced: boolean): Look {
  if (p <= REST.restDelta) return {opacity: WAITING, y: 0, scale: 1};
  if (reduced || !grow) return {opacity: upper ? p : 1, y: 0, scale: 1};
  if (upper) {
    const q = clamp((p - SCREEN_IN) / (1 - SCREEN_IN));
    return {opacity: Math.max(WAITING, q), y: (1 - q) * SETTLE, scale: 1};
  }
  // Hjem recedes early and returns late (its opacity on p²), so the surface is the focus while it moves.
  return {opacity: RECEDE_OPACITY + (1 - RECEDE_OPACITY) * p * p, y: 0, scale: RECEDE_SCALE + (1 - RECEDE_SCALE) * p};
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// The surface's rect at `p` (the upper screen's): from the widget's rect, as Hjem draws it then (receded about its
// centre, at Hjem's own p = 1 − p), to the screen's area.
export function surfaceRect(p: number, widget: Rect, hjem: {w: number; h: number}, area: {w: number; h: number}): Rect {
  const s = RECEDE_SCALE + (1 - RECEDE_SCALE) * (1 - p);
  const cx = hjem.w / 2, cy = hjem.h / 2;
  const from = {x: cx + (widget.x - cx) * s, y: cy + (widget.y - cy) * s, w: widget.w * s, h: widget.h * s};
  return {x: lerp(from.x, 0, p), y: lerp(from.y, 0, p), w: lerp(from.w, area.w, p), h: lerp(from.h, area.h, p)};
}

interface Layer {
  p: MotionValue<number>;
  node: () => HTMLElement | null;
  // A layer without a first-paint barrier is ready as soon as it mounts.
  ready: Ready | null;
  finish?: () => void;
}

interface Ready {
  is: boolean;
  promise: Promise<void>;
  done: () => void;
}
const within = (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise, new Promise(resolve => setTimeout(resolve, ms))]);
function makeReady(): Ready {
  const ready: Ready = {is: false, promise: Promise.resolve(), done: () => undefined};
  ready.promise = new Promise<void>(resolve => {
    ready.done = () => {
      ready.is = true;
      resolve();
    };
  });
  return ready;
}

// Which screens are scrolled (content under the topbar's foot): the shell's one hairline (Shell.tsx) shows for the
// shown screen while its content is scrolled.
export const useScrolled = create<{screens: Partial<Record<ScreenId, boolean>>}>(() => ({screens: {}}));
function noteScrolled(id: ScreenId, edge: string) {
  const scrolled = edge.split(' ').includes('start');
  if (!!useScrolled.getState().screens[id] === scrolled) return;
  useScrolled.setState(state => ({screens: {...state.screens, [id]: scrolled}}));
}

// A screen's place and opacity as it moves, for what it draws outside its own layer (the sticky action line hangs
// in the panel's main area, sticky.ts). Outside the stack (tests, the gallery): null.
export const ScreenMotion = createContext<{x: MotionValue<number>; opacity: MotionValue<number>} | null>(null);
export const useScreenMotion = () => useContext(ScreenMotion);

// The widget the finger landed on (pointerdown on Hjem): the screen it opens grows from it.
let pressed: {screen: string; widget: HTMLElement; at: number} | null = null;
function notePress(event: PointerEvent) {
  const target = event.target instanceof Element ? event.target : null;
  const widget = target?.closest<HTMLElement>('[data-screen="home"] [data-widget]') ?? null;
  const opens = widget?.matches('[data-opens]') ? widget : widget?.querySelector<HTMLElement>('[data-opens]');
  const screen = opens?.getAttribute('data-opens');
  pressed = widget && screen && !target?.closest('[data-widget-action]') ? {screen, widget, at: performance.now()}
    : null;
}

// The widget a screen grew from, as it is now (Hjem may have drawn it anew since).
function widgetFor(screen: ScreenId, known: HTMLElement): HTMLElement | null {
  if (known.isConnected) return known;
  const opens = document.querySelector<HTMLElement>(`[data-screen="home"] [data-widget] [data-opens="${screen}"],` +
    `[data-screen="home"] [data-widget][data-opens="${screen}"]`);
  return opens?.closest<HTMLElement>('[data-widget]') ?? null;
}

// The widgets whose screen grew from them and is out: their place on Hjem is empty until the screen shrinks back
// into them (the surface lands on the widget, which is then simply there), or Hjem comes back another way (a
// cross-fade, Svar, Ro): then the widget fades in with Hjem on the fade token, never popping in mid-way.
const hidden = new Set<HTMLElement>();
const fading = new WeakMap<HTMLElement, Animation>();
function hideWidget(widget: HTMLElement) {
  fading.get(widget)?.cancel();
  widget.style.opacity = '0';
  hidden.add(widget);
}
const WIDGET_IN_MS = 200;
function showWidgets(fade = false) {
  for (const widget of hidden) {
    widget.style.opacity = '';
    if (fade && typeof widget.animate === 'function') {
      fading.set(widget, widget.animate([{opacity: 0}, {opacity: 1}], {duration: WIDGET_IN_MS, easing: EASE.out}));
    }
  }
  hidden.clear();
}

// The surface and the copy of the widget, built in the screen's own clip box (under its layer) for one grow or
// shrink, and removed when the move rests.
interface Morph {
  update: (p: number) => void;
  remove: () => void;
}

function buildMorph(box: HTMLElement, widget: HTMLElement, hjem: HTMLElement, hjemScale: number, wide: boolean): Morph {
  const boxRect = box.getBoundingClientRect();
  const hjemRect = hjem.getBoundingClientRect();
  // The widget's own surface (inside its action wrapper, if any): its colour and corner.
  const drawn = widget.querySelector<HTMLElement>('[data-pressed]') ??
    (widget.matches('button') ? widget : widget.querySelector<HTMLElement>('button')) ?? widget;
  // The stage may be drawn scaled (it fits whatever frame HA gives it, styles/app.css): client px to stage px.
  const k = box.offsetWidth > 0 ? boxRect.width / box.offsetWidth : 1;
  // Rects in Hjem's own box at rest (its recede about its centre undone), relative to the clip box, in stage px.
  const unrecede = (r: DOMRect): Rect => {
    const cx = hjemRect.left + hjemRect.width / 2, cy = hjemRect.top + hjemRect.height / 2;
    return {x: (cx + (r.left - cx) / hjemScale - boxRect.left) / k, y: (cy + (r.top - cy) / hjemScale - boxRect.top) / k,
      w: r.width / hjemScale / k, h: r.height / hjemScale / k};
  };
  // At rest: its layout size about its drawn centre (a press still on draws it at .97 about its centre).
  const seen = unrecede(widget.getBoundingClientRect());
  const own = {x: seen.x + seen.w / 2 - widget.offsetWidth / 2, y: seen.y + seen.h / 2 - widget.offsetHeight / 2,
    w: widget.offsetWidth, h: widget.offsetHeight};
  const area = {w: wide ? WIDTH : COLUMN, h: box.offsetHeight};
  const hjemBox = {w: hjem.offsetWidth, h: hjem.offsetHeight};
  const style = getComputedStyle(drawn);
  const radius = parseFloat(style.borderTopLeftRadius) || 24;

  const surface = document.createElement('div');
  surface.setAttribute('aria-hidden', 'true');
  surface.dataset.morph = 'surface';
  Object.assign(surface.style, {
    position: 'absolute', left: '0', top: '0', width: `${String(area.w)}px`, height: `${String(area.h)}px`,
    transformOrigin: '0 0', background: style.backgroundColor, willChange: 'transform', pointerEvents: 'none',
  });
  // The copy: the widget as Hjem draws it, never a target.
  const copy = widget.cloneNode(true) as HTMLElement;
  const originals = [widget, ...widget.querySelectorAll<HTMLElement>('*')];
  const copies = [copy, ...copy.querySelectorAll<HTMLElement>('*')];
  copies.forEach((node, index) => {
    // A press still on: its scale and brightness as they are now, let go a frame later (the kit's transition).
    const original = originals[index];
    if (original?.hasAttribute('data-pressed')) {
      const now = getComputedStyle(original);
      node.style.scale = now.scale;
      node.style.filter = now.filter;
      requestAnimationFrame(() => {
        node.style.scale = '';
        node.style.filter = '';
      });
    }
    for (const name of ['id', 'data-opens', 'data-widget', 'data-pressed', 'data-hovered', 'data-focused',
      'data-focus-visible']) node.removeAttribute(name);
    if (node.matches('button, a, input, [tabindex]')) node.setAttribute('tabindex', '-1');
  });
  copy.dataset.morph = 'content';
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, {
    position: 'absolute', left: '0', top: '0', margin: '0', width: `${String(own.w)}px`, height: `${String(own.h)}px`,
    transformOrigin: '0 0', willChange: 'transform, opacity', pointerEvents: 'none',
  });
  box.prepend(surface, copy);
  // Its material's loops at the widget's own time.
  try {
    const running = widget.getAnimations({subtree: true});
    const twins = copy.getAnimations({subtree: true});
    running.forEach((animation, index) => {
      const twin = twins[index];
      if (twin && animation.currentTime !== null) twin.currentTime = animation.currentTime;
    });
  } catch {
    // An engine without getAnimations: the copy's loops start from their beginning.
  }
  // The widget's own place stays empty while its surface is out (as an app's icon does), and while its screen is
  // shown, so a back never repaints Hjem to hide it.
  copy.style.opacity = '1';
  hideWidget(widget);
  return {
    update: p => {
      // On the widget's rect at rest (the press lets go as the finger lifts), so a back ends exactly on it.
      const r = surfaceRect(p, own, hjemBox, area);
      const sx = r.w / area.w, sy = r.h / area.h;
      surface.style.transform = `translate(${r.x.toFixed(2)}px, ${r.y.toFixed(2)}px) ` +
        `scale(${sx.toFixed(5)}, ${sy.toFixed(5)})`;
      surface.style.borderRadius = `${(radius / sx).toFixed(2)}px / ${(radius / sy).toFixed(2)}px`;
      // The copy rides the surface's corner at its own size (never stretched), receding with Hjem.
      const c = surfaceRect(p, own, hjemBox, area);
      const s = Math.min(1, c.w / own.w, c.h / own.h);
      copy.style.transform = `translate(${c.x.toFixed(2)}px, ${c.y.toFixed(2)}px) scale(${s.toFixed(5)})`;
      copy.style.opacity = String(1 - clamp(p / CONTENT_OUT));
    },
    remove: () => {
      surface.remove();
      copy.remove();
    },
  };
}

function ScreenLayer({id, role, shown, upper, over, grow: pair, growOf, z, wide, reduced, playerFade, layers,
  children}: {
  id: ScreenId;
  shown: boolean;
  role: Role;
  upper: boolean;
  // The screen this one (the upper of a move) lies over.
  over: ScreenId | null;
  // The screen whose widget grows in this move (this layer is one of its two), or null for a cross-fade.
  grow: ScreenId | null;
  growOf: (pair: ScreenId) => HTMLElement | null;
  z: number;
  wide: boolean;
  reduced: boolean;
  playerFade: boolean;
  layers: Map<ScreenId, Layer>;
  children: ReactNode;
}) {
  // Ro over the stage (the shell's Shown): no screen under it is shown, so its loops stand still.
  const covering = useShown();
  // The screen shown on the stack's first render is simply there; every other screen starts unseen.
  const [startP] = useState(() => (role === 'center' && shown ? 1 : 0));
  const p = useMotionValue(startP);
  const opacity = useMotionValue(look(startP, true, false, reduced).opacity);
  const y = useMotionValue(0);
  const scale = useMotionValue(1);
  const x = useMotionValue(0);
  // A layer takes taps only while it is the shown screen AND drawn (opacity ≥ .5): never an invisible layer over the
  // one the eye sees, whatever happens to its move (interrupted, waiting for its first frame, frames not running).
  const pointer = useMotionValue<'auto' | 'none'>(role === 'center' && startP === 1 ? 'auto' : 'none');
  const roleNow = useRef(role);
  useLayoutEffect(() => {
    roleNow.current = role;
  });
  const [moving] = useState(() => ({x, opacity}));
  const box = useRef<HTMLDivElement>(null);
  const node = useRef<HTMLDivElement>(null);
  // The screen is the kit's vertical ScrollArea: its edges fade (ScrollFades), and while it is scrolled the shell's
  // hairline shows under the topbar (useScrolled).
  const edges = useScrollEdges('y', edge => {
    noteScrolled(id, edge);
  });
  const scroller = useCallback((element: HTMLDivElement | null) => {
    node.current = element;
    edges(element);
  }, [edges]);
  const mode = useRef<{upper: boolean; grow: boolean; morph: Morph | null; flight: Flight | null}>({upper, grow: false,
    morph: null, flight: null});
  // Find's shelves reserve their cover frames and fade in each picture independently. Forcing decode()
  // here loads the whole library on pointerdown and holds both layers for up to 150 ms plus two frames.
  // So Find waits only for its code, in the page's first moments.
  const [ready] = useState(() => id === 'find' && !codeOnItsWay(id) ? null : makeReady());
  // Built ahead (prewarm on the finger landing): its pictures are decoded and its first frame painted while it waits
  // unseen, so its push starts on the first frame after the tap.
  useEffect(() => {
    if (!ready) return;
    let frame = 0, gone = false;
    const painted = (then: () => void) => {
      if (!gone) frame = requestAnimationFrame(() => { frame = requestAnimationFrame(then); });
    };
    const decode = () => {
      const images = [...(node.current?.querySelectorAll<HTMLImageElement>('img') ?? [])].map(image =>
        typeof image.decode === 'function' ? image.decode().catch(() => undefined) : Promise.resolve());
      void within(Promise.all(images), DECODE_MS).then(() => { painted(ready.done); });
    };
    const code = codeOnItsWay(id);
    if (code) void within(code, CODE_MS).then(() => { painted(id === 'find' ? ready.done : decode); });
    else decode();
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
    };
  }, [ready, id]);
  useLayoutEffect(() => {
    layers.set(id, {p, node: () => node.current, ready});
    return () => {
      layers.delete(id);
    };
  }, [layers, id, p, ready]);
  // Every look follows `p`, written to the motion values (and the morph's DOM) directly.
  useLayoutEffect(() => {
    const paint = (value: number) => {
      const next = look(value, mode.current.upper, mode.current.grow, reduced);
      opacity.set(next.opacity);
      pointer.set(hits(roleNow.current, next.opacity));
      y.set(next.y);
      scale.set(next.scale);
      mode.current.morph?.update(value);
      mode.current.flight?.update(value);
    };
    paint(p.get());
    return p.on('change', paint);
  }, [p, opacity, y, scale, reduced, pointer]);
  useLayoutEffect(() => {
    const target = role === 'center' ? 1 : 0;
    const state = mode.current;
    const grow = pair ? growOf(pair) : null;
    state.upper = upper;
    state.grow = grow !== null && !reduced;
    const settle = () => {
      if (state.morph && target === 0) showWidgets();
      state.morph?.remove();
      state.morph = null;
      state.flight?.remove();
      state.flight = null;
    };
    // Hjem coming back by a cross-fade fades its hidden widget in.
    if (id === 'home' && target === 1 && !state.grow) showWidgets(!reduced);
    // The upper screen of a grow builds its surface now, at the widget (nothing changes on screen).
    if (state.grow && upper && !state.morph && p.get() !== target) {
      const hjem = layers.get('home');
      const hjemNode = hjem?.node();
      const widget = grow ? widgetFor(id, grow) : null;
      if (widget && hjemNode && box.current) {
        // Hjem's scale as drawn now (1 while it waits unseen under a screen).
        const hjemScale = look(hjem?.p.get() ?? 1, false, true, reduced).scale;
        state.morph = buildMorph(box.current, widget, hjemNode, hjemScale, wide);
      } else state.grow = false;
    }
    // A cross-fade whose two screens show the same photo carries it over. A push needs the lower screen in sight; one
    // opened again on another card mid-way flies that card's photo.
    if (upper && over && !state.grow && !reduced && !useNav.getState().instant && p.get() !== target) {
      const below = layers.get(over), lower = below?.node();
      const key = node.current?.querySelector<HTMLElement>('[data-flight]')?.dataset.flight;
      if (state.flight && state.flight.key !== key) {
        state.flight.remove();
        state.flight = null;
      }
      if (!state.flight && box.current && node.current && lower &&
        (target === 0 || below?.p.get() === 1 || p.get() > 0)) {
        state.flight = flyPhoto(box.current, node.current, lower);
      }
    }
    const next = look(p.get(), state.upper, state.grow, reduced);
    opacity.set(next.opacity);
    pointer.set(hits(role, next.opacity));
    y.set(next.y);
    scale.set(next.scale);
    state.morph?.update(p.get());
    state.flight?.update(p.get());
    let move: ReturnType<typeof animate> | null = null;
    let done: (() => void) | null = null;
    let cancelled = false;
    const go = () => {
      if (cancelled) return;
      if (role === 'center') stage();
      // A change made out of sight (under Ro, nav.jump) is simply there: only Ro's dissolve moves.
      if (useNav.getState().instant) p.jump(target);
      if (p.get() === target) {
        settle();
        return;
      }
      // Growing and shrinking the large music widget share the same short spring on both layers.
      const spring = pair === 'find' && state.grow ? TRANSITION.quick : TRANSITION.nav;
      const transition = playerFade ? TRANSITION.fade : {...spring, ...REST};
      move = animate(p, target, reduced ? TRANSITION.reduced : transition);
      const metered = holdMeter();
      const quiet = holdStill();
      const held = () => {
        metered();
        quiet();
      };
      done = held;
      void move.finished.then(() => {
        if (!cancelled && p.get() === target) settle();
        held();
      }, held);
    };
    // A push of a screen that is not built yet (its pictures decoded, its first frame painted) starts once it is;
    // the screen under it waits with it. A screen built ahead (prewarm) and everything else move at once.
    // (With animations skipped, as in the unit tests, there is no first frame to wait for.)
    const pushing = !playerFade && !reduced && !MotionGlobalConfig.skipAnimations &&
      useNav.getState().direction === 1 && !useNav.getState().instant && (role === 'center' || role === 'under');
    const start = () => {
      const top = layers.get(useNav.getState().stack.at(-1)?.screen ?? 'home');
      if (pushing && top?.ready && top.p.get() === 0 && !top.ready.is) void top.ready.promise.then(go);
      else go();
    };
    const layer = layers.get(id);
    const stop = () => {
      cancelled = true;
      move?.stop();
      done?.();
    };
    if (layer) layer.finish = () => {
      if (cancelled || (p.get() === target && !state.morph && !state.flight)) return;
      stop();
      p.jump(target);
      settle();
      if (role === 'center') stage();
    };
    // The screen on top may register later in this same commit (its layer comes after this one).
    if (pushing && role === 'under') void Promise.resolve().then(start);
    else start();
    return () => {
      if (layer) delete layer.finish;
      if (!cancelled) stop();
    };
  }, [role, upper, over, pair, growOf, wide, reduced, playerFade, id, p, layers, opacity, y, scale, pointer]);
  // The finger on »Tilbage« (data-opens="home") builds the shrink's surface and copy ahead, unseen under the screen,
  // so the back's first frame only moves them. Unused, they are let go again.
  useEffect(() => {
    if (role !== 'center' || id === 'home' || reduced) return;
    let drop = 0;
    const down = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('[data-opens="home"]')) return;
      const state = mode.current;
      const known = growOf(id);
      const hjem = layers.get('home');
      const hjemNode = hjem?.node();
      const widget = known ? widgetFor(id, known) : null;
      if (state.morph || !widget || !hjemNode || !box.current || p.get() !== 1) return;
      state.morph = buildMorph(box.current, widget, hjemNode, look(hjem?.p.get() ?? 0, false, true, reduced).scale,
        wide);
      state.morph.update(1);
      window.clearTimeout(drop);
      drop = window.setTimeout(() => {
        if (p.get() === 1 && mode.current.morph) {
          mode.current.morph.remove();
          mode.current.morph = null;
        }
      }, 3000);
    };
    window.addEventListener('pointerdown', down, {capture: true, passive: true});
    return () => {
      window.removeEventListener('pointerdown', down, {capture: true});
      window.clearTimeout(drop);
    };
  }, [role, id, reduced, growOf, layers, p, wide]);
  useEffect(() => () => {
    if (mode.current.morph) showWidgets();
    mode.current.morph?.remove();
    mode.current.flight?.remove();
    noteScrolled(id, '');
  }, [id]);
  const place: Place = role === 'center' ? 'center' : role === 'after' ? 'after' : 'before';
  return (
    // The screen's area (the 736 column, or all 1132 without the player): it clips the screen and its surface, so
    // nothing passes over the player column.
    <div ref={box} data-pv-fade=""
      className="group/scroll pointer-events-none absolute inset-y-0 left-0 overflow-hidden"
      style={{width: (wide ? WIDTH : COLUMN) + GUTTER, zIndex: z}}>
      <motion.div
        ref={scroller}
        // Its own compositing layer at rest too (translateZ), so starting or ending a move never repaints. Opaque, as
        // a screen covers the one below. It scrolls as the kit's ScrollArea (ui/ScrollArea.tsx): it starts right under
        // the topbar (the 16 px above the content is its own first spacer, so content scrolls under the shell's
        // hairline exactly at the bar's foot) and is GUTTER wider than the content, so its indicator runs in its own
        // lane, never over a card or under the player.
        className={cx('absolute inset-0 flex translate-z-0 flex-col bg-pv-bg will-change-transform',
          'backface-hidden', scrollClasses('y', {fade: false, gutter: false}))}
        data-pv-scroll="y"
        data-screen={id}
        data-place={place}
        aria-hidden={role === 'center' ? undefined : true}
        inert={role !== 'center'}
        layoutScroll
        style={{opacity, y, scale, pointerEvents: pointer}}
      >
        {/* Find musik draws its top fade below its own sticky header. */}
        {id !== 'find' ? <ScrollFades at="start" /> : null}
        <div aria-hidden="true" className="h-4 shrink-0" />
        <ScreenMotion value={moving}>
          <Shown value={role === 'center' && covering}>{children}</Shown>
        </ScreenMotion>
      </motion.div>
      {/* WebKit can leave sticky bottom outside a scaled scrollport after wake. Match its motion on a fixed frame. */}
      <motion.div aria-hidden="true" className="pointer-events-none absolute inset-0" style={{opacity, y, scale}}>
        <ScrollFades at="end" />
      </motion.div>
    </div>
  );
}

export function ScreenStack({mounted, render, wide}: {
  mounted: ScreenId[];
  render: (id: ScreenId) => ReactNode;
  wide: (id: ScreenId) => boolean;
}) {
  const stack = useNav(state => state.stack);
  const direction = useNav(state => state.direction);
  const previous = useNav(state => state.previous);
  const reduced = useReducedMotion() ?? false;
  const [layers] = useState(() => new Map<ScreenId, Layer>());
  // The screens that grew from a Hjem widget, and which widget.
  const [grown] = useState(() => new Map<ScreenId, HTMLElement>());
  const screens = stack.map(route => route.screen);
  const center = screens.at(-1) ?? 'home';
  const under = screens.length > 1 ? (screens.at(-2) ?? null) : null;
  // The screen on the stack's first render is simply there.
  const [initial] = useState(center);
  // The shell waits for a push exactly when its screen does (ScreenLayer's `start`).
  useLayoutEffect(() => {
    const waits = (state: NavState) => {
      const top = currentScreen(state);
      if (reduced || MotionGlobalConfig.skipAnimations || state.instant || state.direction !== 1 ||
        currentScreen(useOnStage.getState()) === top) return false;
      const layer = layers.get(top);
      if (!layer) return top !== 'find' || !!codeOnItsWay(top);
      return !!layer.ready && !layer.ready.is && layer.p.get() === 0;
    };
    holds = waits;
    return () => {
      if (holds === waits) holds = null;
      stage();
    };
  }, [layers, reduced]);
  useEffect(() => {
    // WebKit may discard a first-paint callback or suspend a spring when switching apps. The old
    // layer is already inert, so land the committed route without waiting for another animation.
    const interrupt = () => {
      pressed = null;
      for (const layer of layers.values()) {
        if (layer.ready && !layer.ready.is) layer.ready.done();
        layer.finish?.();
      }
      resumeMotionFrame();
    };
    window.addEventListener('pointerdown', notePress, {capture: true, passive: true});
    const stop = onPanelInterrupt(interrupt);
    return () => {
      window.removeEventListener('pointerdown', notePress, {capture: true});
      stop();
    };
  }, [layers]);
  // A push from Hjem grows from the widget the finger pressed (when it opens that screen); any other push fades.
  // Decided once per push, by the first of its two layers to start moving (in their layout effects).
  const [growOf] = useState(() => {
    const decided = new WeakSet<object>();
    return (pair: ScreenId): HTMLElement | null => {
      const nav = useNav.getState();
      if (nav.direction === 1 && !decided.has(nav.stack)) {
        decided.add(nav.stack);
        const top = nav.stack.at(-1)?.screen ?? 'home';
        const below = nav.stack.at(-2)?.screen ?? null;
        const press = pressed;
        if (below === 'home' && press?.screen === top && press.widget.isConnected &&
          performance.now() - press.at < 3000) grown.set(top, press.widget);
        else grown.delete(top);
        // Let go only after it is read (the bundler's minifier once inlined `press` past an earlier reset).
        pressed = null;
      }
      return grown.get(pair) ?? null;
    };
  });
  const roleOf = (id: ScreenId): Role =>
    id === center ? 'center' : id === under ? 'under' : screens.includes(id) ? 'below' : 'after';
  // The two screens of the move: the new one over the one it covers on a push, the one leaving over the one it
  // reveals on a back. They grow and shrink when the upper one grew from a Hjem widget.
  const upperId = direction === 1 ? center : previous;
  const lowerId = direction === 1 ? under : center;
  const pair = upperId && lowerId === 'home' ? upperId : null;
  // A full-width screen hands the right side to the room player immediately. Start both layers
  // in that same commit so the old full-width content never waits behind the returning player.
  const playerFade = upperId === 'find' && lowerId !== null && wide(lowerId);
  // Deeper in the stack is further down; a screen leaving stays over the one it reveals.
  const zOf = (id: ScreenId) => (screens.includes(id) ? screens.lastIndexOf(id) + 1 : screens.length + 1);

  // Clipped, not only hidden: a hidden frame can still be scrolled by the browser when a press moves the focus.
  return (
    <section className="relative min-h-0 flex-1 overflow-hidden contain-[layout_paint]
      supports-[overflow:clip]:overflow-clip" aria-label="Hjemmet">
      {mounted.map(id => (
        <ScreenLayer key={id} id={id} role={roleOf(id)} shown={id === initial} upper={id === upperId} z={zOf(id)}
          over={id === upperId ? lowerId : null}
          wide={wide(id)} reduced={reduced} grow={id === upperId || id === lowerId ? pair : null} growOf={growOf}
          playerFade={playerFade && (id === upperId || id === lowerId)} layers={layers}>
          {render(id)}
        </ScreenLayer>
      ))}
    </section>
  );
}

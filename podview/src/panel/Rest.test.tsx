import * as kioskApi from './web-kiosk';
import {act, createEvent, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {photoAlbum} from '../lib/ha/fixtures/photos';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {PHOTOS_REFRESH_MS} from '../lib/ha/photos';
import {transport} from '../lib/ha/transport';
import {CAROUSEL_MS} from '../ui/Rest';
import {resetTapGuard, TAP_SLOP} from '../ui/tap';
import {currentScreen, resetNav, useNav} from './nav';
import {SPRING, springParams} from '../lib/motion/tokens';
import {MotionGlobalConfig} from 'motion/react';
import {CALM_IN, CALM_WAIT_MS, decodePhoto, enterRest, HJEM_LANDS, hjemScale, IDLE_MS, NIGHT_WAKE_MS,
  OPEN_WAIT_MS, PHOTO_IN_MS, PREWARM_MS,
  RECIPE_IDLE_MS, resetRestRound, restClock, restLift, restRound,
  useRest} from './Rest';
import {PREFETCH_TIMING} from './prefetch';
import {Shell} from './Shell';
import {BELL_MAX_MS} from './TimerAlarm';

function mount(finished: Record<string, unknown>[] = [], timers: Record<string, unknown>[] = []) {
  let fake: ReturnType<typeof createFakeHass> | null = null;
  fake = createFakeHass({confirmMs: 20, onChange: hass => {
    if (!fake || lastFake !== fake) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  lastFake = fake;
  fake.handle('podvoice.timer_status', () => ({
    response: {ok: true, epoch: 'e'.repeat(32), endpoint: 'kokken', timers, finished, recent: []},
  }));
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(
    <Providers>
      <Shell />
    </Providers>,
  );
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};
const settle = async () => {
  for (let step = 0; step < 10; step++) await flush();
};
const advance = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
// Ro's photo while Ro is up (built ahead or fading out, it is unseen and inert).
const photo = () => {
  const view = document.getElementById('photo-view');
  return view && !view.closest('[inert]') ? view : null;
};
// The idle timer's Ro comes once its first photo is decoded and shows under it (it fades in over its stand-in for
// PHOTO_IN_MS): then its slow cross-fade starts (CALM_IN).
const calmIn = async () => {
  await settle();
  advance(PHOTO_IN_MS);
  await settle();
};
// Ro opens once its first photo is decoded, or OPEN_WAIT_MS later at the latest.
const openRest = () => {
  act(() => {
    enterRest();
  });
  advance(OPEN_WAIT_MS);
};
let lastFake: ReturnType<typeof createFakeHass> | null = null;
// Ro's layer as the finger meets it.
const restLayer = () => {
  const layer = document.querySelector<HTMLElement>('.group\\/rest[data-place=center]');
  if (!layer) throw new Error('Ro is not shown');
  return layer;
};
// A finger's event, stamped with the fake clock's time (the velocity is read from event.timeStamp).
type Kind = 'pointerDown' | 'pointerMove' | 'pointerUp';
function finger(kind: Kind, target: Element, x: number, y: number, pointerId = 1) {
  const event = createEvent[kind](target, {pointerId, pointerType: 'touch', isPrimary: true, clientX: x,
    clientY: y});
  Object.defineProperty(event, 'timeStamp', {value: Date.now()});
  act(() => {
    fireEvent(target, event);
  });
}
// A finger from `from` to `to` in `steps` moves 16 ms apart; `pause` rests it 120 ms before it lifts (no throw).
function swipe(from: [number, number], to: [number, number], {steps = 40, pause = false} = {}) {
  const layer = restLayer();
  finger('pointerDown', layer, ...from);
  for (let step = 1; step <= steps; step++) {
    advance(16);
    finger('pointerMove', layer, from[0] + ((to[0] - from[0]) * step) / steps,
      from[1] + ((to[1] - from[1]) * step) / steps);
  }
  if (pause) advance(120);
  finger('pointerUp', layer, ...to);
}
function tap(x: number, y: number) {
  const layer = restLayer();
  finger('pointerDown', layer, x, y);
  advance(60);
  finger('pointerUp', layer, x, y);
}
const openKey = () => screen.getByRole('button', {name: 'Åbn'});

describe('Ro on the panel', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
    resetNav();
    useRest.setState({active: false, awake: false});
    resetRestRound();
    // A swipe's release would read as a drag for the next test's first press.
    resetTapGuard();
    commands.store.setState({wishes: {}});
    photoAlbum.reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['day', 'night'])('keeps hidden controls out of the tab order until Ro leaves (%s)', async mode => {
    if (mode === 'night') vi.setSystemTime(new Date('2026-11-23T21:04:00Z'));
    mount();
    await flush();
    const svar = document.getElementById('open-history');
    expect(svar).toBeTruthy();
    openRest();
    expect(restLayer().dataset.rest).toBe(mode);
    expect(svar?.closest('[inert]')).toBeTruthy();
    expect(screen.getByRole('main', {hidden: true}).closest('[inert]')).toBeTruthy();
    expect(openKey().closest('[inert]')).toBeNull();
    fireEvent.click(openKey());
    expect(svar?.closest('[inert]')).toBeNull();
    expect(screen.getByRole('main').closest('[inert]')).toBeNull();
    expect(currentScreen(useNav.getState())).toBe('home');
  });

  it('rests after three minutes without a touch: the photo, the clock and the date', async () => {
    // No album link: the panel's own photo is Ro's album.
    photoAlbum.configured = false;
    mount();
    await flush();
    advance(IDLE_MS - 1000);
    expect(photo()).toBeNull();
    advance(1000);
    await calmIn();
    const view = photo();
    expect(view).not.toBeNull();
    // A screen reader's key for the swipe: »Åbn« (Hjem).
    const key = screen.getByRole('button', {name: 'Åbn'});
    expect(document.getElementById(key.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Åbner Hjem');
    expect(screen.getByAltText('Bjerglandskab ved en sø').getAttribute('src')).toBe('ambient.webp');
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.07');
    expect(document.getElementById('photo-date')?.textContent).toBe(restClock(new Date()).date);
    expect(restClock(new Date()).date).toMatch(/^mandag .*23\. november$/);
    expect(screen.getByText('Tryk for at åbne')).toBeTruthy();
  });

  it('on an open recipe Ro waits 30 minutes, not three (someone cooks from it)', async () => {
    mount();
    await flush();
    act(() => {
      useNav.getState().push('recipe');
    });
    fireEvent.pointerDown(document.body);
    advance(IDLE_MS + OPEN_WAIT_MS);
    await calmIn();
    expect(photo()).toBeNull();
    advance(RECIPE_IDLE_MS - IDLE_MS);
    await calmIn();
    expect(photo()).not.toBeNull();
  });

  it('prepares just one photo before staggered warm-up and shows that very image on the first frame', async () => {
    const stagger = PREFETCH_TIMING.stagger;
    PREFETCH_TIMING.stagger = true;
    const decoded: HTMLImageElement[] = [];
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(function (this: HTMLImageElement) {
      if (this.src.includes('/photos/')) decoded.push(this);
      return Promise.resolve();
    });
    try {
      mount();
      await settle();
      expect(decoded).toHaveLength(1);
      const first = decoded[0];
      expect(first?.src).toContain('/photos/A-4?');
      expect(first?.isConnected).toBe(false);
      advance(IDLE_MS - PREWARM_MS + 10);
      await settle();
      expect(decoded).toHaveLength(1);
      expect(photo()).toBeNull();
      fireEvent.click(screen.getByRole('button', {name: 'Gå til Ro'}));
      expect(document.querySelector('[data-slide="A-4"] img')).toBe(first);
      expect(first?.style.opacity).toBe('1');
      expect(decoded.filter(image => image.src.includes('/photos/A-4?'))).toHaveLength(1);
      await settle();
    } finally {
      PREFETCH_TIMING.stagger = stagger;
    }
  });

  it('shares an unfinished decode even when the moon key reaches its wait limit', async () => {
    let finish: () => void = () => undefined;
    const first: HTMLImageElement[] = [];
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(function (this: HTMLImageElement) {
      if (!this.src.includes('/photos/A-4?')) return Promise.resolve();
      first.push(this);
      return new Promise<void>(resolve => { finish = resolve; });
    });
    mount();
    await settle();
    expect(first).toHaveLength(1);
    openRest();
    expect(document.querySelector('[data-slide="A-4"] img')).toBe(first[0]);
    expect(first[0]?.style.opacity).toBe('0');
    finish();
    await settle();
    expect(first[0]?.style.opacity).toBe('1');
    expect(first).toHaveLength(1);
  });

  it('drops the prepared image on album changes and on disconnect', async () => {
    const decoded: HTMLImageElement[] = [];
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(function (this: HTMLImageElement) {
      if (this.src.includes('/photos/')) decoded.push(this);
      return Promise.resolve();
    });
    const view = mount();
    await settle();
    expect(decoded[0]?.src).toContain('/photos/A-4?');
    photoAlbum.add('A-new');
    act(() => {
      photoAlbum.poll();
      if (lastFake) transport.setHass(lastFake.hass);
    });
    await settle();
    expect(decoded[0]?.hasAttribute('src')).toBe(false);
    expect(decoded[1]?.src).toContain('/photos/A-new?');
    view.unmount();
    expect(decoded[1]?.hasAttribute('src')).toBe(false);
  });

  it('releases a stalled image and ignores its late decode after a new warm-up', async () => {
    let finish: () => void = () => undefined;
    const first: HTMLImageElement[] = [];
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(function (this: HTMLImageElement) {
      if (!this.src.includes('/photos/A-4?')) return Promise.resolve();
      first.push(this);
      if (first.length === 1) return new Promise<void>(resolve => { finish = resolve; });
      return Promise.resolve();
    });
    mount();
    await settle();
    expect(first).toHaveLength(1);
    advance(15_000);
    expect(first[0]?.hasAttribute('src')).toBe(false);
    fireEvent(window, new Event('pageshow'));
    await settle();
    expect(first).toHaveLength(2);
    finish();
    await settle();
    fireEvent(window, new Event('pagehide'));
    expect(first[1]?.hasAttribute('src')).toBe(false);
    fireEvent(window, new Event('pageshow'));
    await settle();
    expect(first).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', {name: 'Gå til Ro'}));
    expect(document.querySelector('[data-slide="A-4"] img')).toBe(first[2]);
    await settle();
  });

  it('any touch starts the wait again', async () => {
    mount();
    await flush();
    advance(IDLE_MS - 1000);
    fireEvent.pointerDown(document.body);
    advance(2000);
    expect(photo()).toBeNull();
    advance(IDLE_MS);
    await calmIn();
    expect(photo()).not.toBeNull();
  });

  it('a tap on the photo opens Hjem without a home indicator or a lift', async () => {
    mount();
    await flush();
    openRest();
    expect(screen.getByText('Tryk for at åbne').querySelector('i')).toBeNull();
    tap(600, 400);
    expect(useRest.getState().active).toBe(false);
    expect(useRest.getState().leave.by).toBe('fade');
    expect(currentScreen(useNav.getState())).toBe('home');
  });

  it('the system edge and cancelled touches never turn into an open', async () => {
    mount();
    await flush();
    openRest();
    tap(600, window.innerHeight - 20);
    expect(useRest.getState().active).toBe(true);
    const layer = restLayer();
    finger('pointerDown', layer, 600, 400);
    fireEvent.pointerCancel(layer, {pointerId: 1, pointerType: 'touch'});
    expect(useRest.getState().active).toBe(true);
  });

  it('»Åbn« (a screen reader, a keyboard) opens Hjem', async () => {
    mount();
    await flush();
    act(() => {
      useNav.getState().push('lights');
    });
    advance(IDLE_MS);
    await calmIn();
    fireEvent.click(openKey());
    expect(useRest.getState().active).toBe(false);
    expect(currentScreen(useNav.getState())).toBe('home');
    vi.useRealTimers();
    await waitFor(() => {
      expect(photo()).toBeNull();
    });
  });

  it('a swipe up past a quarter of the height opens Hjem, lifted away; from that moment Ro takes no taps',
    async () => {
      mount();
      await flush();
      openRest();
      // Slowly (no throw), 300 px of 768.
      swipe([600, 600], [600, 300], {pause: true});
      expect(useRest.getState().active).toBe(false);
      expect(useRest.getState().leave.by).toBe('swipe');
      expect(currentScreen(useNav.getState())).toBe('home');
      expect(targets()).toEqual([]);
      // Its move ends and it is gone (it never stays behind, inert, over Hjem).
      vi.useRealTimers();
      await waitFor(() => {
        expect(restLayers()).toEqual([]);
      });
    });

  it('Hjem lies under Ro at .96 and scales in with the lift; a cancelled touch leaves Ro shown, never half-way',
    async () => {
      expect([hjemScale(0), hjemScale(HJEM_LANDS / 2), hjemScale(HJEM_LANDS), hjemScale(1)]).toEqual([1, 0.98, 1, 1]);
      expect(hjemScale(0.009)).toBeCloseTo(0.9604);
      mount();
      await flush();
      openRest();
      const layer = restLayer();
      finger('pointerDown', layer, 600, 600);
      for (let y = 590; y >= 300; y -= 10) {
        advance(16);
        finger('pointerMove', layer, 600, y);
      }
      const cancel = createEvent.pointerCancel(layer, {pointerId: 1, pointerType: 'touch', clientX: 600, clientY: 300});
      act(() => {
        fireEvent(layer, cancel);
      });
      expect(useRest.getState().active).toBe(true);
      expect(targets()).toHaveLength(1);
    });

  it.each(['visibilitychange', 'pagehide', 'blur', 'lostpointercapture'])(
    'discards an unfinished lift on %s, including a delayed release, and accepts the next swipe', async kind => {
      mount();
      await flush();
      openRest();
      const layer = restLayer();
      finger('pointerDown', layer, 400, 600, 7);
      finger('pointerMove', layer, 400, 570, 7);
      finger('pointerMove', layer, 400, 220, 7);
      expect(restLift.get()).toBeGreaterThan(0.25);
      if (kind === 'visibilitychange') {
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        fireEvent(document, new Event(kind));
        visibility.mockReturnValue('visible');
        fireEvent(document, new Event(kind));
        visibility.mockRestore();
      } else if (kind === 'lostpointercapture') {
        fireEvent.lostPointerCapture(layer, {pointerId: 7, pointerType: 'touch'});
      } else fireEvent(window, new Event(kind));
      expect(restLift.get()).toBe(0);
      finger('pointerUp', layer, 400, 220, 7);
      expect(useRest.getState().active).toBe(true);
      swipe([600, 600], [600, 300], {pause: true});
      expect(useRest.getState().active).toBe(false);
      expect(screen.getByRole('main').closest('[inert]')).toBeNull();
    });

  it('releases a horizontal drag on app switch without paging and resumes the carousel timer', async () => {
    mount();
    await flush();
    openRest();
    await settle();
    const layer = restLayer();
    const shown = () => document.querySelector('[data-photo]')?.getAttribute('data-photo');
    const first = shown();
    expect(first).toBeTruthy();
    finger('pointerDown', layer, 800, 400, 7);
    finger('pointerMove', layer, 770, 400, 7);
    finger('pointerMove', layer, 250, 400, 7);
    fireEvent(window, new Event('blur'));
    finger('pointerUp', layer, 250, 400, 7);
    await settle();
    expect(shown()).toBe(first);
    advance(CAROUSEL_MS + 100);
    await settle();
    expect(shown()).not.toBe(first);
    swipe([600, 600], [600, 300], {pause: true});
    expect(useRest.getState().active).toBe(false);
  });

  it('recovers on a new primary touch even if WebKit sent no lifecycle or release event', async () => {
    mount();
    await flush();
    openRest();
    finger('pointerDown', restLayer(), 600, 400, 7);
    swipe([600, 600], [600, 300], {pause: true});
    expect(useRest.getState().active).toBe(false);
  });

  it('keeps the original lift when a second finger lands or a child hands capture to Ro', async () => {
    mount();
    await flush();
    openRest();
    const layer = restLayer();
    const child = document.getElementById('photo-view');
    if (!child) throw new Error('No photo layer');
    finger('pointerDown', child, 400, 600);
    finger('pointerMove', child, 400, 570);
    finger('pointerMove', layer, 400, 220);
    fireEvent.lostPointerCapture(child, {pointerId: 1, pointerType: 'touch'});
    fireEvent.pointerDown(layer, {pointerId: 2, pointerType: 'touch', isPrimary: false});
    fireEvent.lostPointerCapture(layer, {pointerId: 2, pointerType: 'touch'});
    expect(restLift.get()).toBeGreaterThan(0.25);
    finger('pointerUp', layer, 400, 220);
    expect(useRest.getState().active).toBe(false);
  });

  it('a lost night touch is not a tap when the finger lifts after resume', async () => {
    vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
    mount();
    await flush();
    openRest();
    const layer = restLayer();
    finger('pointerDown', layer, 600, 400, 7);
    fireEvent(window, new Event('pageshow'));
    finger('pointerUp', layer, 600, 400, 7);
    expect(restLayer().dataset.rest).toBe('night');
    tap(600, 400);
    expect(restLayer().dataset.rest).toBe('day');
  });

  it.each([[1024, 1.15], [1080, 0.68], [700, 0.8]])(
    'on a %i px frame Hjem lands before the lifted layer is removed, even if the stage is scaled by %f',
    async (viewport, scale) => {
      vi.stubGlobal('innerHeight', viewport);
      try {
        mount();
        await flush();
        openRest();
        const layer = restLayer();
        const height = 820;
        Object.defineProperty(layer, 'offsetHeight', {value: height});
        vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1180 * scale, height * scale));
        const start = 700 * scale;
        finger('pointerDown', layer, 400, start + TAP_SLOP * scale);
        finger('pointerMove', layer, 400, start);
        finger('pointerMove', layer, 400, start - height * scale * 0.5);
        expect(restLift.get()).toBeCloseTo(0.5);
        finger('pointerMove', layer, 400, start - height * scale * 0.92);
        expect(hjemScale(restLift.get())).toBe(1);
        finger('pointerUp', layer, 400, start - height * scale * 0.92);
        expect(useRest.getState().leave.by).toBe('swipe');
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  // »En hak til sidst« (owner, 30 Nov): Hjem's scale is sampled frame by frame (60 Hz) as Ro's exit spring
  // (SPRING.nav, from the finger's place and velocity) carries Ro away, at Hjem's edge (590 px from its centre). No
  // frame steps more than a pixel beyond the frame before it, and while Hjem is still scaled it never creeps by less
  // than a quarter pixel a frame: WebKit draws scaled text off the pixel grid, and a scale that creeps out and then
  // ends steps every glyph back onto it at rest.
  it('Hjem scales in without a step at the end: no jump, and no sub-pixel creep before it is itself', () => {
    const {omega} = springParams(SPRING.nav);
    const height = 820, edge = 590;
    const releases: [number, number][] = [[0.26, 0], [0.4, -0.6], [0.6, -1.5], [0.3, -3], [0.05, -0.6], [0.05, -3]];
    for (const [lift, velocity] of releases) {
      const x0 = height - lift * height, v0 = velocity * 1000;
      const at = (t: number) => -height + (x0 + (v0 + omega * x0) * t) * Math.exp(-omega * t);
      const scales = Array.from({length: 73}, (_, frame) => hjemScale(Math.min(1, Math.max(0, -at(frame / 60) /
        height))));
      const steps = scales.slice(1).map((scale, frame) => Math.abs(scale - (scales[frame] ?? 1)) * edge);
      const where = `released at ${String(lift)} with ${String(velocity)} px/ms`;
      steps.slice(1).forEach((step, frame) => {
        expect(step, `a step at frame ${String(frame + 2)}, ${where}`).toBeLessThanOrEqual((steps[frame] ?? 0) + 1);
      });
      const scaled = scales.map(scale => scale < 1);
      steps.forEach((step, frame) => {
        if (scaled[frame] && scaled[frame + 1]) {
          expect(step, `creeps at frame ${String(frame + 1)}, ${where}`).toBeGreaterThanOrEqual(0.25);
        }
      });
      expect(scales.at(-1), where).toBe(1);
    }
  });

  it('a short slow swipe springs back; a short throw opens', async () => {
    mount();
    await flush();
    openRest();
    swipe([600, 600], [600, 500], {pause: true});
    expect(useRest.getState().active).toBe(true);
    expect(targets()).toHaveLength(1);
    // 60 px in 48 ms: thrown.
    swipe([600, 600], [600, 540], {steps: 3});
    expect(useRest.getState().active).toBe(false);
  });

  it.each([0, 1])('opens from the whole lift even if WebKit delivers only %i move events', async steps => {
    mount();
    await flush();
    openRest();
    swipe([600, 600], [600, 300], {steps, pause: true});
    expect(useRest.getState().active).toBe(false);
    expect(screen.getByRole('main').closest('[inert]')).toBeNull();
  });

  it('counts the first move in a short throw, but never opens on a cancelled lift', async () => {
    mount();
    await flush();
    openRest();
    const layer = restLayer();
    finger('pointerDown', layer, 600, 600);
    advance(16);
    fireEvent.pointerCancel(layer, {pointerId: 1, pointerType: 'touch', clientX: 600, clientY: 210});
    expect(useRest.getState().active).toBe(true);
    swipe([600, 600], [600, 540], {steps: 1});
    expect(useRest.getState().active).toBe(false);
  });

  it('never treats a coalesced edge or sideways night gesture as a wake or a tap', async () => {
    vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
    mount();
    await flush();
    openRest();
    swipe([600, window.innerHeight - 20], [600, 100], {steps: 0});
    swipe([600, 400], [100, 400], {steps: 0});
    expect(restLayer().dataset.rest).toBe('night');
    swipe([600, 600], [600, 200], {steps: 0});
    expect(useRest.getState().active).toBe(false);
  });

  it.each(['tap', 'cancel', 'horizontal'])('settles the lift after a %s during spring-back', async next => {
    mount();
    await flush();
    openRest();
    MotionGlobalConfig.skipAnimations = false;
    try {
      const layer = restLayer();
      swipe([600, 600], [600, 490], {steps: 3, pause: true});
      expect(restLift.get()).toBeGreaterThan(0);
      finger('pointerDown', layer, 600, 400);
      if (next === 'horizontal') finger('pointerMove', layer, 520, 400);
      if (next === 'cancel') fireEvent.pointerCancel(layer, {pointerId: 1, pointerType: 'touch'});
      else finger('pointerUp', layer, next === 'horizontal' ? 520 : 600, 400);
      vi.useRealTimers();
      await waitFor(() => { expect(restLift.get()).toBe(0); }, {timeout: 1800});
      expect(useRest.getState().active).toBe(true);
    } finally {
      MotionGlobalConfig.skipAnimations = true;
    }
  });

  it('a swipe that starts in the bottom 40 pt (the iPad’s home gesture) never opens, nor taps', async () => {
    mount();
    await flush();
    openRest();
    swipe([600, window.innerHeight - 20], [600, 100], {pause: true});
    expect(useRest.getState().active).toBe(true);
    swipe([600, window.innerHeight - 20], [600, 100], {steps: 3});
    expect(useRest.getState().active).toBe(true);
  });

  it('measures the photo width once per swipe and picks up a resized stage on the next drag', async () => {
    mount();
    await flush();
    openRest();
    await settle();
    const carousel = document.querySelector('[data-photo]');
    const width = vi.fn(() => 1200);
    Object.defineProperty(carousel, 'offsetWidth', {get: width, configurable: true});
    const first = carousel?.getAttribute('data-photo');
    swipe([800, 400], [530, 400], {pause: true});
    await settle();
    expect(carousel?.getAttribute('data-photo')).toBe(first);
    expect(width).toHaveBeenCalledTimes(1);
    width.mockReturnValue(960);
    swipe([800, 400], [530, 400], {pause: true});
    await settle();
    expect(carousel?.getAttribute('data-photo')).not.toBe(first);
    expect(width).toHaveBeenCalledTimes(2);
  });

  it('a sideways swipe pages the photos and starts the 20 s again', async () => {
    mount();
    await flush();
    openRest();
    await settle();
    const shown = () => document.querySelector('[data-photo]')?.getAttribute('data-photo');
    const round = restRound();
    const key = (item: {id?: string; src: string} | undefined) => item?.id ?? item?.src;
    const first = shown();
    const second = round ? key(round.order[round.at + 1]) : undefined;
    const last = round ? key(round.order.at(-1)) : undefined;
    expect(second).toBeTruthy();
    advance(15_000);
    // To the next: the finger goes left past a quarter of the width.
    swipe([800, 400], [400, 400], {pause: true});
    await settle();
    expect(shown()).toBe(second);
    expect(useRest.getState().active).toBe(true);
    // Its 20 s start from the swipe (the old photo had 5 s left).
    advance(19_000);
    expect(shown()).toBe(second);
    // Back to the previous, and once more back: the round's last photo.
    swipe([300, 400], [700, 400], {pause: true});
    await settle();
    expect(shown()).toBe(first);
    swipe([300, 400], [360, 400], {steps: 2});
    await settle();
    expect(shown()).toBe(last);
    // A short slow drag stays.
    swipe([600, 400], [520, 400], {pause: true});
    await settle();
    expect(shown()).toBe(last);
  });

  it('does not rest while a timer has finished', async () => {
    mount([{id: 'done', name: ''}]);
    // The bridge's snapshot arrives over the websocket a moment later.
    advance(10);
    await flush();
    await flush();
    advance(IDLE_MS * 2);
    expect(photo()).toBeNull();
  });

  const cardOnRo = async () => {
    await calmIn();
    advance(2000);
    await flush();
    return document.querySelector('.group\\/rest[data-place=center] [data-rest-activity=timer]')?.textContent;
  };
  it('»Luk visning« on a finished timer lets the wall rest again, with »Tiden er gået« as Ro\'s small card', async () => {
    mount([{id: 'closed', name: 'Pasta'}]);
    advance(10);
    await flush();
    await flush();
    fireEvent.click(screen.getByRole('button', {name: 'Luk visning'}));
    advance(IDLE_MS + 100);
    expect(await cardOnRo()).toContain('Tiden er gået');
  });

  it('an alarm nobody answered holds the wall lit while the bell may ring, not all night; touched, it is there again',
    async () => {
      mount([{id: 'unheard', name: 'Pasta'}]);
      advance(10);
      await flush();
      await flush();
      expect(screen.getByRole('alertdialog', {name: 'Tiden er gået'})).toBeTruthy();
      advance(BELL_MAX_MS);
      await flush();
      expect(screen.getByRole('alertdialog', {name: 'Tiden er gået'})).toBeTruthy();
      advance(IDLE_MS + 100);
      expect(await cardOnRo()).toContain('Tiden er gået');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      fireEvent.click(openKey());
      await flush();
      expect(screen.getByRole('alertdialog', {name: 'Tiden er gået'})).toBeTruthy();
    });

  it('an open Svar never holds Ro back: Ro comes over it after three minutes, at night the night screen', async () => {
    mount();
    await flush();
    act(() => {
      useNav.getState().push('answers');
    });
    advance(IDLE_MS);
    await calmIn();
    expect(photo()).not.toBeNull();
  });

  it('an unreachable photo leaves the wall page’s fallback colour, the clock stays', async () => {
    photoAlbum.configured = false;
    mount();
    await flush();
    openRest();
    fireEvent.error(screen.getByAltText('Bjerglandskab ved en sø'));
    expect(screen.queryByAltText('Bjerglandskab ved en sø')).toBeNull();
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.04');
  });

  it('Ro’s music button: the room’s track with one play/pause key; a tap on the card wakes to Musik', async () => {
    mount();
    await flush();
    openRest();
    const open = screen.getByRole('button', {name: /^Åbn Musik · /});
    const player = open.closest<HTMLElement>('[data-rest-player]');
    if (!player) throw new Error('Ro has no music button');
    const card = within(player);
    expect(player.getAttribute('data-player-state')).toBe('playing');
    fireEvent.click(card.getByRole('button', {name: 'Pause'}));
    // The wish shows at once; HA's state confirms it; Ro stays.
    expect(card.getByRole('button', {name: 'Afspil'})).toBeTruthy();
    expect(lastFake?.calls.map(call => `${call.domain}.${call.service}`)).toContain('media_player.media_pause');
    expect(photo()).not.toBeNull();
    fireEvent.click(open);
    await flush();
    expect(useRest.getState().active).toBe(false);
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
  });

  it('Ro’s music button is hidden at night, as on the wall page', async () => {
    vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
    mount();
    await flush();
    openRest();
    expect(screen.queryByRole('button', {name: /^Åbn Musik/})).toBeNull();
  });

  it('web kiosk softens only the night photo without covering controls', async () => {
    const mock = vi.spyOn(kioskApi, 'getWebKioskSnapshot').mockReturnValue({
      available: true, enabled: true, wake: 'unavailable',
    });
    try {
      vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
      mount();
      await flush();
      openRest();
      expect(document.querySelector('[data-night-photo]')).toBeNull();
      tap(600, 400);
      expect(document.querySelector('[data-night-photo]')?.classList.contains('pointer-events-none')).toBe(true);
      expect(document.querySelector('[data-rest-player]')).not.toBeNull();
      advance(NIGHT_WAKE_MS);
      expect(document.querySelector('[data-night-photo]')).toBeNull();
    } finally {
      mock.mockRestore();
    }
  });

  it('at night (21–07) Ro is the night screen: no photo, no cards; a tap wakes Foto-Ro, not Hjem', async () => {
    vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
    mount();
    await flush();
    openRest();
    const night = document.querySelector('[data-rest=night]');
    expect(night).not.toBeNull();
    expect(screen.queryByAltText('Bjerglandskab ved en sø')).toBeNull();
    expect(document.getElementById('photo-clock')?.textContent).toBe('22.30');
    expect(document.querySelector('[data-rest-player]')).toBeNull();
    // A tap on the night face shows Foto-Ro; it never opens Hjem.
    tap(600, 400);
    expect(useRest.getState().active).toBe(true);
    expect(document.querySelector('[data-rest=day]')).not.toBeNull();
    expect(document.querySelector('[data-rest-player]')).not.toBeNull();
    // 30 quiet seconds later it is night again (the old wall page's rule); a touch starts the 30 s again.
    advance(NIGHT_WAKE_MS - 1000);
    fireEvent.pointerDown(document.body);
    advance(NIGHT_WAKE_MS - 1000);
    expect(document.querySelector('[data-rest=day]')).not.toBeNull();
    advance(1000);
    expect(document.querySelector('[data-rest=night]')).not.toBeNull();
    // Its screen-reader key does the same; then a deliberate second tap opens Hjem.
    fireEvent.click(screen.getByRole('button', {name: 'Vis Foto-Ro'}));
    expect(document.querySelector('[data-rest=day]')).not.toBeNull();
    tap(600, 400);
    expect(useRest.getState().active).toBe(false);
  });

  it('at night, Foto-Ro leaves as the photo: no night screen while Hjem opens', async () => {
    vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
    mount();
    await flush();
    openRest();
    tap(600, 400);
    expect(restLayer().dataset.rest).toBe('day');
    tap(600, 400);
    expect(useRest.getState().active).toBe(false);
    const leaving = document.querySelector<HTMLElement>('.group\\/rest[data-place=leaving]');
    expect(leaving?.dataset.rest).toBe('day');
    // Opened again, it is the night screen.
    openRest();
    expect(restLayer().dataset.rest).toBe('night');
  });

  it('Foto-Ro: the 168-px clock »12.04«, the date and the weather at the top right', async () => {
    mount();
    await flush();
    openRest();
    await flush();
    expect(document.getElementById('photo-clock')?.className).toContain('text-[168px]');
    const weather = document.querySelector('[data-rest-weather]');
    expect(weather?.textContent).toBe('7°Let skyet');
  });

  it('a running timer under an hour is the kitchen clock: its name, large digits and when it is done; it opens Timer', async () => {
    mount([], [{id: 'pasta', name: 'Pasta', seconds_left: 222, state: 'active', duration_seconds: 300}]);
    advance(10);
    await flush();
    await flush();
    openRest();
    await flush();
    const card = document.querySelector<HTMLElement>('[data-rest-activity=timer]');
    if (!card) throw new Error('no activity card');
    expect(card.getAttribute('data-kitchen-timer')).toBe('fresh');
    expect(card.textContent).toContain('Pasta');
    const time = card.querySelector('[data-clock-time]');
    expect(time?.textContent).toMatch(/^3:4\d$/);
    expect(time?.className).toContain('text-[150px]');
    expect(card.textContent).toMatch(/Færdig kl\. \d\d\.0[78]/);
    // Its words and a screen reader's are the same.
    expect(within(card).getByRole('button').getAttribute('aria-label')).toMatch(
      /^Åbn Timer · Pasta · 3:4\d · Færdig kl\. \d\d\.0[78]$/);
    // Only music and radio have a key; the activity card is one press that opens its page.
    expect(within(card).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(card).getByRole('button'));
    expect(useRest.getState().active).toBe(false);
    expect(currentScreen(useNav.getState())).toBe('timers');
  });

  it('without the link the kitchen clock says that its time is not current', async () => {
    mount([], [{id: 'pasta', name: 'Pasta', seconds_left: 222, state: 'active', duration_seconds: 300}]);
    advance(10);
    await flush();
    await flush();
    openRest();
    await flush();
    act(() => { lastFake?.setConnected(false); });
    await flush();
    const clock = document.querySelector('[data-kitchen-timer]');
    expect(clock?.getAttribute('data-kitchen-timer')).toBe('stale');
    expect(clock?.textContent).toContain('Ikke opdateret · Færdig kl.');
  });

  it('a paused timer says so, and a timer of more than an hour stays a small card', async () => {
    mount([], [
      {id: 'pasta', name: 'Pasta', seconds_left: 222, state: 'paused', duration_seconds: 300},
      {id: 'steg', name: 'Steg', seconds_left: 5400, state: 'active', duration_seconds: 5400},
    ]);
    advance(10);
    await flush();
    await flush();
    openRest();
    await flush();
    // The roast runs, so it is the first; nothing is shown large while the first has more than an hour left.
    expect(document.querySelector('[data-kitchen-timer]')).toBeNull();
    expect(card('timer').textContent).toContain('1 t 30 min');
    expect(card('timer').textContent).toContain('Steg · tæller ned');
    expect(card('timer-2').textContent).toContain('Pasta · på pause');
  });

  it('a closed alarm never takes the kitchen clock from the timer still running', async () => {
    mount([{id: 'pasta', name: 'Pasta'}],
      [{id: 'steg', name: 'Steg', seconds_left: 222, state: 'active', duration_seconds: 300}]);
    advance(10);
    await flush();
    await flush();
    fireEvent.click(screen.getByRole('button', {name: 'Luk visning'}));
    openRest();
    await flush();
    const big = document.querySelector('[data-kitchen-timer]');
    expect(big?.textContent).toContain('Steg');
  });

  it('at night the running timer is shown although another alarm was only closed', async () => {
    vi.setSystemTime(new Date('2026-11-06T21:30:00Z'));
    mount([{id: 'pasta', name: 'Pasta'}],
      [{id: 'steg', name: 'Steg', seconds_left: 222, state: 'active', duration_seconds: 300}]);
    advance(10);
    await flush();
    await flush();
    fireEvent.click(screen.getByRole('button', {name: 'Luk visning'}));
    openRest();
    await flush();
    expect(document.querySelector('[data-rest=night]')?.textContent).toContain('Steg');
  });

  it('a finished timer on Ro says »Tiden er gået« once (G7 #16)', async () => {
    mount([{id: 'done', name: 'Pasta'}]);
    advance(10);
    await flush();
    await flush();
    openRest();
    await flush();
    const card = document.querySelector<HTMLElement>('[data-rest-activity=timer]');
    if (!card) throw new Error('no activity card');
    // The primary line says it; the context is the timer's name only (it doubled before).
    expect(card.textContent.match(/tiden er gået/gi)).toHaveLength(1);
    expect(card.textContent).toContain('Pasta');
  });

  // Ro's activity cards, top to bottom (the old wall page's resource rail).
  const activities = () => [...document.querySelectorAll('[data-rest-activity]')]
    .map(node => node.getAttribute('data-rest-activity'));
  const card = (kind: string) => {
    const node = document.querySelector<HTMLElement>(`[data-rest-activity=${kind}]`);
    if (!node) throw new Error(`no ${kind} card`);
    return node;
  };
  const robotState = (state: string) => {
    act(() => {
      lastFake?.patch('vacuum.qrevo', state);
    });
  };

  it('shows what is going on, at most three cards: the timers first, then the robot, the car',
    async () => {
      mount([], [
        {id: 'pasta', name: 'Pasta', seconds_left: 222, state: 'active', duration_seconds: 300},
        {id: 'aeg', name: 'Æg', seconds_left: 400, state: 'active', duration_seconds: 480},
      ]);
      advance(10);
      await settle();
      robotState('paused');
      await settle();
      openRest();
      await settle();
      // The timers first, then the robot (the room's lights are no card on Ro).
      expect(activities()).toEqual(['timer', 'timer-2', 'robot']);
      expect(card('timer').querySelector('[data-clock-time]')?.textContent).toMatch(/^3:4\d$/);
      // The others stand beside the kitchen clock, over the music.
      expect(card('timer-2').parentElement?.querySelector('[data-rest-player]')).toBeTruthy();
      expect(card('timer-2').textContent).toContain('6:40');
      expect(card('timer-2').textContent).toContain('Æg · tæller ned');
      expect(card('robot').textContent).toContain('Rengøring på pause');
      fireEvent.click(within(card('timer-2')).getByRole('button'));
      expect(currentScreen(useNav.getState())).toBe('timers');
    });

  it('this room\'s lights on are no card on Ro (owner, 2 Dec: Lys is on Hjem); the other cards stay', async () => {
    mount();
    advance(10);
    await settle();
    openRest();
    await settle();
    // The kitchen's ceiling light is on (the fixture): no »Lys« widget on Ro.
    expect(activities()).toEqual([]);
    expect(document.querySelector('[data-rest-activity=lights]')).toBeNull();
    robotState('paused');
    await settle();
    expect(activities()).toEqual(['robot']);
  });

  it('the robot busy at its base (washing the mop) is a card; docked and charging is not', async () => {
    mount();
    advance(10);
    await settle();
    act(() => {
      lastFake?.patch('light.kokken_loft', 'off', {brightness: null});
    });
    openRest();
    await settle();
    expect(activities()).toEqual([]);
    const fake = lastFake;
    if (!fake) throw new Error('no fake');
    const base = fake.answer('podvoice.robot_panel_state') as {robots: {telemetry: unknown[]}[]};
    const robot = base.robots[0];
    if (!robot) throw new Error('no robot');
    const now = Date.now() / 1000;
    robot.telemetry = [...robot.telemetry,
      {key: 'status', value: 'washing_the_mop', unit: null, updatedAt: now - 5, stale: false}];
    fake.handle('podvoice.robot_panel_state', () => ({response: base}));
    act(() => {
      fake.pushAll('podvoice/robot_subscribe');
    });
    await settle();
    expect(activities()).toEqual(['robot']);
    expect(card('robot').textContent).toContain('Vasker moppe');
  });

  it('»Vælg musik« on Ro opens Find musik (G7: every »Vælg musik« does)', async () => {
    mount();
    await flush();
    act(() => {
      lastFake?.patch('media_player.kokkenalrum', 'idle', {media_title: undefined, media_artist: undefined,
        media_content_id: undefined});
      if (lastFake) transport.setHass(lastFake.hass);
      enterRest();
    });
    await flush();
    fireEvent.click(screen.getByRole('button', {name: 'Åbn Find musik · Vælg musik'}));
    await flush();
    expect(currentScreen(useNav.getState())).toBe('find');
  });

  it('dims at night (21–07 Copenhagen): only the clock', () => {
    expect(restClock(new Date('2026-11-23T20:30:00Z'))).toMatchObject({time: '21.30', night: true});
    expect(restClock(new Date('2026-11-23T05:59:00Z'))).toMatchObject({time: '06.59', night: true});
    expect(restClock(new Date('2026-11-23T06:00:00Z'))).toMatchObject({time: '07.00', night: false});
  });
  it('the shared album: the newest photo first, read when Ro opens and every 15 minutes; a new photo shows at once',
    async () => {
      // The 15-minute read is an interval.
      vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
      vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
      mount();
      await flush();
      openRest();
      await flush();
      const shown = () => document.querySelector('[data-photo]')?.getAttribute('data-photo');
      // With an album the stock photo never shows, not even before the album's first answer.
      expect(screen.queryByAltText('Bjerglandskab ved en sø')).toBeNull();
      await settle();
      expect(shown()).toBe('A-4');
      expect(screen.getAllByAltText('Billede fra HA podview').length).toBeGreaterThan(0);
      const reads = () => lastFake?.calls.filter(call => call.service === 'photos').length ?? 0;
      const opened = reads();
      expect(opened).toBeGreaterThan(0);
      // Ro's opening read asks the integration to poll iCloud (by day, at most every 5 minutes: photos.py).
      expect(lastFake?.calls.filter(call => call.service === 'photos' && call.data.opened === true)).toHaveLength(1);
      photoAlbum.add('A-new');
      advance(PHOTOS_REFRESH_MS);
      await settle();
      expect(reads()).toBe(opened + 1);
      // The 15-minute read brings the new photo: it shows at once, not after the photo on screen.
      expect(shown()).toBe('A-new');
      // The push: the integration's poll finds a photo (its sensor's revision changes) and Ro shows it at once,
      // without waiting for the 15-minute read or the carousel's 20 s.
      advance(5_000);
      photoAlbum.add('A-pushed');
      act(() => {
        photoAlbum.poll();
        if (lastFake) transport.setHass(lastFake.hass);
      });
      await settle();
      expect(reads()).toBe(opened + 2);
      expect(shown()).toBe('A-pushed');
      // Offline: a read that fails keeps the album, with no error on Ro.
      if (lastFake) lastFake.mode = 'refuse';
      advance(PHOTOS_REFRESH_MS);
      await settle();
      expect(shown()).toBeTruthy();
      expect(document.querySelector('[data-rest=day]')?.textContent).not.toMatch(/fejl|kunne ikke/i);
    });

  it('without an album link Ro keeps the panel\'s own photo', async () => {
    photoAlbum.configured = false;
    mount();
    await flush();
    openRest();
    await flush();
    await settle();
    expect(lastFake?.calls.some(call => call.service === 'photos')).toBe(true);
    expect(screen.getByAltText('Bjerglandskab ved en sø')).toBeTruthy();
  });

  // The lock (2.1.55): Ro must never be an invisible layer that takes taps. Every interrupted path ends with no Ro
  // that is a target unless it is the one shown.
  const restLayers = () => [...document.querySelectorAll<HTMLElement>('.group\\/rest')];
  const targets = () => restLayers().filter(node => node.style.pointerEvents !== 'none' && !node.closest('[inert]'));

  it('lock: »Åbn« on Ro mid-fade wakes it, and from that moment Ro takes no taps until it is gone', async () => {
    mount();
    await flush();
    openRest();
    fireEvent.click(openKey());
    expect(useRest.getState().active).toBe(false);
    expect(targets()).toEqual([]);
    vi.useRealTimers();
    await waitFor(() => {
      expect(restLayers()).toEqual([]);
    });
  });

  it('lock: the idle timer\'s Ro, then »Åbn«: the same', async () => {
    mount();
    await flush();
    advance(IDLE_MS);
    await calmIn();
    expect(targets()).toHaveLength(1);
    fireEvent.click(openKey());
    expect(targets()).toEqual([]);
  });

  it('lock: Ro, Hjem, Ro again within 3 s: one Ro, the shown one, is the only target', async () => {
    mount();
    await flush();
    openRest();
    fireEvent.click(openKey());
    advance(300);
    openRest();
    expect(useRest.getState().active).toBe(true);
    expect(targets()).toHaveLength(1);
    expect(targets()[0]?.dataset.place).toBe('center');
    fireEvent.click(openKey());
    expect(targets()).toEqual([]);
  });

  it('lock: a wake before Ro\'s photo is decoded means Ro never opens', async () => {
    mount();
    await flush();
    act(() => {
      enterRest();
      useRest.getState().wake();
    });
    advance(OPEN_WAIT_MS * 2);
    expect(useRest.getState().active).toBe(false);
    expect(restLayers()).toEqual([]);
  });

  it('lock: a sheet opened while Ro opens leaves no target behind it', async () => {
    mount();
    await flush();
    act(() => {
      enterRest();
      useNav.getState().push('lights');
    });
    advance(OPEN_WAIT_MS);
    fireEvent.click(openKey());
    expect(targets()).toEqual([]);
    expect(currentScreen(useNav.getState())).toBe('home');
  });

  it('the clock runs every minute, aligned to the minute, for as long as Ro is shown', async () => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:30Z'));
    mount();
    await flush();
    openRest();
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.04');
    advance(30_000);
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.05');
    advance(17 * 60_000);
    expect(document.getElementById('photo-clock')?.textContent).toBe('12.22');
  });

  it('Ro resumes on the photo it showed, for a full CAROUSEL_MS, then goes on with the same round', async () => {
    mount();
    await flush();
    openRest();
    await settle();
    const shown = () => document.querySelector('[data-photo]')?.getAttribute('data-photo');
    const key = (photo: {id?: string; src: string} | undefined) => photo?.id ?? photo?.src;
    advance(CAROUSEL_MS);
    const b = shown();
    const round = restRound();
    expect(round && key(round.order[round.at])).toBe(b);
    const c = round ? key(round.order[round.at + 1]) : undefined;
    expect(c).toBeTruthy();
    advance(5_000); // Part of B's turn has run.
    // B is on screen; Ro is left for Hjem.
    fireEvent.click(openKey());
    // Faking the timers again starts the fake clock at the real time: keep the test's own (11.04Z, daytime), or
    // after 22.00 Copenhagen time Ro reopens as the night screen without photos.
    const at = Date.now();
    vi.useRealTimers();
    await waitFor(() => {
      expect(restLayers()).toEqual([]);
    });
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    vi.setSystemTime(at);
    openRest();
    // B again at once, for a full turn from the reopening (not what was left of its old one), then C.
    expect(shown()).toBe(b);
    advance(CAROUSEL_MS - 1_000);
    expect(shown()).toBe(b);
    advance(1_000);
    expect(shown()).toBe(c);
  });

  // The wall's brightness has one rule in the integration (wall_screen.py); the panel asks it to send the level the
  // wall should have now whenever the iPad may have dropped it: load, reconnect, foreground, the night screen opening.
  // Owner, 3 Dec: the idle timer's way to Ro was a »bum« that grabbed the eye. It is one slow cross-fade now (CALM_IN,
  // opacity only), and it starts only over Ro's first photo, already shown; the moon key and the swipe are as before.
  describe('the idle timer\'s calm way in', () => {
    interface Played {layer: string | undefined; keyframes: unknown; options: unknown; photo: string | undefined;
      opacity: string | undefined}
    let played: Played[] = [];
    beforeEach(() => {
      played = [];
      // The layer's own animations (the opacity runs on WebKit's compositor: Element.animate), with what lies under
      // the layer at the moment each one starts.
      const {animate: real} = Element.prototype as {
        animate: (this: Element, ...args: Parameters<Element['animate']>) => Animation;
      };
      vi.spyOn(Element.prototype, 'animate').mockImplementation(function (this: Element, ...args) {
        if (this instanceof HTMLElement && this.classList.contains('group/rest')) {
          const shown = this.querySelector<HTMLElement>('[data-photo]')?.dataset.photo;
          const slide = shown ? this.querySelector<HTMLElement>(`[data-slide="${shown}"]`) : null;
          played.push({layer: this.dataset.arrival, keyframes: args[0], options: args[1],
            photo: slide?.dataset.decoded, opacity: slide?.querySelector('img')?.style.opacity});
        }
        return real.apply(this, args);
      });
      MotionGlobalConfig.skipAnimations = false;
    });
    afterEach(() => {
      MotionGlobalConfig.skipAnimations = true;
      vi.restoreAllMocks();
    });
    const layer = () => document.querySelector<HTMLElement>('.group\\/rest');
    const fadesIn = () => played.filter(item => JSON.stringify(item.keyframes).includes('"opacity"') &&
      /1\]?\}?$/.test(JSON.stringify((item.keyframes as {opacity?: unknown}).opacity)));

    it('is one slow cross-fade (1200 ms, ease-in-out, opacity only) that starts over the photo, already shown',
      async () => {
        mount();
        await flush();
        advance(IDLE_MS);
        await settle();
        // Ro is there, unseen and inert, while its photo fades in under it: no frame of ink or tone.
        expect(layer()?.dataset.arrival).toBe('held');
        expect(layer()?.hasAttribute('inert')).toBe(true);
        expect(screen.getByRole('main').closest('[inert]')).toBeNull();
        expect(fadesIn()).toEqual([]);
        advance(PHOTO_IN_MS);
        await settle();
        expect(layer()?.dataset.arrival).toBe('calm');
        expect(screen.getByRole('main', {hidden: true}).closest('[inert]')).toBeTruthy();
        const fades = fadesIn();
        expect(fades).toHaveLength(1);
        expect(fades[0]?.options).toMatchObject({duration: 1200, easing: 'cubic-bezier(0.45, 0, 0.55, 1)'});
        // Started with the photo decoded and shown under it.
        expect(fades[0]?.photo).toBe('true');
        expect(fades[0]?.opacity).toBe('1');
        // Opacity only: no slide, no scale.
        expect(played.some(item => /transform|"y"|scale/.test(JSON.stringify(item.keyframes)))).toBe(false);
        expect(CALM_IN).toEqual({type: 'tween', duration: 1.2, ease: [0.45, 0, 0.55, 1]});
        expect(photo()).not.toBeNull();
      });

    it('photo not ready: Hjem stays as it is, CALM_WAIT_MS at the most, then Ro fades in on its stand-in',
      async () => {
        // A photo that never finishes decoding (a slow net).
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() => new Promise<void>(() => undefined));
        mount();
        await flush();
        advance(IDLE_MS);
        await settle();
        expect(useRest.getState().active).toBe(false);
        expect(layer()).toBeNull();
        advance(CALM_WAIT_MS - 10);
        await settle();
        expect(layer()).toBeNull();
        advance(10);
        await settle();
        expect(useRest.getState().active).toBe(true);
        expect(layer()?.dataset.arrival).toBe('calm');
        const fades = fadesIn();
        expect(fades).toHaveLength(1);
        expect(fades[0]?.options).toMatchObject({duration: 1200, easing: 'cubic-bezier(0.45, 0, 0.55, 1)'});
        expect(photo()).not.toBeNull();
      });

    it('a touch on Hjem while it waits for its photo: Ro does not come', async () => {
      vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() => new Promise<void>(() => undefined));
      mount();
      await flush();
      advance(IDLE_MS + 1000);
      fireEvent.pointerDown(document.body);
      advance(CALM_WAIT_MS);
      await settle();
      expect(useRest.getState().active).toBe(false);
      expect(layer()).toBeNull();
    });

    it('the moon key is unchanged: Ro comes down on the navigation spring with its 400-ms dissolve', async () => {
      mount();
      await flush();
      fireEvent.click(screen.getByRole('button', {name: 'Gå til Ro'}));
      advance(OPEN_WAIT_MS);
      await settle();
      expect(layer()?.dataset.arrival).toBeUndefined();
      expect(layer()?.hasAttribute('inert')).toBe(false);
      const fades = fadesIn();
      expect(fades).toHaveLength(1);
      expect(fades[0]?.options).toMatchObject({duration: 400, easing: 'cubic-bezier(0.2, 0, 0, 1)'});
      expect(played.some(item => (item.options as {duration?: number}).duration === 1200)).toBe(false);
    });

    it('the idle timer\'s Ro leaves by the swipe exactly as before: lifted away, Hjem under it', async () => {
      mount();
      await flush();
      advance(IDLE_MS);
      await calmIn();
      swipe([600, 600], [600, 300], {pause: true});
      expect(useRest.getState().active).toBe(false);
      expect(useRest.getState().leave.by).toBe('swipe');
      expect(currentScreen(useNav.getState())).toBe('home');
      expect(targets()).toEqual([]);
    });
  });

  describe('the wall\'s brightness', () => {
    // A brightness push on the way back from the home screen froze the Companion app (6 Dec 2026): the page asks for
    // none, neither on load, nor on reconnect, nor on coming back, nor when the night screen opens.
    const syncs = () => (lastFake?.calls ?? []).filter(call => call.domain === 'notify' ||
      (call.domain === 'podvoice' && call.service === 'wall' && call.data.sync === true)).length;

    it('is never pushed by the page: load, reconnect, foreground, night screen', async () => {
      vi.setSystemTime(new Date('2026-11-23T21:30:00Z'));
      mount();
      await settle();
      act(() => {
        lastFake?.setConnected(false);
      });
      act(() => {
        lastFake?.setConnected(true);
      });
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await settle();
      openRest();
      await settle();
      expect(document.querySelector('[data-rest=night]')).not.toBeNull();
      expect(syncs()).toBe(0);
    });
  });
});

// The wall iPad (owner, 3 Dec): WebKit rejects decode() with an EncodingError for a photo that still loads. Ro's
// opening photo then counts as decoded once the image itself has loaded, and is never decoded again.
describe('decodePhoto when WebKit rejects decode()', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('falls back to the image\'s own load; a failed image is let go', async () => {
    const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(() =>
      Promise.reject(new DOMException('Invalid image request.', 'EncodingError')));
    const made: HTMLImageElement[] = [];
    const real = globalThis.Image;
    vi.stubGlobal('Image', class extends real {
      constructor() {
        super();
        Object.defineProperty(this, 'complete', {get: () => false, configurable: true});
        made.push(this);
      }
    });
    try {
      const loaded = decodePhoto('/api/podvoice/photos/R-1?authSig=1');
      await Promise.resolve();
      await Promise.resolve();
      const image = made[0];
      if (!image) throw new Error('no image');
      fireEvent.load(image);
      await loaded;
      // Counted as decoded: asked again, it is not decoded again.
      await decodePhoto('/api/podvoice/photos/R-1?authSig=1');
      expect(decode).toHaveBeenCalledTimes(1);
      const failed = decodePhoto('/api/podvoice/photos/R-2?authSig=1');
      await Promise.resolve();
      await Promise.resolve();
      const broken = made[1];
      if (!broken) throw new Error('no image');
      fireEvent.error(broken);
      await expect(failed).resolves.toBeUndefined();
      // Not counted: the next ask tries again.
      void decodePhoto('/api/podvoice/photos/R-2?authSig=1');
      expect(decode).toHaveBeenCalledTimes(3);
    } finally {
      resetRestRound();
      vi.unstubAllGlobals();
    }
  });
});

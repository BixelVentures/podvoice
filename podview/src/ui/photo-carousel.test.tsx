// Ro's carousel fed by the shared album (A-FotoRo, decided 11 Nov): a minute a photo (6 Dec; 20 s before) with a 1.2-s crossfade, the newest
// first then the rest at random without repeats; a photo added to the album comes next, a removed one leaves the
// round, the photo on screen stays; the next photo is fetched while this one shows; offline the last photo stays.
import {act, fireEvent, render, waitFor} from '@testing-library/react';
import {createRef} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {BACKDROP, blurBackdrop, CAROUSEL_MS, carouselOrder, FLIP, forgetSeen, mergeAlbum, PhotoCarousel, photoReady,
  seenTone, STAND_IN_MS} from './Rest';
import type {CarouselPager, RestPhoto} from './Rest';

const photo = (id: string, at: number, portrait = false): RestPhoto =>
  ({id, src: `/api/podvoice/photos/${id}?authSig=1`, alt: `Billede ${id}`, at, portrait});
const ALBUM = [photo('A-1', 1), photo('A-2', 2), photo('A-3', 3), photo('A-4', 4)];

describe('mergeAlbum', () => {
  it('keeps the photo on screen and puts the new ones next, newest first', () => {
    const order = carouselOrder(ALBUM, () => 0);
    const merged = mergeAlbum(order, 1, [...ALBUM, photo('A-5', 5), photo('A-6', 6)]);
    expect(merged.order[merged.at]?.id).toBe(order[1]?.id);
    expect(merged.order.slice(merged.at + 1, merged.at + 3).map(item => item.id)).toEqual(['A-6', 'A-5']);
    expect(merged.order).toHaveLength(6);
  });

  it('a removed photo leaves the round; removed while on screen, the next takes its place', () => {
    const order = carouselOrder(ALBUM, () => 0);
    const gone = order[1]?.id;
    const merged = mergeAlbum(order, 1, ALBUM.filter(item => item.id !== gone));
    expect(merged.order.map(item => item.id)).not.toContain(gone);
    expect(merged.order[merged.at]?.id).toBe(order[2]?.id);
  });

  it('a fresh URL for the same photo keeps its place; an album with nothing in common starts a new round', () => {
    const order = carouselOrder(ALBUM, () => 0);
    const resigned = ALBUM.map(item => ({...item, src: `${item.src}&again`}));
    const merged = mergeAlbum(order, 2, resigned);
    expect(merged.order.map(item => item.id)).toEqual(order.map(item => item.id));
    expect(merged.order[2]?.src).toContain('&again');
    const own = [{src: 'ambient.webp', alt: 'Bjerglandskab ved en sø'}];
    expect(mergeAlbum(own, 0, ALBUM).order[0]?.id).toBe('A-4');
  });
});

describe('PhotoCarousel', () => {
  const images: {src: string; onerror: (() => void) | null}[] = [];
  // Each <img> decodes when the test says so (decodes.get(id)?.()), or at once when `instant`.
  const decodes = new Map<string, () => void>();
  let instant = true;
  let decoding = 0;
  // The photos whose decode() WebKit rejects (an EncodingError) although the photo itself may still load.
  const rejecting = new Set<string>();
  const idOf = (src: string) => /photos\/([^?]+)/.exec(src)?.[1] ?? src;
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    images.length = 0;
    decodes.clear();
    rejecting.clear();
    instant = true;
    localStorage.clear();
    forgetSeen();
    decoding = 0;
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(function (this: HTMLImageElement) {
      decoding += 1;
      const id = idOf(this.getAttribute('src') ?? '');
      if (rejecting.has(id)) return Promise.reject(new DOMException('Invalid image request.', 'EncodingError'));
      if (instant) return Promise.resolve();
      return new Promise<void>(resolve => {
        decodes.set(id, resolve);
      });
    });
    vi.stubGlobal('Image', class {
      decoding = '';
      onerror: (() => void) | null = null;
      set src(value: string) {
        images.push(this);
        Object.defineProperty(this, 'url', {value, configurable: true});
      }
      get src() {
        return (this as unknown as {url?: string}).url ?? '';
      }
      removeAttribute(name: string) {
        if (name === 'src') Object.defineProperty(this, 'url', {value: undefined, configurable: true});
      }
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const shown = (container: HTMLElement) => container.querySelector('[data-photo]')?.getAttribute('data-photo');
  const slide = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-slide="${id}"]`);
  const picture = (container: HTMLElement, id: string) => slide(container, id)?.querySelector('img');
  const decode = async (id: string) => {
    await act(async () => {
      decodes.get(id)?.();
      await Promise.resolve();
    });
  };
  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
    });
  };

  it('does not force a layout read on opening or decode, but measures the first swipe', async () => {
    const pager = createRef<CarouselPager>();
    const widths = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1024);
    try {
      const {container} = render(<PhotoCarousel photos={ALBUM} pager={pager} />);
      await flush();
      expect(container.querySelectorAll('[data-decoded=true]')).toHaveLength(3);
      expect(widths).not.toHaveBeenCalled();
      act(() => {
        pager.current?.begin();
        pager.current?.move(-90);
      });
      expect(widths).toHaveBeenCalled();
      expect(slide(container, 'A-4')?.style.transform).toContain('-90.00px');
    } finally {
      widths.mockRestore();
    }
  });

  it('the newest first, the next decoded ahead, a minute each, every photo once a round, a new photo shows at once',
    async () => {
      const {container, rerender} = render(<PhotoCarousel photos={ALBUM} />);
      expect(shown(container)).toBe('A-4');
      const seen = [shown(container)];
      for (let step = 0; step < 3; step++) {
        await flush();
        const ahead = [...container.querySelectorAll<HTMLElement>('[data-slide][data-decoded=true]')]
          .map(item => item.dataset.slide);
        act(() => {
          vi.advanceTimersByTime(CAROUSEL_MS);
        });
        // The photo that comes was on the page and decoded while the last one showed.
        expect(ahead).toContain(shown(container));
        seen.push(shown(container));
      }
      expect(new Set(seen).size).toBe(4);
      // A photo added to the album shows at once (owner, 27 Nov), with its own minute; the round goes on after it.
      rerender(<PhotoCarousel photos={[...ALBUM, photo('A-9', 9)]} />);
      expect(shown(container)).toBe('A-9');
      act(() => {
        vi.advanceTimersByTime(CAROUSEL_MS - 1);
      });
      expect(shown(container)).toBe('A-9');
      // The same album read again (new signatures) is no new photo.
      const now = shown(container);
      rerender(<PhotoCarousel photos={[...ALBUM, photo('A-9', 9)].map(item => ({...item, src: `${item.src}&x=1`}))} />);
      expect(shown(container)).toBe(now);
    });

  it('before any photo is known the stand-in is the calm grey, never the ink; the photo fades in over it', async () => {
    // A moon press right after a reload (owner, 2 Dec): nothing seen, nothing decoded yet.
    instant = false;
    const {container} = render(<PhotoCarousel photos={ALBUM} />);
    const root = container.querySelector<HTMLElement>('[data-photo]');
    expect(root?.className).toContain('bg-pv-ink-3');
    expect(root?.className.split(' ')).not.toContain('bg-pv-ink');
    // No tone of its own yet: the slide is transparent over the grey, its photo hidden until decoded.
    expect(slide(container, 'A-4')?.style.backgroundColor).toBe('');
    expect(picture(container, 'A-4')?.style.opacity).toBe('0');
    await decode('A-4');
    await flush();
    expect(picture(container, 'A-4')?.style.opacity).toBe('1');
    expect(picture(container, 'A-4')?.className).toContain('transition-opacity');
  });

  it('a portrait stands on its blurred copy from the first paint: a small canvas, never a blur on the photo', () => {
    // The wall iPad's freeze (30 Nov): a live blur over each full photo was the heaviest layer on the page.
    const {container} = render(<PhotoCarousel photos={[photo('P-1', 1, true)]} />);
    expect(container.querySelectorAll('img')).toHaveLength(1);
    const back = container.querySelector('canvas[aria-hidden=true]');
    expect(back?.getAttribute('width')).toBe(String(BACKDROP.width));
    expect(container.innerHTML).not.toContain('blur-');
    // The copy and its photo are one slide: they move and fade as one.
    expect(back?.parentElement).toBe(container.querySelector('img')?.parentElement);
  });

  it('the backdrop is blurred once in the canvas: a hard edge becomes a soft ramp, darkened like the old blur', () => {
    // 2.1.79 scaled a 36×25 copy up unblurred: its pixels showed as coarse blocks (owner, 2 Dec).
    const {width, height} = BACKDROP;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) data.set(i % width < width / 2 ? [0, 0, 0, 255] : [255, 255, 255, 255],
      i * 4);
    blurBackdrop({data, width, height});
    const row = Array.from({length: width}, (_, x) => data[(Math.floor(height / 2) * width + x) * 4] ?? 0);
    const steps = row.slice(1).map((value, x) => Math.abs(value - (row[x] ?? 0)));
    // Spread over the old blur's width (sigma 5 px here, 40 px on the stage), never a step of a block.
    expect(Math.max(...steps)).toBeLessThan(255 / (2 * BACKDROP.sigma));
    expect(steps.filter(step => step > 0).length).toBeGreaterThan(4 * BACKDROP.sigma);
    expect(Math.max(...row)).toBe(Math.round(255 * (1 - BACKDROP.darken)));
    expect(data[3]).toBe(255);
  });

  it('both neighbours are decoded ahead and on the page, three photos at most; a swipe mounts nothing', () => {
    // The owner's swipe »hakker« (30 Nov): the previous photo was mounted and decoded as the finger started.
    const pager = createRef<CarouselPager>();
    const {container} = render(<PhotoCarousel photos={ALBUM} pager={pager} />);
    expect(container.querySelectorAll('img')).toHaveLength(3);
    // Each one's own element is decoded as it mounts, before any finger moves towards it.
    expect(decoding).toBe(3);
    const before = [...container.querySelectorAll('img')];
    act(() => {
      pager.current?.begin();
      pager.current?.move(-200);
      pager.current?.move(200);
    });
    expect([...container.querySelectorAll('img')]).toEqual(before);
  });

  it('decodes both neighbours without reading landscape pixels back on Ro’s opening frame', async () => {
    instant = false;
    const {container} = render(<PhotoCarousel photos={ALBUM} />);
    const photos = [...container.querySelectorAll<HTMLImageElement>('[data-slide] img')];
    expect(photos).toHaveLength(3);
    const draws = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    try {
      for (const img of photos) {
        Object.defineProperties(img, {naturalWidth: {value: 1440}, naturalHeight: {value: 1000}});
        await decode(idOf(img.src));
        expect(img.style.opacity).toBe('1');
      }
      expect(draws).not.toHaveBeenCalled();
      // Not while the move that brought Ro is still landing.
      await act(async () => { await vi.advanceTimersByTimeAsync(STAND_IN_MS - 50); });
      expect(draws).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      // Only the visible landscape needs a stand-in for a future visit.
      expect(draws).toHaveBeenCalled();
      const canvases = new Set(draws.mock.contexts);
      expect(canvases.size).toBe(1);
    } finally {
      draws.mockRestore();
    }
  });

  it('swiped again and again (children at the wall), at most five photos stay decoded; one that leaves lets go',
    async () => {
      // The wall's WebView was killed on memory with Ro shown (2 Dec): every photo a swipe passes must be let go. While
      // someone flips, the photos two away are decoded too (owner, 2 Dec: no black when the children flip fast): five.
      vi.useRealTimers();
      const pager = createRef<CarouselPager>();
      const album = [...ALBUM, photo('P-5', 5, true), photo('A-6', 6), photo('P-7', 7, true)];
      const {container} = render(<PhotoCarousel photos={album} pager={pager} />);
      const seen = new Set<HTMLImageElement>();
      for (let swipe = 0; swipe < 12; swipe++) {
        const before = shown(container);
        container.querySelectorAll('img').forEach(img => seen.add(img));
        act(() => {
          pager.current?.begin();
          pager.current?.move(swipe % 3 === 2 ? 900 : -900);
          pager.current?.release(swipe % 3 === 2 ? 2 : -2);
        });
        await waitFor(() => {
          expect(shown(container)).not.toBe(before);
        });
        const slides = [...container.querySelectorAll('[data-slide]')];
        expect(slides.length).toBeLessThanOrEqual(5);
        for (const slide of slides) {
          expect(slide.querySelectorAll('img')).toHaveLength(1);
          expect(slide.querySelectorAll('canvas').length).toBeLessThanOrEqual(1);
        }
      }
      container.querySelectorAll('img').forEach(img => seen.add(img));
      const gone = [...seen].filter(img => !img.isConnected);
      expect(gone.length).toBeGreaterThan(0);
      expect(gone.filter(img => img.hasAttribute('src'))).toEqual([]);
      // Only the window holds a picture: at most five, none of them outside it.
      expect(container.querySelectorAll('img[src]').length).toBeLessThanOrEqual(5);
      expect(images.filter(image => image.src.includes('/photos/'))).toEqual([]);
    });

  it('offline: a photo that cannot be fetched is skipped and the last one shown stays, with no error', () => {
    const {container} = render(<PhotoCarousel photos={ALBUM} />);
    expect(shown(container)).toBe('A-4');
    // Every next photo fails to fetch (no network): the carousel stays on the one it has.
    for (let step = 0; step < 3; step++) {
      const ahead = [...container.querySelectorAll<HTMLElement>('[data-slide]')]
        .filter(item => item.dataset.slide !== 'A-4');
      for (const item of ahead) {
        const img = item.querySelector('img');
        if (img) fireEvent.error(img);
      }
    }
    act(() => {
      vi.advanceTimersByTime(CAROUSEL_MS * 3);
    });
    expect(shown(container)).toBe('A-4');
    expect(container.textContent).toBe('');
  });
  it('a photo shows only once its own <img> is decoded; until then its blurred copy and tone stand in, never the ink',
    async () => {
      // Ro's first open showed black before the photo popped in (owner, 2 Dec).
      instant = false;
      localStorage.setItem('podview.ro.seen', JSON.stringify({'A-4': {tone: 'rgb(120, 90, 60)',
        blur: 'data:image/jpeg;base64,AAAA'}}));
      forgetSeen();
      const {container} = render(<PhotoCarousel photos={ALBUM} />);
      await flush();
      expect(shown(container)).toBe('A-4');
      expect(slide(container, 'A-4')?.dataset.decoded).toBe('false');
      expect(picture(container, 'A-4')?.style.opacity).toBe('0');
      // Its copy from an earlier showing (drawn into the backdrop) and its tone stand in.
      expect(slide(container, 'A-4')?.style.backgroundColor).toBe('rgb(120, 90, 60)');
      expect(images.map(image => image.src)).toContain('data:image/jpeg;base64,AAAA');
      // A photo never seen stands on the tone of the photo on screen.
      const others = [...container.querySelectorAll<HTMLElement>('[data-slide]')]
        .filter(item => item.dataset.slide !== 'A-4');
      expect(others).toHaveLength(2);
      for (const item of others) expect(item.style.backgroundColor).toBe('rgb(120, 90, 60)');
      await decode('A-4');
      expect(slide(container, 'A-4')?.dataset.decoded).toBe('true');
      expect(picture(container, 'A-4')?.style.opacity).toBe('1');
      // It fades in over the stand-in (a compositor-only opacity transition), never pops.
      expect(picture(container, 'A-4')?.className).toContain('transition-opacity');
      expect(seenTone('A-4')).toBe('rgb(120, 90, 60)');
    });

  it('a swipe towards a photo not decoded yet still moves; the stand-in shows, then the photo when decoded',
    async () => {
      instant = false;
      localStorage.setItem('podview.ro.seen', JSON.stringify({'A-4': {tone: 'rgb(10, 80, 140)', blur: 'data:x'}}));
      forgetSeen();
      const pager = createRef<CarouselPager>();
      const {container} = render(<PhotoCarousel photos={ALBUM} pager={pager} />);
      await decode('A-4');
      const next = [...container.querySelectorAll<HTMLElement>('[data-slide]')]
        .find(item => item.dataset.slide !== 'A-4' && item.style.backgroundColor !== '');
      const id = next?.dataset.slide ?? '';
      expect(next?.dataset.decoded).toBe('false');
      act(() => {
        pager.current?.begin();
        pager.current?.move(-300);
      });
      const toward = [...container.querySelectorAll<HTMLElement>('[data-slide]')]
        .find(item => item.style.opacity === '1' && item.dataset.slide !== 'A-4');
      expect(toward?.style.transform).toMatch(/translate3d\(\d/);
      const towardId = toward?.dataset.slide ?? '';
      // On screen beside the photo: its picture waits (opacity 0) on the tone, never on the ink.
      expect(picture(container, towardId)?.style.opacity).toBe('0');
      expect(slide(container, towardId)?.style.backgroundColor).toBe('rgb(10, 80, 140)');
      await decode(towardId);
      expect(picture(container, towardId)?.style.opacity).toBe('1');
      expect(id).not.toBe('');
    });

  it('flipped faster than photos decode: each new photo stands on the last tone shown, never on the ink', async () => {
    vi.useRealTimers();
    instant = false;
    // The photo Ro opens on (the newest) was seen before; none of the others ever decodes here.
    localStorage.setItem('podview.ro.seen', JSON.stringify({'A-7': {tone: 'rgb(200, 150, 100)', blur: 'data:x'}}));
    forgetSeen();
    const pager = createRef<CarouselPager>();
    const album = [...ALBUM, photo('A-5', 5), photo('A-6', 6), photo('A-7', 7)];
    const {container} = render(<PhotoCarousel photos={album} pager={pager} />);
    expect(shown(container)).toBe('A-7');
    for (let swipe = 0; swipe < 4; swipe++) {
      const before = shown(container);
      act(() => {
        pager.current?.begin();
        pager.current?.move(-900);
        pager.current?.release(-2);
      });
      await waitFor(() => {
        expect(shown(container)).not.toBe(before);
      });
      expect(slide(container, String(shown(container)))?.dataset.decoded).toBe('false');
      // Every slide on the page, the photo on screen too, stands on the last tone shown.
      for (const item of container.querySelectorAll<HTMLElement>('[data-slide]')) {
        expect(item.style.backgroundColor).toBe('rgb(200, 150, 100)');
      }
    }
  });

  it('while someone flips, the photos two away are decoded too and kept unseen; after the flipping only ±1 stay',
    async () => {
      vi.useRealTimers();
      const flip = FLIP.ms;
      FLIP.ms = 200;
      try {
        const pager = createRef<CarouselPager>();
        const album = [...ALBUM, photo('A-5', 5), photo('A-6', 6), photo('A-7', 7)];
        const {container} = render(<PhotoCarousel photos={album} pager={pager} />);
        expect(container.querySelectorAll('[data-slide]')).toHaveLength(3);
        const before = shown(container);
        act(() => {
          pager.current?.begin();
          pager.current?.move(-900);
          pager.current?.release(-2);
        });
        await waitFor(() => {
          expect(shown(container)).not.toBe(before);
        });
        const slides = [...container.querySelectorAll<HTMLElement>('[data-slide]')];
        expect(slides).toHaveLength(5);
        // The two away are decoded on the page but not drawn.
        expect(slides.filter(item => item.style.visibility === 'hidden')).toHaveLength(2);
        // The photo just left is a neighbour now: it keeps its picture (it can come back within one swipe).
        expect(picture(container, String(before))?.getAttribute('src')).toContain(`/${String(before)}?`);
        await waitFor(() => {
          expect(container.querySelectorAll('[data-slide]')).toHaveLength(3);
        });
      } finally {
        FLIP.ms = flip;
      }
    });
  // The wall iPad (owner, 3 Dec): several photos showed only their backdrop or tone, never the photo. WebKit rejects
  // img.decode() with an EncodingError where the photo still loads, and that rejection fires no error event.
  describe('decode() rejected (WebKit)', () => {
    // An <img> is still loading until the test settles it (jsdom calls every image complete, with no pixels).
    const own = (name: string) => Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, name);
    const kept = {complete: own('complete'), naturalWidth: own('naturalWidth')};
    beforeEach(() => {
      Object.defineProperty(HTMLImageElement.prototype, 'complete', {get: () => false, configurable: true});
      Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', {get: () => 0, configurable: true});
    });
    afterEach(() => {
      for (const [name, descriptor] of Object.entries(kept)) {
        if (descriptor) Object.defineProperty(HTMLImageElement.prototype, name, descriptor);
      }
    });
    const settled = (img: HTMLImageElement, pixels: boolean) => {
      Object.defineProperty(img, 'complete', {value: true, configurable: true});
      Object.defineProperty(img, 'naturalWidth', {value: pixels ? 2048 : 0, configurable: true});
      Object.defineProperty(img, 'naturalHeight', {value: pixels ? 1536 : 0, configurable: true});
    };

    it('the photo still loads: it shows (its load event), once', async () => {
      rejecting.add('A-4');
      const decoded = vi.fn();
      const {container} = render(<PhotoCarousel photos={ALBUM} />);
      await flush();
      // Before the fix: hidden for good (opacity 0 over its stand-in).
      expect(slide(container, 'A-4')?.dataset.decoded).toBe('false');
      const img = picture(container, 'A-4');
      if (!img) throw new Error('no img');
      img.addEventListener('load', decoded);
      settled(img, true);
      fireEvent.load(img);
      await flush();
      expect(slide(container, 'A-4')?.dataset.decoded).toBe('true');
      expect(picture(container, 'A-4')?.style.opacity).toBe('1');
      // A second load (the same photo again) changes nothing: done runs once.
      fireEvent.load(img);
      await flush();
      expect(decoded).toHaveBeenCalledTimes(2);
      expect(slide(container, 'A-4')?.dataset.decoded).toBe('true');
    });

    it('the photo had already loaded when decode() rejected: it shows at once', async () => {
      rejecting.add('A-4');
      Object.defineProperty(HTMLImageElement.prototype, 'complete', {get: () => true, configurable: true});
      Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', {get: () => 2048, configurable: true});
      const {container} = render(<PhotoCarousel photos={ALBUM} />);
      await flush();
      await flush();
      expect(slide(container, 'A-4')?.dataset.decoded).toBe('true');
      expect(picture(container, 'A-4')?.style.opacity).toBe('1');
    });

    it('the photo itself fails: it is skipped and the carousel goes on to the next', async () => {
      rejecting.add('A-4');
      const {container} = render(<PhotoCarousel photos={ALBUM} />);
      await flush();
      expect(shown(container)).toBe('A-4');
      const img = picture(container, 'A-4');
      if (!img) throw new Error('no img');
      settled(img, false);
      fireEvent.error(img);
      await flush();
      // Skipped: another photo is on screen, decoded, and the failed one has left the page.
      expect(shown(container)).not.toBe('A-4');
      expect(slide(container, 'A-4')).toBeNull();
      expect(slide(container, String(shown(container)))?.dataset.decoded).toBe('true');
      act(() => {
        vi.advanceTimersByTime(CAROUSEL_MS * 4);
      });
      expect(slide(container, 'A-4')).toBeNull();
    });

    it('no slide stays hidden once its photo has an outcome, whatever decode() did (a round of mixed photos)',
      async () => {
        // Every photo's decode() rejects; each one's own image then loads or fails. Within one tick of that outcome a
        // slide is either shown (data-decoded true, opacity 1) or gone: never left at opacity 0.
        for (const item of ALBUM) rejecting.add(String(item.id));
        const fails = new Set(['A-2']);
        const outcome = new WeakSet<HTMLImageElement>();
        const {container} = render(<PhotoCarousel photos={ALBUM} />);
        for (let step = 0; step < ALBUM.length * 2; step++) {
          await flush();
          // A failed photo's place is taken by another photo, which mounts and then gets its own outcome.
          for (let pass = 0; pass < 3; pass++) {
            for (const item of container.querySelectorAll<HTMLElement>('[data-slide]')) {
              const img = item.querySelector('img');
              const id = item.dataset.slide ?? '';
              if (!img || outcome.has(img)) continue;
              outcome.add(img);
              settled(img, !fails.has(id));
              fireEvent[fails.has(id) ? 'error' : 'load'](img);
            }
            await flush();
          }
          for (const item of container.querySelectorAll<HTMLElement>('[data-slide]')) {
            const img = item.querySelector('img');
            if (!img || !outcome.has(img)) continue;
            expect(item.dataset.decoded, item.dataset.slide).toBe('true');
            expect(img.style.opacity).toBe('1');
          }
          expect(container.querySelectorAll('[data-slide][data-decoded=true]').length).toBeGreaterThan(0);
          expect(shown(container)).not.toBe('A-2');
          act(() => {
            vi.advanceTimersByTime(CAROUSEL_MS);
          });
        }
      });

    it('photoReady: decode(), else the image\'s own load or error; never stuck on a rejection', async () => {
      const image = document.createElement('img');
      image.setAttribute('src', '/api/podvoice/photos/B-1?authSig=1');
      rejecting.add('B-1');
      const loaded = photoReady(image);
      await Promise.resolve();
      await Promise.resolve();
      fireEvent.load(image);
      await expect(loaded).resolves.toBeUndefined();
      const broken = document.createElement('img');
      broken.setAttribute('src', '/api/podvoice/photos/B-2?authSig=1');
      rejecting.add('B-2');
      const failed = photoReady(broken);
      await Promise.resolve();
      await Promise.resolve();
      fireEvent.error(broken);
      await expect(failed).rejects.toThrow('photo');
      rejecting.clear();
      await expect(photoReady(image)).resolves.toBeUndefined();
    });
  });
});

describe('Ro’s pace (owner, 6 Dec: Frameo style)', () => {
  it('shows each photo for one minute', () => {
    expect(CAROUSEL_MS).toBe(60_000);
  });
});

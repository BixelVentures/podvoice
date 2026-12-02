// Ro's carousel fed by the shared album (A-FotoRo, decided 11 Nov): 20 s a photo with a 1.2-s crossfade, the newest
// first then the rest at random without repeats; a photo added to the album comes next, a removed one leaves the
// round, the photo on screen stays; the next photo is fetched while this one shows; offline the last photo stays.
import {act, render, waitFor} from '@testing-library/react';
import {createRef} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {BACKDROP, blurBackdrop, CAROUSEL_MS, carouselOrder, mergeAlbum, PhotoCarousel} from './Rest';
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
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
    images.length = 0;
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

  it('the newest first, the next fetched ahead, 20 s each, every photo once a round, a new photo shows at once', () => {
    const {container, rerender} = render(<PhotoCarousel photos={ALBUM} />);
    expect(shown(container)).toBe('A-4');
    const seen = [shown(container)];
    for (let step = 0; step < 3; step++) {
      const ahead = images.at(-1)?.src;
      act(() => {
        vi.advanceTimersByTime(CAROUSEL_MS);
      });
      // The photo that comes was fetched while the last one showed.
      expect(ahead).toContain(`/${String(shown(container))}?`);
      seen.push(shown(container));
    }
    expect(new Set(seen).size).toBe(4);
    // A photo added to the album shows at once (owner, 27 Nov), with its own 20 s; the round goes on after it.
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
    expect(images.map(image => image.src)).toHaveLength(2);
    const before = [...container.querySelectorAll('img')];
    act(() => {
      pager.current?.begin();
      pager.current?.move(-200);
      pager.current?.move(200);
    });
    expect([...container.querySelectorAll('img')]).toEqual(before);
  });

  it('swiped again and again (children at the wall), at most three photos stay decoded; one that leaves lets go',
    async () => {
      // The wall's WebView was killed on memory with Ro shown (2 Dec): every photo a swipe passes must be let go.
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
        expect(slides.length).toBeLessThanOrEqual(3);
        for (const slide of slides) {
          expect(slide.querySelectorAll('img')).toHaveLength(1);
          expect(slide.querySelectorAll('canvas').length).toBeLessThanOrEqual(1);
        }
      }
      container.querySelectorAll('img').forEach(img => seen.add(img));
      const gone = [...seen].filter(img => !img.isConnected);
      expect(gone.length).toBeGreaterThan(0);
      expect(gone.filter(img => img.hasAttribute('src'))).toEqual([]);
      // The photos fetched ahead: only the two neighbours on screen now still hold a picture.
      expect(images.filter(image => image.src !== '').length).toBeLessThanOrEqual(2);
    });

  it('offline: a photo that cannot be fetched is skipped and the last one shown stays, with no error', () => {
    const {container} = render(<PhotoCarousel photos={ALBUM} />);
    expect(shown(container)).toBe('A-4');
    // Every next photo fails to fetch (no network): the carousel stays on the one it has.
    for (let step = 0; step < 3; step++) {
      act(() => {
        images.at(-1)?.onerror?.();
      });
    }
    act(() => {
      vi.advanceTimersByTime(CAROUSEL_MS * 3);
    });
    expect(shown(container)).toBe('A-4');
    expect(container.textContent).toBe('');
  });
});

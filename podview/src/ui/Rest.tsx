// A-FotoRo and Foto-Nat's pieces (design canvas »PodView Retninger«): the photo carousel under its scrims, the
// 168-px clock with the date, the weather at the top right, the glass cards (notifications on the left, music always
// on the right; only music and radio have a play/pause/stop key, the rest keep the arrow), the tap ripple, and the
// night screen (black, the clock and the weather in dim warm red, a running timer as a dim pill, no photo, no cards,
// no animation). Presentational: the screen gives the words and the presses.
import {animate, motion, useReducedMotion} from 'motion/react';
import type {AnimationPlaybackControls} from 'motion/react';
import {useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState} from 'react';
import type {PointerEvent as ReactPointerEvent, ReactNode, Ref} from 'react';
import {flushSync} from 'react-dom';
import {SPRING, TRANSITION} from '../lib/motion/tokens';
import {pressable, TapButton} from './Button';
import {pageStep} from './rest-gesture';
import {ClockTime} from './ClockTime';
import {GlideGroup, GlideText} from './GlideText';
import {Glyph} from './glyphs';
import type {FilledName, GlyphName} from './glyphs';
import {cx} from './tv';

// The canvas's text shadow on the photo.
const SHADOW = '[text-shadow:0_1px_10px_rgba(0,0,0,.45)]';

export interface RestPhoto {
  src: string;
  alt: string;
  /** When it was taken or added (ms): the newest come first. */
  at?: number;
  /** A stable id (the album's asset id): the same photo keeps its place when the album is read again. */
  id?: string;
  /** The album's own word on its shape, until the image itself has loaded. */
  portrait?: boolean;
}

const photoKey = (photo: RestPhoto) => photo.id ?? photo.src;

/** The carousel's order (decided 11 Nov): newest first, then the rest at random, none repeated in a round. */
export function carouselOrder(photos: readonly RestPhoto[], random: () => number = Math.random): RestPhoto[] {
  if (photos.length < 2) return [...photos];
  const sorted = [...photos].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const [newest, ...rest] = sorted;
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const a = rest[i];
    const b = rest[j];
    if (a && b) [rest[i], rest[j]] = [b, a];
  }
  return newest ? [newest, ...rest] : rest;
}

/**
 * The album read again (every 15 min, or »Hent nu«): the photo on screen stays, a new photo comes next (the newest
 * first), a removed one leaves the round, and the rest keep their places. An album that shares nothing with the
 * round (the first read after the panel's own photo) starts a new round.
 */
export function mergeAlbum(order: readonly RestPhoto[], at: number, photos: readonly RestPhoto[],
  random: () => number = Math.random): {order: RestPhoto[]; at: number} {
  const byKey = new Map(photos.map(photo => [photoKey(photo), photo]));
  const known = new Set(order.map(photoKey));
  const kept: RestPhoto[] = [];
  let before = 0;
  order.forEach((photo, index) => {
    const fresh = byKey.get(photoKey(photo));
    if (!fresh) return;
    if (index < at) before += 1;
    kept.push(fresh);
  });
  if (kept.length === 0) return {order: carouselOrder(photos, random), at: 0};
  const added = photos.filter(photo => !known.has(photoKey(photo))).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const current = order[at];
  const stays = current !== undefined && byKey.has(photoKey(current));
  // The photo on screen stays and the new ones follow it; else the new ones (or the next) take its place.
  const cut = stays ? before + 1 : before;
  return {order: [...kept.slice(0, cut), ...added, ...kept.slice(cut)], at: stays ? before : Math.min(before,
    kept.length + added.length - 1)};
}

/**
 * A photo added to the album while the carousel runs is shown at once (its cross-fade starts now, with its own minute),
 * not after the photo on screen: someone just added it and looks at the wall. The first album (nothing shared with the
 * round) is not a new photo.
 */
export function showNew(before: CarouselRound, merged: {order: RestPhoto[]; at: number}):
  {order: RestPhoto[]; at: number} {
  const known = new Set(before.order.map(photoKey));
  if (!merged.order.some(photo => known.has(photoKey(photo)))) return merged;
  const first = merged.order.findIndex(photo => !known.has(photoKey(photo)));
  return first < 0 ? merged : {...merged, at: first};
}

// One minute a photo, a photo frame's calm pace (owner, 6 Dec: »følge Frameo stil«; was 20 s).
export const CAROUSEL_MS = 60_000;
export const CROSSFADE_S = 1.2;

/**
 * The photo carousel: one photo a minute (CAROUSEL_MS) with a 1.2-s crossfade, in carouselOrder; the next photo is fetched while
 * this one shows. A photo that cannot be loaded (offline) is skipped and the last one shown stays, with no error;
 * before any photo is known (Ro opened by the moon key right after a reload) a calm warm grey (pv-ink-3) stands in,
 * never the ink (owner, 2 Dec), and the photo fades in over it. A new album (mergeAlbum) keeps the order; a new
 * photo in it shows at once (showNew), and the round goes on after it.
 *
 * A horizontal swipe pages it (owner, 28 Nov; `pager`): the photo follows the finger with the next (or the previous)
 * beside it; let go past a quarter of the width or thrown, it pages on the navigation spring with the finger's
 * velocity, else it springs back. The minute starts again from the release. Each photo is one slide with its own
 * backdrop, as a photo frame pages (Frameo, Apple Photos): a page slides the slides and a crossfade fades them, so a
 * backdrop always moves and fades with its photo and nothing switches when a page lands or a crossfade ends.
 *
 * Never black (owner, 2 Dec: »værre end en billig Frameo«): a slide shows its photo only once that very <img> is
 * decoded (img.decode(), or loaded when WebKit rejects the decode: photoReady); until then it shows what is already
 * there, the photo's blurred copy from an earlier showing (`seen`, kept over a reload) or the backdrop colour of the
 * photo on screen, and the photo fades in over it (200 ms).
 * The neighbours (±1, and ±2 while someone flips) are mounted and decoded ahead, so a swipe never decodes; a photo
 * that can come back within one swipe keeps its picture, and at most five photos are decoded (the wall iPad's memory):
 * a photo that leaves the window lets go of its picture at once. A portrait's backdrop is a small blurred copy of it,
 * drawn once and scaled up, never a live blur filter on the full photo. Reduced motion: the neighbour cross-fades in
 * place of the slide.
 */
export interface CarouselRound {
  order: readonly RestPhoto[];
  at: number;
}

/** A horizontal drag on the carousel (the screen owns the touch and decides its axis). */
export interface CarouselPager {
  /** A horizontal drag starts: the minute's hold, a crossfade or a page in flight completes at once. */
  begin: () => void;
  /** The finger's offset (px; negative towards the next photo). */
  move: (dx: number) => void;
  /** Let go with the finger's velocity (px/ms): it pages (or springs back), and the minute starts again. `page` false
   *  (a cancelled touch) never pages. */
  release: (vx: number, page?: boolean) => void;
}

// A photo out of sight is drawn at .001, never 0: WebKit keeps the pixels of a layer it still draws.
const WAITING = 0.001;

interface Layer {
  photo: RestPhoto;
  key: string;
}

// A portrait's backdrop: the photo drawn cover-wise into a small canvas of the stage's shape (an eighth of it),
// blurred once and darkened there, then scaled up to the stage. The look of the old live blur (until 2.1.79: the photo
// at 110 %, `blur-2xl` = 40 px, `brightness-75`) at the canvas's scale: zoom 1.1, sigma 5 px (40 px / 8), darken
// .25. A canvas of a few dozen pixels scaled up unblurred (2.1.79) showed its pixels as coarse blocks.
export const BACKDROP = {width: 148, height: 103, zoom: 1.1, sigma: 5, darken: 0.25};

/** Three box blurs each way (a Gaussian of `sigma`), darkened; edges clamped. In place on RGBA pixels. */
export function blurBackdrop(pixels: {data: Uint8ClampedArray; width: number; height: number}, sigma = BACKDROP.sigma,
  darken = BACKDROP.darken) {
  const {data, width, height} = pixels;
  const radius = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
  const span = 2 * radius + 1;
  const line = new Float32Array(Math.max(width, height));
  const pass = (lines: number, length: number, lineStep: number, stride: number) => {
    for (let at = 0; at < lines; at++) {
      const start = at * lineStep;
      for (let channel = 0; channel < 3; channel++) {
        for (let i = 0; i < length; i++) line[i] = data[start + i * stride + channel] ?? 0;
        const value = (i: number) => line[Math.min(length - 1, Math.max(0, i))] ?? 0;
        let sum = 0;
        for (let i = -radius; i <= radius; i++) sum += value(i);
        for (let i = 0; i < length; i++) {
          data[start + i * stride + channel] = sum / span;
          sum += value(i + radius + 1) - value(i - radius);
        }
      }
    }
  };
  for (let round = 0; round < 3; round++) {
    pass(height, width, width * 4, 4);
    pass(width, height, 4, width * 4);
  }
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (data[i] ?? 0) * (1 - darken);
    data[i + 1] = (data[i + 1] ?? 0) * (1 - darken);
    data[i + 2] = (data[i + 2] ?? 0) * (1 - darken);
  }
}

export function drawBackdrop(canvas: HTMLCanvasElement, photo: HTMLImageElement) {
  const {naturalWidth: width, naturalHeight: height} = photo;
  if (!width || !height) return;
  try {
    const context = canvas.getContext('2d', {willReadFrequently: true});
    if (!context) return;
    const ratio = canvas.width / canvas.height;
    const cover = width / height > ratio ? {w: height * ratio, h: height} : {w: width, h: width / ratio};
    const w = cover.w / BACKDROP.zoom;
    const h = cover.h / BACKDROP.zoom;
    context.imageSmoothingQuality = 'high';
    context.drawImage(photo, (width - w) / 2, (height - h) / 2, w, h, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    blurBackdrop(pixels);
    context.putImageData(pixels, 0, 0);
  } catch {
    // A photo the canvas may not read: the stand-in stays under it.
  }
}

// What a photo looked like, for the photos Ro showed last (also over a reload, in localStorage): its tone (the mean of
// its backdrop) and its blurred copy (the backdrop as a small JPEG). A slide whose photo is not decoded yet shows this
// instead of the grey stand-in; the tone of the photo on screen stands in for a photo never seen.
interface Seen {
  tone: string;
  blur: string;
}
const SEEN_STORE = 'podview.ro.seen';
export const SEEN_MAX = 24;
const seen = new Map<string, Seen>();
let seenRead = false;
function seenPhotos(): Map<string, Seen> {
  if (seenRead) return seen;
  seenRead = true;
  try {
    const stored = JSON.parse(localStorage.getItem(SEEN_STORE) ?? '{}') as Record<string, Partial<Seen>>;
    for (const [key, value] of Object.entries(stored)) {
      if (typeof value.tone === 'string' && typeof value.blur === 'string') {
        seen.set(key, {tone: value.tone, blur: value.blur});
      }
    }
  } catch {
    // Nothing kept (or not readable): the tone of the photo on screen, or the grey stand-in.
  }
  return seen;
}
/** A photo's tone from an earlier showing (`rgb(…)`), if Ro has shown it. */
export const seenTone = (key: string) => seenPhotos().get(key)?.tone;
/** Forget what Ro has seen (tests). */
export function forgetSeen() {
  seen.clear();
  seenRead = false;
}

function remember(key: string, canvas: HTMLCanvasElement) {
  try {
    const context = canvas.getContext('2d', {willReadFrequently: true});
    if (!context) return;
    const {data} = context.getImageData(0, 0, canvas.width, canvas.height);
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      sum[0] = (sum[0] ?? 0) + (data[i] ?? 0);
      sum[1] = (sum[1] ?? 0) + (data[i + 1] ?? 0);
      sum[2] = (sum[2] ?? 0) + (data[i + 2] ?? 0);
    }
    const pixels = Math.max(1, data.length / 4);
    const [r, g, b] = sum.map(value => Math.round(value / pixels));
    const photos = seenPhotos();
    photos.delete(key);
    photos.set(key, {tone: `rgb(${String(r)}, ${String(g)}, ${String(b)})`,
      blur: canvas.toDataURL('image/jpeg', 0.7)});
    for (const old of photos.keys()) {
      if (photos.size <= SEEN_MAX) break;
      photos.delete(old);
    }
    localStorage.setItem(SEEN_STORE, JSON.stringify(Object.fromEntries(photos)));
  } catch {
    // A photo the canvas may not read, or no room: the tone of the photo on screen stands in.
  }
}

/** Once shown, a landscape's tone and blurred copy can stand in for its next visit. */
export function rememberPhoto(key: string, photo: HTMLImageElement) {
  if (seenPhotos().has(key) || typeof document === 'undefined') return;
  const canvas = document.createElement('canvas');
  canvas.width = BACKDROP.width;
  canvas.height = BACKDROP.height;
  drawBackdrop(canvas, photo);
  remember(key, canvas);
}

// The blurred copy from an earlier showing, drawn into a slide's backdrop until its own photo is decoded.
function drawSeen(canvas: HTMLCanvasElement, key: string) {
  const blur = seenPhotos().get(key)?.blur;
  if (!blur || typeof Image === 'undefined') return;
  const copy = new Image();
  copy.onload = () => {
    if (canvas.dataset.drawn === 'photo') return;
    canvas.getContext('2d', {willReadFrequently: true})?.drawImage(copy, 0, 0, canvas.width, canvas.height);
    canvas.dataset.drawn = 'seen';
  };
  copy.src = blur;
}

/**
 * A photo ready to show: its decode() resolved, or, when decode() rejects, the image's own outcome. WebKit rejects
 * decode() with an EncodingError where the image itself still loads (its src changed while it decoded, a large photo,
 * memory pressure), and that rejection fires no error event: the photo then counts as ready once it has loaded with
 * pixels (complete and naturalWidth > 0, or its load event). It rejects only when the image itself fails (its error
 * event, or complete with no pixels).
 */
export function photoReady(image: HTMLImageElement): Promise<void> {
  const loaded = () => new Promise<void>((resolve, reject) => {
    if (image.complete) {
      if (image.naturalWidth > 0) resolve();
      else reject(new Error('photo'));
      return;
    }
    const settle = (ok: boolean) => () => {
      image.removeEventListener('load', onLoad);
      image.removeEventListener('error', onError);
      if (ok) resolve();
      else reject(new Error('photo'));
    };
    const onLoad = settle(true);
    const onError = settle(false);
    image.addEventListener('load', onLoad);
    image.addEventListener('error', onError);
  });
  return typeof image.decode === 'function' ? image.decode().catch(loaded) : loaded();
}

export interface PreparedPhoto {
  image: HTMLImageElement;
  ready: Promise<void>;
  decoded: boolean;
}
type TakeOpening = (key: string, src: string) => PreparedPhoto | undefined;

// A spring still creeps for about its own length after it looks landed; the pixel read waits it out.
export const STAND_IN_MS = 2 * SPRING.nav.duration * 1000;

interface SlideProps {
  takeOpening?: TakeOpening | undefined;
  layerKey: string;
  photo: RestPhoto;
  portrait: boolean;
  /** Its own <img> is decoded: the photo shows (it fades in over what stood in for it). */
  decoded: boolean;
  /** What stands in until then: its own tone, else the tone of the photo on screen. */
  tone: string | undefined;
  shown: boolean;
  dim: boolean;
  slideRef: (node: HTMLDivElement | null) => (() => void) | undefined;
  onDecoded: (key: string, portrait: boolean, tone: string | undefined) => void;
  onGone: (key: string) => void;
  onFail: (key: string) => void;
}

// One photo's slide: the backdrop canvas (the blurred copy, also what stands in while the photo decodes) and the photo.
// The photo is decoded on its own element (img.decode(), off the main thread) as the slide mounts, ahead of any swipe
// towards it; the backdrop is drawn from it only then (a drawImage of an undecoded photo decodes on the main thread).
// A slide that leaves lets go of its picture at once: WebKit keeps a decoded picture for as long as an element holds
// it, and a removed <img> holds it until the collector gets to it (the wall's WebView was killed on memory, 2 Dec).
// Removing src fires no error.
function Slide({layerKey, photo, portrait, decoded, tone, shown, dim, slideRef, onDecoded, onGone, onFail,
  takeOpening}: SlideProps) {
  const calls = useRef({onDecoded, onGone, onFail});
  useLayoutEffect(() => {
    calls.current = {onDecoded, onGone, onFail};
  });
  // A decoded landscape covers its whole backdrop. Only make its future stand-in if the
  // photo actually comes into view, once the move and its spring's tail are over. Reading two neighbours'
  // pixels back from the GPU during Ro's first frame blocks WebKit. Portraits need their
  // side fill immediately, even while still neighbours.
  const source = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!shown || !decoded || portrait || seenPhotos().has(layerKey)) return;
    const timer = window.setTimeout(() => {
      const element = source.current;
      if (!element?.naturalWidth || element.naturalHeight > element.naturalWidth) return;
      rememberPhoto(layerKey, element);
      calls.current.onDecoded(layerKey, false, seenTone(layerKey));
    }, STAND_IN_MS);
    return () => { window.clearTimeout(timer); };
  }, [layerKey, shown, decoded, portrait]);
  const backdrop = useRef<HTMLCanvasElement | null>(null);
  const backdropRef = useCallback((canvas: HTMLCanvasElement | null) => {
    backdrop.current = canvas;
    if (canvas) drawSeen(canvas, layerKey);
  }, [layerKey]);
  // Adopt the already decoded element before paint. Neither setting src again nor copying a decoded flag
  // onto a different element guarantees WebKit can show that element on the first frame.
  const src = photo.src;
  useLayoutEffect(() => {
    const canvas = backdrop.current;
    if (!canvas) return;
    const prepared = takeOpening?.(layerKey, src);
    const element = prepared?.image ?? document.createElement('img');
    if (!prepared) {
      element.decoding = 'async';
      element.src = src;
    }
    element.style.opacity = prepared?.decoded ? '1' : '0';
    canvas.after(element);
    source.current = element;
    let live = true;
    const done = () => {
      if (!live) return;
      // Seen before, its kept copy is already the backdrop: no drawing on the main thread while a finger may move.
      if (element.naturalHeight > element.naturalWidth && !seenPhotos().has(layerKey)) {
        drawBackdrop(canvas, element);
        canvas.dataset.drawn = 'photo';
        remember(layerKey, canvas);
      }
      calls.current.onDecoded(layerKey, element.naturalHeight > element.naturalWidth, seenTone(layerKey));
    };
    // decode() resolves, or (rejected while the photo itself loads) the image's own outcome: loaded, it shows; failed,
    // it is skipped (onFail, also by its error event). Never left hidden on a rejection alone (owner, 3 Dec).
    const fail = () => {
      if (live) calls.current.onFail(layerKey);
    };
    element.addEventListener('error', fail);
    if (prepared?.decoded || (!prepared && typeof element.decode !== 'function')) done();
    else (prepared?.ready ?? photoReady(element)).then(done, fail);
    return () => {
      live = false;
      source.current = null;
      element.removeEventListener('error', fail);
      element.remove();
      element.removeAttribute('src');
      calls.current.onGone(layerKey);
    };
  }, [layerKey, src, takeOpening]);
  const image = (more: string) => cx('pointer-events-none absolute inset-0 size-full max-w-none',
    dim && 'brightness-25 saturate-60', more);
  const classes = image(cx(portrait ? 'object-contain' : 'object-cover', 'transition-opacity duration-200 ease-out'));
  useLayoutEffect(() => {
    const element = source.current;
    if (!element) return;
    element.className = classes;
    element.alt = shown ? photo.alt : '';
    if (shown) element.removeAttribute('aria-hidden');
    else element.setAttribute('aria-hidden', 'true');
    if (decoded) element.style.opacity = '1';
  }, [layerKey, src, takeOpening, classes, shown, photo.alt, decoded]);
  return (
    <div ref={slideRef} data-slide={layerKey} data-decoded={decoded ? 'true' : 'false'}
      className="pointer-events-none absolute inset-0 will-change-transform"
      style={tone ? {backgroundColor: tone} : undefined}>
      <canvas ref={backdropRef} width={BACKDROP.width} height={BACKDROP.height} aria-hidden="true"
        className={image('')} />
    </div>
  );
}

// While someone flips (a page within the last FLIP.ms), the photos two away are decoded too.
export const FLIP = {ms: 3_000};

export function PhotoCarousel({photos, dim = false, still = false, resume, onRound, onShown, pager, takeOpening}: {
  takeOpening?: TakeOpening;
  photos: readonly RestPhoto[];
  dim?: boolean; still?: boolean;
  /** The round to resume (kept by the screen while the carousel is away): it opens on that round's photo, with its
   * a minute from zero, and goes on in that order. An album read meanwhile is merged in (mergeAlbum). */
  resume?: CarouselRound | null;
  /** The round as it changes (each step, each new album), for a later `resume`. */
  onRound?: (round: CarouselRound) => void;
  /** The photo on screen is decoded (its own <img>) and shows: for a screen that waits for it (Ro's calm way in). */
  onShown?: (key: string) => void;
  /** The screen's handle on a horizontal swipe. */
  pager?: Ref<CarouselPager>;
}) {
  const reduced = useReducedMotion() ?? false;
  const [round, setRound] = useState(() => (resume && resume.order.length > 0
    ? mergeAlbum(resume.order, resume.at, photos) : {order: carouselOrder(photos), at: 0}));
  const report = useRef(onRound);
  useEffect(() => {
    report.current = onRound;
  });
  useEffect(() => {
    report.current?.(round);
  }, [round]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const fail = (key: string) => {
    setFailed(current => new Set(current).add(key));
  };
  const key = photos.map(photo => `${photoKey(photo)} ${photo.src}`).join('\n');
  const last = useRef(key);
  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    setRound(current => showNew(current, mergeAlbum(current.order, current.at, photos)));
    // A new read is a new chance for a photo that failed (back online).
    setFailed(new Set());
    // Only a new album reorders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const {order} = round;
  const usable = order.filter(photo => !failed.has(photoKey(photo)));
  const current = order[round.at];
  const at = current && !failed.has(photoKey(current)) ? usable.indexOf(current) : Math.min(
    order.slice(0, round.at).filter(photo => !failed.has(photoKey(photo))).length, usable.length - 1);
  const count = usable.length;
  const index = Math.max(0, Math.min(at, count - 1));
  const photo = usable[index] ?? null;
  const next = count > 1 ? usable[(index + 1) % count] : undefined;
  const previous = count > 1 ? usable[(index - 1 + count) % count] : undefined;
  const album = useRef(photos);
  useEffect(() => {
    album.current = photos;
  });
  // A swipe holds the minute while the finger is down; its release starts it again.
  const [holding, setHolding] = useState(false);
  const following = usable[at + 1];
  const followingKey = following ? photoKey(following) : '';
  useEffect(() => {
    if (still || holding || usable.length < 2) return;
    const timer = window.setTimeout(() => {
      // A round ends: a new random round (the newest first again).
      if (!followingKey) {
        setRound({order: carouselOrder(album.current), at: 0});
        setFailed(new Set());
      } else {
        setRound(state => {
          const found = state.order.findIndex(item => photoKey(item) === followingKey);
          return found < 0 ? state : {...state, at: found};
        });
      }
    }, CAROUSEL_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [at, followingKey, usable.length, still, holding]);
  // The album's own word on a photo's shape until its image is decoded, then the image's.
  const [portraits, setPortraits] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  // The photos whose own <img> is decoded (Slide): only those show; the rest show what stands in for them.
  const [decoded, setDecoded] = useState<ReadonlySet<string>>(() => new Set());
  // Each photo's tone once decoded (from `seen` before that): what stands in for a photo not decoded yet.
  const [tones, setTones] = useState<ReadonlyMap<string, string>>(() => new Map());
  const onDecoded = useCallback((layerKey: string, tall: boolean, tone: string | undefined) => {
    setDecoded(set => (set.has(layerKey) ? set : new Set(set).add(layerKey)));
    setPortraits(map => (map.get(layerKey) === tall ? map : new Map(map).set(layerKey, tall)));
    if (tone) setTones(map => (map.get(layerKey) === tone ? map : new Map(map).set(layerKey, tone)));
  }, []);
  const onGone = useCallback((layerKey: string) => {
    setDecoded(set => {
      if (!set.has(layerKey)) return set;
      const left = new Set(set);
      left.delete(layerKey);
      return left;
    });
  }, []);
  // Someone flips (owner, 2 Dec: the children flip fast): for FLIP.ms after a page the photos two away are decoded
  // too.
  const [flipping, setFlipping] = useState(false);
  const flipTimer = useRef(0);
  useEffect(() => () => {
    window.clearTimeout(flipTimer.current);
  }, []);
  const flipped = () => {
    setFlipping(true);
    window.clearTimeout(flipTimer.current);
    flipTimer.current = window.setTimeout(() => {
      setFlipping(false);
    }, FLIP.ms);
  };

  // The photo shown and the one it crossfades from (none after a page: the swipe already moved it away).
  const shownKey = photo ? photoKey(photo) : null;
  const [shown, setShown] = useState<RestPhoto | null>(photo);
  const [leaving, setLeaving] = useState<RestPhoto | null>(null);
  const [entering, setEntering] = useState<string | null>(null);
  const [paged, setPaged] = useState<string | null>(null);
  if ((shown ? photoKey(shown) : null) !== shownKey) {
    const byPage = paged !== null && paged === shownKey;
    setShown(photo);
    setLeaving(byPage ? null : shown);
    setEntering(byPage ? null : shownKey);
    setPaged(null);
  }
  const leavingKey = leaving ? photoKey(leaving) : null;
  const nextKey = next ? photoKey(next) : null;
  const previousKey = previous ? photoKey(previous) : null;
  const portrait = (item: RestPhoto) => portraits.get(photoKey(item)) ?? item.portrait ?? false;
  const toneOf = (layerKey: string) => tones.get(layerKey) ?? seenTone(layerKey);
  // A photo never seen stands on the tone of the photo on screen, or (that one not decoded either, a fast flip) of
  // the last photo that was; before any, the grey stand-in under the slides: never the ink.
  const shownTone = shownKey ? toneOf(shownKey) : undefined;
  const [lastTone, setLastTone] = useState(shownTone);
  if (shownTone && shownTone !== lastTone) setLastTone(shownTone);
  const standIn = shownTone ?? lastTone;
  const shownReport = useRef(onShown);
  useEffect(() => {
    shownReport.current = onShown;
  });
  const shownDecoded = shownKey !== null && decoded.has(shownKey);
  useEffect(() => {
    if (shownDecoded && shownKey) shownReport.current?.(shownKey);
  }, [shownDecoded, shownKey]);

  // The window on the page: the photo, the one a crossfade leaves, the neighbours (decoded ahead, so a swipe never
  // waits), and while someone flips the photos two away. At most five photos, so at most five decoded pictures.
  const around = (offset: number) => (count > 1 ? usable[(((index + offset) % count) + count) % count] : undefined);
  const layers: Layer[] = [];
  for (const item of [leaving, photo, next, previous, flipping ? around(2) : undefined,
    flipping ? around(-2) : undefined]) {
    if (item && !layers.some(layer => layer.key === photoKey(item))) layers.push({photo: item, key: photoKey(item)});
  }
  // In a fixed order (z-index, set in paint, says which is on top): a page never moves a layer in the DOM, which
  // would make WebKit build its layer and draw its picture again as the page lands.
  layers.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  // Drawn straight to the DOM (no render per frame): the finger's offset and the crossfade's progress.
  const root = useRef<HTMLDivElement>(null);
  const slides = useRef(new Map<string, HTMLElement>());
  const drag = useRef(0);
  const fade = useRef(1);
  const fading = useRef<AnimationPlaybackControls | null>(null);
  const settle = useRef<{controls: AnimationPlaybackControls; finish: () => void} | null>(null);
  const roles = useRef({current: shownKey, leaving: leavingKey, next: nextKey, previous: previousKey, reduced});
  // The finger and the release spring use one stage width. Reading offsetWidth
  // after writing transforms on every move can force synchronous layout in WebKit.
  const swipeWidth = useRef(0);
  const paint = useCallback(() => {
    const {current: shownNow, leaving: leavingNow, next: nextNow, previous: previousNow, reduced: still} =
      roles.current;
    // A centred photo and a dissolve need no geometry. Reading offsetWidth in
    // this layout effect would force layout of the newly mounted Ro before paint.
    const dx = drag.current;
    const width = dx === 0 ? 0 : swipeWidth.current;
    const p = width > 0 ? Math.min(1, Math.abs(dx) / width) : 0;
    const toward = dx < 0 ? nextNow : dx > 0 ? previousNow : null;
    const side = dx < 0 ? 1 : -1;
    for (const [layerKey, slide] of slides.current) {
      let x = 0, opacity = WAITING, z = 0;
      // The photos two away are decoded but not drawn: they become a neighbour when a page lands.
      const drawn = layerKey === shownNow || layerKey === nextNow || layerKey === previousNow ||
        layerKey === leavingNow;
      if (layerKey === shownNow) {
        x = still ? 0 : dx;
        opacity = still ? fade.current * (1 - p) : fade.current;
        z = 2;
      } else if (layerKey === toward && p > 0) {
        // The neighbour slides in beside it, its backdrop with it; reduced motion: it waits under the fading photo.
        x = still ? 0 : side * width + dx;
        opacity = 1;
        z = still ? 1 : 3;
      } else if (layerKey === leavingNow) {
        opacity = 1;
        z = 1;
      }
      slide.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
      slide.style.opacity = String(opacity);
      slide.style.zIndex = String(z);
      slide.style.visibility = drawn ? 'visible' : 'hidden';
    }
  }, []);
  useLayoutEffect(() => {
    roles.current = {current: shownKey, leaving: leavingKey, next: nextKey, previous: previousKey, reduced};
    paint();
  });
  // A new photo crossfades in over the one it follows (1.2 s), or over the stand-in; a page has none.
  useLayoutEffect(() => {
    if (!entering) {
      fade.current = 1;
      return;
    }
    fade.current = 0;
    paint();
    const controls = animate(0, 1, {duration: reduced ? 0.15 : CROSSFADE_S, ease: 'easeInOut', onUpdate: value => {
      fade.current = value;
      paint();
    }, onComplete: () => {
      fade.current = 1;
      setLeaving(null);
      setEntering(null);
    }});
    fading.current = controls;
    return () => {
      controls.stop();
      if (fading.current === controls) fading.current = null;
    };
  }, [entering, reduced, paint]);

  const step = (to: string) => {
    setPaged(to);
    setRound(state => {
      const found = state.order.findIndex(item => photoKey(item) === to);
      return found < 0 ? state : {...state, at: found};
    });
  };
  useImperativeHandle(pager, () => ({
    begin: () => {
      // A crossfade completes at once; a page in flight lands; a spring back is caught where it is.
      if (fading.current) {
        fading.current.stop();
        fading.current = null;
        fade.current = 1;
        setLeaving(null);
        setEntering(null);
      }
      settle.current?.finish();
      const width = root.current?.offsetWidth ?? 0;
      swipeWidth.current = width > 0 ? width : window.innerWidth;
      setHolding(true);
    },
    move: dx => {
      const width = swipeWidth.current;
      // One photo has nowhere to go: it gives a little and comes back.
      drag.current = roles.current.next ? dx : Math.sign(dx) * Math.min(width * 0.1, Math.abs(dx) * 0.2);
      paint();
    },
    release: (vx, page = true) => {
      setHolding(false);
      const width = swipeWidth.current;
      const {next: nextNow, previous: previousNow, reduced: still} = roles.current;
      const direction = page && nextNow ? pageStep(drag.current, vx, width) : 0;
      const to = direction === 1 ? nextNow : direction === -1 ? previousNow : null;
      const target = to ? -direction * width : 0;
      const done = () => {
        settle.current = null;
        drag.current = 0;
        if (to) {
          // The neighbour is the photo now, in the same frame (it is already drawn where it lands).
          flushSync(() => {
            step(to);
            flipped();
          });
        }
        paint();
      };
      const controls = animate(drag.current, target, {
        ...(still ? TRANSITION.reduced : {...TRANSITION.nav, velocity: vx * 1000}),
        onUpdate: value => {
          drag.current = value;
          paint();
        },
        onComplete: done,
      });
      settle.current = {controls, finish: () => {
        controls.stop();
        if (to) done();
        else settle.current = null;
      }};
    },
  }));

  // One stable ref for every slide (its key is on the node): it is held while mounted, never let go and taken again.
  const slideRef = useCallback((node: HTMLDivElement | null) => {
    const layerKey = node?.dataset.slide;
    if (!node || layerKey === undefined) return;
    slides.current.set(layerKey, node);
    return () => {
      if (slides.current.get(layerKey) === node) slides.current.delete(layerKey);
    };
  }, []);
  return (
    <div ref={root} className="pointer-events-none absolute inset-0 -z-2 overflow-hidden bg-pv-ink-3"
      aria-hidden={!photo} data-photo={shownKey ?? undefined}>
      {/* A slide per photo: a portrait stands whole on a blurred, darkened copy of itself, and the two move and fade
          as one; until the photo is decoded, the copy (or a tone) stands in. */}
      {layers.map(layer => (
        <Slide key={layer.key} layerKey={layer.key} photo={layer.photo} portrait={portrait(layer.photo)}
          decoded={decoded.has(layer.key)} tone={toneOf(layer.key) ?? standIn}
          shown={layer.key === shownKey} dim={dim} slideRef={slideRef} onDecoded={onDecoded} onGone={onGone}
          onFail={fail} takeOpening={takeOpening} />
      ))}
      {/* The canvas's scrims: darker at the top (the clock) and the bottom (the cards). */}
      <i className="absolute inset-x-0 top-0 block h-[280px] bg-linear-to-b from-black/42 to-transparent" />
      <i className="absolute inset-x-0 bottom-0 block h-[260px] bg-linear-to-t from-black/35 to-transparent" />
    </div>
  );
}

/** The clock block at 48/36: »14.30« at 168 px and the date under it. */
export function RestClock({time, date, className}: {time: string; date: string; className?: string}) {
  return (
    <span className={cx('flex flex-col text-white', SHADOW, className)}>
      <ClockTime id="photo-clock" time={time} className="text-[168px] leading-[.9] font-semibold tracking-[-0.05em]" />
      <span id="photo-date" className="mt-2.5 text-[26px] leading-8 font-semibold">{date}</span>
    </span>
  );
}

/** The weather at the top right: the temperature at 44 px over the condition. */
export function RestWeather({temperature, condition}: {temperature: string; condition: string}) {
  return (
    <span className={cx('flex flex-col items-end text-white', SHADOW)} data-rest-weather="">
      <span className="text-[44px] leading-[54px] font-semibold tracking-[-0.03em]">{temperature}</span>
      <span className="text-[18px] leading-6">{condition}</span>
    </span>
  );
}

export interface GlassCardProps {
  /** The 48-px chip: a glyph on a colour (a bg-* class and the glyph's text-* colour), or a picture (cover/logo). */
  chip: {glyph: GlyphName; surface: string; ink?: string} | {picture: string};
  prim: string;
  ctx: string;
  /** Opens the card's page (the card's own press). */
  label: string;
  onOpen: () => void;
  opens?: string;
  /** Music and radio only: the round key (pause/play or stop/play); the rest keep the arrow. */
  control?: {icon: FilledName; label: string; onPress: () => void; busy?: boolean; disabled?: boolean} | null;
  /** The music card: words that do not fit glide (GlideText); `resting` while it is paused. */
  glide?: 'playing' | 'resting';
  className?: string;
  [data: `data-${string}`]: string | undefined;
}

const CARD_PRIM = 'text-[20px] leading-[26px] font-extrabold tabular-nums';
const CARD_CTX = 'text-[15px] leading-5 text-pv-ink-2';

/** A glass card (340×80, radius 24): the chip, two lines, then the key or the arrow. Its backdrop blur is off while
 * an ancestor `group/rest` is `data-moving` (Ro dissolving). */
export function GlassCard({chip, prim, ctx, label, onOpen, opens, control, glide, className, ...data}: GlassCardProps) {
  return (
    <div {...data} className={cx('box-border flex h-20 w-[340px] items-center gap-3 rounded-pv-widget',
      'bg-pv-surface/88 pr-4 pl-5 text-pv-ink shadow-pv-overlay backdrop-blur-[18px]',
      // Ro moving (its dissolve in or out, panel/Rest.tsx): no live blur on a moving layer; at rest it is there.
      'group-data-[moving]/rest:backdrop-blur-none',
      className)}>
      <TapButton
        className={cx(pressable, 'flex h-20 min-w-0 flex-1 items-center gap-4 text-left text-pv-ink',
          'data-[pressed]:scale-[.97] data-[pressed]:brightness-[.92]')}
        aria-label={label}
        {...(opens ? {'data-opens': opens} : {})}
        onPress={onOpen}
      >
        {'picture' in chip ? (
          <img className="size-12 flex-none rounded-[14px] object-cover" src={chip.picture} alt="" decoding="async"
            draggable={false} />
        ) : (
          <span className={cx('grid size-12 flex-none place-items-center rounded-[14px]', chip.surface,
            chip.ink ?? 'text-pv-ink')} aria-hidden="true">
            <Glyph name={chip.glyph} size={24} stroke={1.8} />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          {glide ? (
            <GlideGroup key={prim} resting={glide === 'resting'}>
              <GlideText className={CARD_PRIM}>{prim}</GlideText>
              <GlideText className={CARD_CTX}>{ctx}</GlideText>
            </GlideGroup>
          ) : (
            <>
              <span className={cx('truncate', CARD_PRIM)}>{prim}</span>
              <span className={cx('truncate', CARD_CTX)}>{ctx}</span>
            </>
          )}
        </span>
      </TapButton>
      {control ? (
        <TapButton
          className={cx(pressable, 'grid size-[52px] flex-none place-items-center rounded-full bg-pv-ink',
            'text-pv-on-dark data-[pressed]:scale-[.97] data-[pressed]:brightness-[.92] data-[disabled]:opacity-45')}
          aria-label={control.label}
          isDisabled={control.disabled ?? false}
          data-busy={control.busy ? 'true' : undefined}
          onPress={control.onPress}
        >
          <Glyph name={control.icon} size={20} />
        </TapButton>
      ) : (
        <Glyph name="chevron" size={18} stroke={2.2} className="flex-none" />
      )}
    </div>
  );
}

interface Ripple {
  id: number;
  x: number;
  y: number;
}

/**
 * The tap ripple (A-FotoRo, Foto-Nat): a soft circle at the finger (300 ms, scale .2 → 1.6, fading), at most three
 * at once; a reduced-motion user gets none. `pressed` goes on the surface's onPointerDown.
 */
export function useRipples(): {pressed: (event: ReactPointerEvent<HTMLElement>) => void; ripples: Ripple[]} {
  const reduced = useReducedMotion() ?? false;
  const [ripples, setRipples] = useState<Ripple[]>([]);
  const next = useRef(0);
  return {
    ripples,
    pressed: event => {
      if (reduced) return;
      const box = event.currentTarget.getBoundingClientRect();
      next.current += 1;
      const ripple = {id: next.current, x: Math.round(event.clientX - box.left), y: Math.round(event.clientY - box.top)};
      setRipples(current => [...current.slice(-2), ripple]);
    },
  };
}

export function Ripples({ripples, tone = 'light'}: {ripples: Ripple[]; tone?: 'light' | 'night'}) {
  return ripples.map(ripple => (
    <motion.i
      key={ripple.id}
      aria-hidden="true"
      className={cx('pointer-events-none absolute -mt-20 -ml-20 block size-40 rounded-full',
        tone === 'night' ? 'bg-[radial-gradient(circle,rgba(107,58,44,.6),rgba(107,58,44,0)_70%)]'
          : 'bg-[radial-gradient(circle,rgba(255,255,255,.55),rgba(255,255,255,0)_70%)]')}
      style={{left: ripple.x, top: ripple.y}}
      initial={{scale: 0.2, opacity: 1}}
      animate={{scale: 1.6, opacity: 0}}
      transition={{duration: 0.3, ease: 'easeOut'}}
    />
  ));
}

/** Foto-Nat: black, the clock and »6° · Klart« in dim warm red, a running timer as a dim pill; nothing moves. */
export function NightFace({time, sub, timer, children}: {time: string; sub: string; timer?: string | null;
  children?: ReactNode}) {
  return (
    <>
      <span className="absolute inset-x-0 top-[310px] flex flex-col items-center text-pv-night">
        <ClockTime id="photo-clock" time={time} className="text-[168px] leading-[.9] font-medium tracking-[-0.05em]" />
        <span className="mt-3.5 text-[22px] leading-7 text-pv-night-2">{sub}</span>
      </span>
      {timer ? (
        <span className="absolute bottom-14 left-1/2 flex h-11 -translate-x-1/2 items-center gap-2.5 rounded-[22px]
          px-[18px] text-[18px] text-pv-night tabular-nums shadow-[inset_0_0_0_1.5px_var(--color-pv-night-3)]">
          {timer}
        </span>
      ) : null}
      {children}
    </>
  );
}

// Keep the hint level with the cards, away from the tablet's home indicator; `raised` over the kitchen clock.
export function RestHint({raised = false}: {raised?: boolean}) {
  return (
    <span className={cx('pointer-events-none absolute inset-x-0 text-center text-[17px] leading-6 font-semibold',
      'text-white [text-shadow:0_1px_3px_rgba(0,0,0,.8),0_1px_10px_rgba(0,0,0,.45)]',
      raised ? 'bottom-[306px]' : 'bottom-[68px]')}
      aria-hidden="true" data-hint="">
      Tryk for at åbne
    </span>
  );
}

// One tap, about 40 seconds: what this iPad's camera really gives the hand finder, as a dozen short lines that fit in
// one picture. No picture is kept, shown or sent: frames are read as a 96 x 72 grey patch and dropped.
import {fronts, openFront, SIZES} from './camera-choice';
import type {Point} from './poses';

export interface Say {title: string; text: string; part: number}
export interface Line {name: string; value: string}
export interface MeasureParts {
  media: MediaDevices;
  video: HTMLVideoElement;
  /** The page's own finder (HandModel.look): mirrored points in picture heights. */
  look: (video: HTMLVideoElement, now: number) => {points: readonly Point[]}[];
  engine: () => string;
  say: (now: Say) => void;
  /** Covers the page in one tone for the light test; null takes it away. */
  cover: (tone: string | null) => void;
  signal: AbortSignal;
}

interface Patch {grey: Float32Array; w: number; h: number; aspect: number; light: number}
interface Seen {at: number; ms: number; x: number; y: number; tipX: number; tipY: number; palm: number; turn: number}

const TOTAL_MS = 40_000;
/** Half the picture's width over its distance for the whole lens: 122° corner to corner in 4:3 (110,6° across). */
const WIDE_HALF = Math.tan(61 * Math.PI / 180) * 0.8;
const PALM_CM = 10;

const share = (list: readonly number[], part: number) => {
  const sorted = list.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? NaN;
};
const da = (value: number, digits = 0) => Number.isFinite(value) ? value.toFixed(digits).replace('.', ',') : '–';
const get = (points: readonly Point[], index: number): Point => points[index] ?? {x: 0, y: 0};

const canvas = () => document.createElement('canvas');
let small: HTMLCanvasElement | null = null;
function patch(video: HTMLVideoElement, w = 96): Patch {
  const aspect = video.videoWidth / video.videoHeight || 4 / 3;
  const h = Math.max(8, Math.round(w / aspect));
  small ??= canvas();
  small.width = w;
  small.height = h;
  const pen = small.getContext('2d', {willReadFrequently: true});
  const grey = new Float32Array(w * h);
  if (!pen) return {grey, w, h, aspect, light: NaN};
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(video, 0, 0, w, h);
  const {data} = pen.getImageData(0, 0, w, h);
  let sum = 0;
  for (let i = 0; i < grey.length; i++) {
    const value = 0.3 * (data[i * 4] ?? 0) + 0.59 * (data[i * 4 + 1] ?? 0) + 0.11 * (data[i * 4 + 2] ?? 0);
    grey[i] = value;
    sum += value;
  }
  return {grey, w, h, aspect, light: sum / grey.length};
}

const sample = (from: Patch, x: number, y: number) => {
  const cx = Math.max(0, Math.min(from.w - 1.001, x * from.w - 0.5));
  const cy = Math.max(0, Math.min(from.h - 1.001, y * from.h - 0.5));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const g = (gx: number, gy: number) => from.grey[gy * from.w + gx] ?? 0;
  const fx = cx - x0;
  const fy = cy - y0;
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy)
    + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
};

/** How much of the wide picture's width the other covers (1: all of it), and where; `match` 0–1: how sure it is. */
export function covers(wide: Patch, other: Patch): {width: number; dx: number; dy: number; match: number} {
  const spots: {x: number; y: number; value: number}[] = [];
  for (let j = 0; j < 18; j++) for (let i = 0; i < 24; i++) {
    const x = (i + 0.5) / 24;
    const y = (j + 0.5) / 18;
    spots.push({x, y, value: sample(other, x, y)});
  }
  const mean = spots.reduce((sum, spot) => sum + spot.value, 0) / spots.length;
  const size = Math.sqrt(spots.reduce((sum, spot) => sum + (spot.value - mean) ** 2, 0)) || 1;
  let best = {width: NaN, dx: 0, dy: 0, match: 0};
  const attempt = (width: number, dx: number, dy: number) => {
    // The same lens: a crop keeps its shape, so the height follows from the two aspects.
    const height = width * wide.aspect / other.aspect;
    let sum = 0;
    let square = 0;
    let both = 0;
    for (const spot of spots) {
      const value = sample(wide, 0.5 + dx + (spot.x - 0.5) * width, 0.5 + dy + (spot.y - 0.5) * height);
      sum += value;
      square += value * value;
      both += value * (spot.value - mean);
    }
    const match = both / (size * Math.sqrt(Math.max(1e-6, square - sum * sum / spots.length)));
    if (match > best.match) best = {width, dx, dy, match};
  };
  for (let width = 0.34; width <= 1.06; width += 0.02) {
    for (let dx = -0.12; dx <= 0.121; dx += 0.03) for (let dy = -0.12; dy <= 0.121; dy += 0.03) attempt(width, dx, dy);
  }
  const rough = best;
  for (let width = rough.width - 0.02; width <= rough.width + 0.021; width += 0.005) {
    for (let dx = rough.dx - 0.02; dx <= rough.dx + 0.021; dx += 0.01) {
      for (let dy = rough.dy - 0.02; dy <= rough.dy + 0.021; dy += 0.01) attempt(width, dx, dy);
    }
  }
  return best;
}

/** Tremble of a still hand: what is left when a straight line is taken out of every 0,7 s (drift is not counted). */
export function tremble(list: readonly {at: number; x: number; y: number}[]): number {
  const left: number[] = [];
  for (let from = 0; from + 4 < list.length;) {
    const start = list[from]?.at ?? 0;
    const piece = list.slice(from).filter(spot => spot.at < start + 700);
    from += piece.length;
    if (piece.length < 5) continue;
    const mid = piece.reduce((sum, spot) => sum + spot.at, 0) / piece.length;
    const spread = piece.reduce((sum, spot) => sum + (spot.at - mid) ** 2, 0) || 1;
    for (const key of ['x', 'y'] as const) {
      const mean = piece.reduce((sum, spot) => sum + spot[key], 0) / piece.length;
      const slope = piece.reduce((sum, spot) => sum + (spot.at - mid) * (spot[key] - mean), 0) / spread;
      const rest = piece.reduce((sum, spot) => sum + (spot[key] - mean - slope * (spot.at - mid)) ** 2, 0);
      left.push(rest / (piece.length - 2));
    }
  }
  return left.length ? Math.sqrt(left.reduce((sum, value) => sum + value, 0) / left.length) : NaN;
}

export async function measure(parts: MeasureParts): Promise<Line[]> {
  const {media, video, look, say, cover, signal} = parts;
  const lines: Line[] = [];
  const put = (name: string, value: string) => { lines.push({name, value}); };
  const began = performance.now();
  const tell = (title: string, text = '') => {
    say({title, text, part: Math.min(1, (performance.now() - began) / TOTAL_MS)});
  };
  const wait = (ms: number) => new Promise<void>((done, stop) => {
    signal.throwIfAborted();
    const quit = () => { clearTimeout(timer); stop(signal.reason as Error); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', quit); done(); }, ms);
    signal.addEventListener('abort', quit, {once: true});
  });
  let stream: MediaStream | null = null;
  const close = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    video.srcObject = null;
  };
  const show = async (next: MediaStream) => {
    if (stream !== next) close();
    stream = next;
    video.srcObject = next;
    await video.play();
    await wait(700);          // the light settles
  };
  const shape = (track: MediaStreamTrack) => {
    const got = track.getSettings();
    return `${String(video.videoWidth)}×${String(video.videoHeight)} ved ${da(got.frameRate ?? NaN)}`;
  };
  // Every new picture for this long. The pace counts the pictures the camera made, not only those we had time for.
  const during = async (ms: number, each: (now: number, meta: VideoFrameCallbackMetadata) => void) => {
    let running = true;
    let first: VideoFrameCallbackMetadata | null = null;
    let last: VideoFrameCallbackMetadata | null = null;
    let calls = 0;
    const step = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (!running) return;
      video.requestVideoFrameCallback(step);
      first ??= meta;
      last = meta;
      calls += 1;
      each(performance.now(), meta);
    };
    video.requestVideoFrameCallback(step);
    const start = performance.now();
    try { await wait(ms); } finally { running = false; }
    const span = performance.now() - start;
    const from = first as VideoFrameCallbackMetadata | null;
    const to = last as VideoFrameCallbackMetadata | null;
    return {camera: from && to ? (to.presentedFrames - from.presentedFrames) / (span - 1000 / 30) * 1000 : NaN,
      page: calls / span * 1000};
  };
  const hand = (now: number): Seen | null => {
    const points = look(video, now)[0]?.points;
    if (!points) return null;
    const at = (point: number) => get(points, point);
    const [wrist, index, middle, little, tip] = [at(0), at(5), at(9), at(17), at(8)];
    return {at: now, ms: performance.now() - now, tipX: tip.x, tipY: tip.y,
      x: (wrist.x + index.x + middle.x + little.x) / 4, y: (wrist.y + index.y + middle.y + little.y) / 4,
      palm: Math.max(Math.hypot(wrist.x - middle.x, wrist.y - middle.y),
        1.25 * Math.hypot(index.x - little.x, index.y - little.y)),
      turn: Math.atan2(middle.x - wrist.x, wrist.y - middle.y) * 180 / Math.PI};
  };

  try {
    // 1. Which cameras, and what each one sees of the same room. Nobody has to do anything.
    tell('Stå stille et øjeblik', 'Skærmen ser på sine kameraer.');
    const pick = await openFront(media);
    await show(pick.stream);
    look(video, performance.now());   // the finder's first look takes seconds: not while anything is timed
    const all = (await media.enumerateDevices()).filter(device => device.kind === 'videoinput');
    put('Kameraer', all.map(device => device.label || '(uden navn)').join(' · '));
    put('Valgt', `${pick.label}${pick.wide ? '' : ' (ikke den brede)'} · ${pick.tried.join(', ') || 'husket'}`);
    const able = pick.track.getCapabilities() as MediaTrackCapabilities & {zoom?: {min: number; max: number}};
    const reach = able.zoom ? `${da(able.zoom.min, 1)}–${da(able.zoom.max, 1)}` : 'nej';
    put('Kan', `${String(able.width?.max ?? '?')}×${String(able.height?.max ?? '?')} · ${
      da(able.frameRate?.max ?? NaN)}/s · zoom ${reach}`);
    const whole = patch(video);
    const paces: string[] = [];
    const pace = async (name: string) => {
      const got = await during(900, () => undefined);
      paces.push(`${name} ${da(got.camera)}/s`);
    };
    await pace(shape(pick.track));
    const base = shape(pick.track);

    // 2. Does something steer the lens? With Center Stage on, Apple keeps the zoom to itself: the picture stays.
    let stage = 'kan ikke afgøres';
    if (able.zoom && able.zoom.max >= 2) {
      try {
        const {width, height} = SIZES[0];
        const zoom = (value: number) => pick.track.applyConstraints({width, height,
          advanced: [{zoom: value} as MediaTrackConstraintSet]});
        await zoom(2);
        await wait(450);
        const half = covers(whole, patch(video));
        await zoom(1);
        await wait(300);
        if (half.match > 0.6) {
          const left = da(half.width * 100);
          stage = half.width < 0.7 ? `fra (zoom 2 gav ${left} %)`
            : `SANDSYNLIGVIS TIL: zoom gjorde intet (${left} %)`;
        }
      } catch { stage = 'zoom blev afvist: måske til'; }
    }

    // 3. The same room through the other camera and the other sizes.
    const views: string[] = [];
    const compare = (name: string, now: Patch) => {
      const got = covers(whole, now);
      const degrees = da(2 * Math.atan(WIDE_HALF * got.width) * 180 / Math.PI);
      views.push(got.match > 0.6 ? `${name}: ${da(got.width * 100)} % bred${pick.wide ? `, ${degrees}°` : ''}`
        : `${name}: usikkert`);
    };
    for (const size of [{width: 640, height: 480, frameRate: 30}, {width: 1920, height: 1080, frameRate: 60}]) {
      try {
        await pick.track.applyConstraints(size);
        await wait(700);
        compare(`${String(video.videoWidth)}×${String(video.videoHeight)}`, patch(video));
        await pace(shape(pick.track));
      } catch { views.push(`${String(size.width)}×${String(size.height)}: nej`); }
    }
    const used = pick.track.getSettings().deviceId;
    const other = (await fronts(media)).find(device => device.deviceId !== used);
    if (other) {
      close();
      try {
        await show(await media.getUserMedia({audio: false, video: {deviceId: {exact: other.deviceId},
          width: {ideal: 1920}, height: {ideal: 1440}, frameRate: {ideal: 60}}}));
        compare(other.label, patch(video));
      } catch { views.push(`${other.label}: nej`); }
    }
    put('Synsvidde mod valgt', views.join(' · '));
    put('Center Stage', stage);

    // 4. The light test: the page turns white, the camera sees the room answer. The whole way round.
    tell('');
    close();
    const again = await openFront(media);
    await show(again.stream);
    const track = again.track;
    cover('#000');
    await wait(500);
    const light: {at: number; value: number}[] = [];
    const turns: number[] = [];
    const watching = during(3300, now => { light.push({at: now, value: patch(video, 24).light}); });
    for (let i = 0; i < 6; i++) {
      await new Promise<void>(done => { requestAnimationFrame(() => {
        cover(i % 2 ? '#000' : '#fff');
        turns.push(performance.now());
        done();
      }); });
      await wait(500);
    }
    await watching;
    cover(null);
    const rises: number[] = [];
    const lags = turns.map((turn, index) => {
      const between = (from: number, to: number) =>
        share(light.filter(spot => spot.at > turn + from && spot.at < turn + to).map(spot => spot.value), 0.5);
      const before = between(-160, 15);
      const after = between(180, 330);
      rises.push(Math.abs(after - before));
      const hit = light.find((spot, i) => {
        const past = (value: number) => (value - before) / (after - before) > 0.4;
        return spot.at > turn && past(spot.value) && past(light[i + 1]?.value ?? spot.value);
      });
      return index && hit ? hit.at - turn : NaN;
    });
    const clear = share(rises, 0.5) > 1.2;
    const spread = `${da(share(lags, 0.1))}–${da(share(lags, 0.9))}`;
    put('Fra skærm til side (lystest)', clear ? `${da(share(lags, 0.5))} ms (${spread})`
      : `for lyst til at måle (${da(share(rises, 0.5), 1)})`);
    put('Lys i billedet', `${da(patch(video).light)} af 255`);

    // 5. A still hand, sharp and as it was before.
    const still = async (name: string) => {
      const seen: Seen[] = [];
      const waits: number[] = [];
      const took: number[] = [];
      const got = await during(3000, (now, meta) => {
        if (meta.captureTime) waits.push(now - meta.captureTime);
        const one = hand(now);
        took.push(performance.now() - now);
        if (one) seen.push(one);
      });
      const palm = share(seen.map(spot => spot.palm), 0.5);
      const mm = (value: number) => da(value / palm * PALM_CM * 10, 1);
      const tips = seen.map(spot => ({at: spot.at, x: spot.tipX, y: spot.tipY}));
      const often = da(seen.length / (took.length || 1) * 100);
      put(`Rolig hånd ${name}`, seen.length < 12 ? `set i ${often} %`
        : `ryster ${mm(tremble(seen))} mm (finger ${mm(tremble(tips))}) · set ${often} % · håndflade ${
          da(palm * video.videoHeight)} punkter`);
      put(`Tid ${name}`, `finder ${da(share(took, 0.5))} ms (95 %: ${da(share(took, 0.95))}) · svar ${
        da(got.page)}/s · kamera→side ${da(share(waits, 0.5))} ms`);
      return {seen, palm};
    };
    tell('Hold hånden åben midt foran skærmen', 'Helt stille, som når du styrer.');
    await wait(2500);
    const sharp = await still(`${String(video.videoWidth)}×${String(video.videoHeight)}`);
    const aspect = video.videoWidth / video.videoHeight;
    const cm = PALM_CM / sharp.palm / 2 * aspect / WIDE_HALF;
    // The centimetres hold for the whole lens only.
    const sure = pick.wide && !stage.startsWith('SAND') ? '' : ' (cm er usikre: ikke hele linsen)';
    const middle = (key: 'x' | 'y' | 'turn') => share(sharp.seen.map(spot => spot[key]), 0.5);
    put('Hånden', `${da(cm)} cm væk${sure} · ved ${da(middle('x') / aspect * 100)} % fra venstre, ${
      da(middle('y') * 100)} % nede · drejet ${da(middle('turn'))}°`);
    await track.applyConstraints({width: 640, height: 480, frameRate: 30});
    await wait(600);
    await still(`${String(video.videoWidth)}×${String(video.videoHeight)}`);

    // 6. How far out the hand is seen: slowly to one side until it is gone, then to the other.
    try { await track.applyConstraints({...SIZES[0], frameRate: 60}); } catch { /* as it is */ }
    tell('Før hånden langsomt helt ud til venstre', 'Og så helt ud til højre.');
    const path: Seen[] = [];
    let turned = false;
    await during(9000, now => {
      if (!turned && performance.now() - began > 0 && path.length && now - (path[0]?.at ?? now) > 4500) {
        turned = true;
        tell('Og nu helt ud til højre');
      }
      const one = hand(now);
      if (one) path.push(one);
    });
    const xs = path.map(spot => spot.x / aspect * 100);
    const [left, right] = [share(xs, 0.01), share(xs, 0.99)];
    put('Hånden set på tværs', path.length < 10 ? 'ikke set' : `fra ${da(left)} til ${da(right)} % · ${
      da(2 * WIDE_HALF * cm * (right - left) / 100)} cm bredt på ${da(cm)} cm afstand${sure}`);

    // 7. Did the picture itself move meanwhile? A fixed camera sees the same room.
    const end = covers(whole, patch(video));
    put('Udsnittet nu mod før', end.match <= 0.5 ? 'usikkert'
      : `${da(end.width * 100)} %, flyttet ${da(Math.hypot(end.dx, end.dy) * 100)} %`);
    put('Billeder/s', paces.join(' · '));
    put('Start', `${base} · finder ${parts.engine()}`);
    const system = /OS [\d_]+/.exec(navigator.userAgent)?.[0] ?? navigator.platform;
    put('iPad', `${String(innerWidth)}×${String(innerHeight)} · ${system} · WebKit ${
      /Version\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? '?'} · WebGPU ${'gpu' in navigator ? 'ja' : 'nej'}`);
  } catch (error) {
    // Refused before anything was seen: the page says why, as it does for the camera itself.
    if (signal.aborted || !lines.length) throw error;
    put('Standsede', error instanceof Error ? `${error.name}: ${error.message}` : 'ukendt');
  } finally {
    cover(null);
    close();
  }
  tell('Færdig', 'Tag et billede af tabellen.');
  return lines;
}

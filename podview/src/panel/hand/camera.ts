// The camera of the try-out page: on only after »Tænd kamera«, off at once when anything else needs it or nobody uses
// it. A picture goes from the camera to the hand finder and is gone; nothing is kept or sent.
//
// Every picture while there is a hand or one may be on its way, fewer when nobody has shown one for a while.
import {create} from 'zustand';
import {openFront} from './camera-choice';
import {measure} from './camera-measure';
import type {Line, Say} from './camera-measure';
import type {SeenHand} from './engine';
import {loadModel} from './model';
import type {Engine, HandModel, LoadModel} from './model';

export const SLOW_MS = 60;
/** The full pace, looking for a hand in one part of the picture after another, this long from the start and after a hand. */
const SEARCH_MS = 20_000;
const LINGER_MS = 5000;
/** A picture older than this when it comes was not timed on the page's clock. */
const LATEST_MS = 250;
export const NO_HAND_MS = 3 * 60_000;
/** No picture for this long though nothing said why: the camera is gone. Counted in checks, not by the clock: while a
 *  look holds the whole page up no picture can come, and that is not the camera's doing. */
export const STALLED_MS = 6000;
const CHECK_MS = 1000;
/** The graphics chip never found a hand in this time: try the processor once. */
export const OTHER_ENGINE_MS = 15_000;

/** Why the camera is off. */
export type Off = 'new' | 'https' | 'missing' | 'denied' | 'busy' | 'taken' | 'away' | 'chad' | 'nohand'
  | 'model' | 'broke';
/** `unseen`: both ways of running the finder have looked for a while, and there has been no hand yet. */
export type CameraState = {is: 'off'; why: Off} | {is: 'starting'} | {is: 'measuring'}
  | {is: 'on'; paused: boolean; unseen?: true};

/** `taken`: when the camera took the picture, where the browser says. */
export interface Frame {now: number; hands: SeenHand[]; aspect: number; taken?: number}

export interface CameraParts {
  media: MediaDevices | undefined;
  secure: boolean;
  load: LoadModel;
  now: () => number;
  /** Chad talks or listens: he has the microphone, and the camera waits. */
  talking: () => boolean;
}

const REFUSED: Partial<Record<string, Off>> = {
  NotAllowedError: 'denied', SecurityError: 'denied', NotFoundError: 'missing', OverconstrainedError: 'missing',
};

export class HandCamera {
  readonly state = create<CameraState>(() => ({is: 'off', why: 'new'}));
  readonly video = document.createElement('video');
  private run = 0;
  private stream: MediaStream | null = null;
  private model: HandModel | null = null;
  private loading: AbortController | null = null;
  private measuring: AbortController | null = null;
  private lookedAt = 0;
  /** How long the checks have gone on: without a picture between them, and with this finder. */
  private stillMs = 0;
  private onMs = 0;
  private handAt = 0;
  private sawHand = false;
  private renewed = false;
  private engine: Engine = 'GPU';
  private watch: ReturnType<typeof setInterval> | undefined;
  private looks: {at: number; ms: number}[] = [];
  /** When the last picture was taken; null: this browser's word for it is not to be trusted. */
  private takenAt: number | null = 0;

  private readonly onFrame: (frame: Frame) => void;
  private readonly parts: CameraParts;

  constructor(onFrame: (frame: Frame) => void, parts: CameraParts) {
    this.onFrame = onFrame;
    this.parts = parts;
    this.video.muted = true;
    this.video.playsInline = true;
  }

  async start() {
    this.stop('new');
    const run = ++this.run;
    const {media, secure} = this.parts;
    if (this.parts.talking() || !media) {
      this.stop(media ? 'chad' : secure ? 'missing' : 'https');
      return;
    }
    this.state.setState({is: 'starting'}, true);
    let stream: MediaStream;
    try {
      ({stream} = await openFront(media));
    } catch (error) {
      if (run === this.run) this.stop(REFUSED[error instanceof Error ? error.name : ''] ?? 'busy');
      return;
    }
    if (run !== this.run) {
      release(stream);
      return;
    }
    this.stream = stream;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener('ended', () => { if (run === this.run) this.stop('taken'); });
      track.addEventListener('mute', () => { if (run === this.run) this.pause(true); });
      track.addEventListener('unmute', () => { if (run === this.run) this.pause(false); });
    }
    this.video.srcObject = stream;
    try {
      await Promise.all([this.video.play(), this.ready(this.engine)]);
    } catch {
      if (run === this.run) this.stop('model');
      return;
    }
    if (run !== this.run) return;
    const now = this.parts.now();
    this.handAt = now;
    this.stillMs = 0;
    this.onMs = 0;
    this.lookedAt = 0;
    this.sawHand = false;
    this.renewed = false;
    this.looks = [];
    this.takenAt = 0;
    this.state.setState({is: 'on', paused: stream.getVideoTracks().some(track => track.muted)}, true);
    this.watch = setInterval(() => { this.check(run); }, CHECK_MS);
    this.next(run);
  }

  /** What this iPad's camera gives the hand finder, in short lines. Null when something else took over meanwhile. */
  async measure(say: (now: Say) => void, cover: (tone: string | null) => void): Promise<Line[] | null> {
    this.stop('new');
    const {media, secure} = this.parts;
    if (this.parts.talking() || !media) {
      this.stop(media ? 'chad' : secure ? 'missing' : 'https');
      return null;
    }
    const run = ++this.run;
    const measuring = new AbortController();
    this.measuring = measuring;
    this.state.setState({is: 'measuring'}, true);
    try {
      await this.ready(this.engine);
    } catch {
      if (run === this.run) this.stop('model');
      return null;
    }
    try {
      const lines = await measure({media, video: this.video, say, cover, signal: measuring.signal,
        look: (video, now) => this.model?.look(video, now) ?? [], engine: () => this.engine});
      if (run !== this.run) return null;
      this.stop('new');
      return lines;
    } catch (error) {
      if (run === this.run) this.stop(REFUSED[error instanceof Error ? error.name : ''] ?? 'busy');
      return null;
    }
  }

  /** Off, at once: the green light goes out. */
  stop(why: Off) {
    this.run += 1;
    clearInterval(this.watch);
    this.loading?.abort();
    this.loading = null;
    this.measuring?.abort();
    this.measuring = null;
    if (this.stream) release(this.stream);
    this.stream = null;
    this.video.srcObject = null;
    this.state.setState({is: 'off', why}, true);
  }

  /** The hand it follows is not the one that wants something: look for another. */
  pass(now: number) { this.model?.pass(now); }

  /** The page closes: the camera and the hand finder both go. */
  close() {
    this.stop('new');
    this.drop();
  }

  /** Pictures a second while there was a hand, the time one takes, and what runs the finder. */
  pace() {
    const gaps = this.looks.slice(1).map((look, index) => look.at - (this.looks[index]?.at ?? 0))
      .filter(gap => gap < SLOW_MS - 10).sort((a, b) => a - b);
    const middle = gaps[Math.floor(gaps.length / 2)];
    const took = this.looks.map(look => look.ms).sort((a, b) => a - b);
    return {perSecond: middle ? Math.round(1000 / middle) : null,
      ms: Math.round(took[Math.floor(took.length / 2)] ?? 0), engine: this.model?.engine ?? this.engine};
  }

  private drop() {
    const {model} = this;
    this.model = null;
    try {
      model?.close();
    } catch {
      // One that broke may not be able to close either; the next one shares nothing with it.
    }
  }

  private async ready(engine: Engine) {
    if (this.model?.engine === engine) return;
    this.drop();
    const loading = new AbortController();
    this.loading = loading;
    const load = async (which: Engine) => {
      const model = await this.parts.load(which, loading.signal);
      if (loading.signal.aborted) model.close();
      loading.signal.throwIfAborted();
      this.model = model;
      this.engine = which;
    };
    try {
      await load(engine);
    } catch (error) {
      if (engine === 'CPU' || loading.signal.aborted) throw error;
      await load('CPU');
    }
  }

  private pause(paused: boolean) {
    if (this.state.getState().is !== 'on') return;
    const now = this.parts.now();
    this.stillMs = 0;
    this.handAt = now;
    this.state.setState({is: 'on', paused}, true);
    if (paused) this.onFrame({now, hands: [], aspect: 4 / 3});
  }

  private check(run: number) {
    const state = this.state.getState();
    if (run !== this.run || state.is !== 'on' || state.paused) return;
    const now = this.parts.now();
    this.stillMs += CHECK_MS;
    this.onMs += CHECK_MS;
    if (now - this.handAt > NO_HAND_MS) this.stop('nohand');
    else if (this.stillMs > STALLED_MS) this.stop('taken');
    else if (this.model && !this.sawHand && this.onMs > OTHER_ENGINE_MS) {
      // Some graphics chips run the finder without an error and without ever finding a hand.
      if (this.model.engine === 'GPU') this.swap('CPU');
      else if (!state.unseen) this.state.setState({is: 'on', paused: false, unseen: true}, true);
    }
  }

  /** Another finder while the camera stays on. */
  private swap(engine: Engine) {
    const {run} = this;
    this.engine = engine;
    this.onMs = 0;
    this.ready(engine).catch(() => { if (run === this.run) this.stop('broke'); });
  }

  /** The finder broke (iPadOS may take the graphics chip from a page): a new one, once, and then it says so. */
  private renew(now: number, aspect: number) {
    this.drop();
    if (this.renewed) {
      this.stop('broke');
      return;
    }
    this.renewed = true;
    this.onFrame({now, hands: [], aspect});
    this.swap(this.engine);
  }

  private next(run: number) {
    const {video} = this;
    const step = (_now: number, picture?: VideoFrameCallbackMetadata) => {
      if (run !== this.run) return;
      this.look(picture?.captureTime);
      this.next(run);
    };
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(step);
    else requestAnimationFrame(step);
  }

  /** When the picture was taken, on the page's own clock. Browsers do not agree on which clock it is: one word that
   *  cannot be true, and it is not asked again. */
  private when(now: number, taken?: number) {
    if (this.takenAt === null || taken === undefined) return {};
    const fits = taken > this.takenAt && taken <= now && now - taken < LATEST_MS;
    this.takenAt = fits ? taken : null;
    return fits ? {taken} : {};
  }

  private look(taken?: number) {
    const {model, video} = this;
    const now = this.parts.now();
    this.stillMs = 0;
    const state = this.state.getState();
    if (!model || !video.videoWidth || state.is !== 'on' || state.paused) return;
    if (now - this.handAt > (this.sawHand ? LINGER_MS : SEARCH_MS) && now - this.lookedAt < SLOW_MS) return;
    this.lookedAt = now;
    const aspect = video.videoWidth / video.videoHeight;
    const when = this.when(now, taken);
    let hands: SeenHand[];
    try {
      hands = model.look(video, now);
    } catch {
      this.renew(now, aspect);
      return;
    }
    this.looks.push({at: now, ms: this.parts.now() - now});
    if (this.looks.length > 600) this.looks.shift();
    if (hands.length) {
      this.handAt = now;
      this.sawHand = true;
      if (state.unseen) this.state.setState({is: 'on', paused: false}, true);
    }
    this.onFrame({now, hands, aspect, ...when});
  }
}

const release = (stream: MediaStream) => { for (const track of stream.getTracks()) track.stop(); };

export const cameraParts = (talking: () => boolean): CameraParts => ({
  // Without HTTPS the browser has no mediaDevices at all, whatever its types say.
  media: (navigator as {mediaDevices?: MediaDevices}).mediaDevices,
  secure: window.isSecureContext, load: loadModel, now: () => performance.now(), talking,
});

/** Calls back when the panel is no longer in front: another app, another page in Home Assistant, a closed page. */
export function onPanelAway(away: () => void, win: Window = window): () => void {
  const off: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, run: () => void) => {
    target.addEventListener(type, run);
    off.push(() => { target.removeEventListener(type, run); });
  };
  const watch = (page: Window) => {
    listen(page, 'pagehide', away);
    listen(page.document, 'visibilitychange', () => { if (page.document.visibilityState === 'hidden') away(); });
  };
  watch(win);
  try {
    const host = win.parent;
    const frame = win.frameElement;
    if (host !== win) watch(host);
    // Home Assistant hides a panel's frame with CSS, and then no event says so.
    const Observer = (host as Window & typeof globalThis).ResizeObserver;
    if (frame && typeof Observer === 'function') {
      const observer = new Observer(entries => {
        const box = entries.at(-1)?.contentRect;
        if (box && (!box.width || !box.height)) away();
      });
      observer.observe(frame);
      off.push(() => { observer.disconnect(); });
    }
  } catch { /* Not Home Assistant's own frame: only the page itself can say it. */ }
  return () => { for (const stop of off) stop(); };
}

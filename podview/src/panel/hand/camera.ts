// The camera of the try-out page: on only after »Tænd kamera«, off at once when anything else needs it or nobody uses
// it. A picture goes from the camera to the hand finder and is gone; nothing is kept or sent.
//
// Every picture while there is a hand or one may be on its way, fewer when nobody has shown one for a while.
import {create} from 'zustand';
import {openFront, PLAIN, within} from './camera-choice';
import {measure} from './camera-measure';
import type {Line, Say} from './camera-measure';
import type {SeenHand} from './engine';
import {loadModel} from './model';
import type {Engine, HandModel, LoadModel} from './model';

export const SLOW_MS = 60;
/** The full pace, looking for a hand in one part of the picture after another, this long from the start and after a hand. */
const SEARCH_MS = 20_000;
const LINGER_MS = 5000;
/** A picture older than this waited too long, or was not timed on the page's clock. */
const LATEST_MS = 250;
export const NO_HAND_MS = 3 * 60_000;
/** No picture for this long though nothing said why: the camera is gone. Counted in checks, not by the clock: while a
 *  look holds the whole page up no picture can come, and that is not the camera's doing. */
export const STALLED_MS = 6000;
const CHECK_MS = 1000;
/** So long the camera may take from its yes to its first picture; then it is asked for a small one. */
export const FIRST_MS = 5000;
/** The graphics chip never found a hand in this time: try the processor once. */
export const OTHER_ENGINE_MS = 15_000;

/** Why the camera is off. */
export type Off = 'new' | 'https' | 'missing' | 'denied' | 'busy' | 'taken' | 'away' | 'chad' | 'nohand'
  | 'model' | 'broke' | 'blank';
/** What the start waits for: the camera itself, its first picture, or the hand finder. */
export type Starting = 'camera' | 'picture' | 'finder';
/** `unseen`: both ways of running the finder have looked for a while, and there has been no hand yet. */
export type CameraState = {is: 'off'; why: Off} | {is: 'starting'; step: Starting} | {is: 'measuring'}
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
  /** When the last picture was taken. */
  private takenAt = 0;

  /** The browser says nothing of new pictures though they come: look on every screen picture instead. */
  private byScreen = false;
  private loop = 0;
  private playedTo = 0;

  private readonly onFrame: (frame: Frame) => void;
  private readonly parts: CameraParts;

  constructor(onFrame: (frame: Frame) => void, parts: CameraParts) {
    this.onFrame = onFrame;
    this.parts = parts;
    this.video.muted = true;
    this.video.playsInline = true;
    // WebKit plays a camera only in a video that stands in the page, seen or not.
    this.video.setAttribute('aria-hidden', 'true');
    Object.assign(this.video.style, {position: 'fixed', left: '0', top: '0', width: '2px', height: '2px',
      opacity: '0.01', pointerEvents: 'none'});
  }

  async start() {
    this.stop('new');
    const run = ++this.run;
    const {media, secure} = this.parts;
    if (this.parts.talking() || !media) {
      this.stop(media ? 'chad' : secure ? 'missing' : 'https');
      return;
    }
    document.body.append(this.video);
    this.state.setState({is: 'starting', step: 'camera'}, true);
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
    this.state.setState({is: 'starting', step: 'picture'}, true);
    try {
      await this.show(stream, run);
    } catch {
      if (run !== this.run) return;
      // Yes, and then no picture: the small one instead.
      release(stream);
      try {
        stream = await within(media.getUserMedia(PLAIN));
        if (run === this.run) await this.show(stream, run);
      } catch {
        if (run === this.run) this.stop('blank');
        return;
      }
    }
    if (run !== this.run) {
      release(stream);
      return;
    }
    this.state.setState({is: 'starting', step: 'finder'}, true);
    try {
      await this.ready(this.engine);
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
    this.byScreen = false;
    this.playedTo = this.video.currentTime;
    this.state.setState({is: 'on', paused: stream.getVideoTracks().some(track => track.muted)}, true);
    this.watch = setInterval(() => { this.check(run); }, CHECK_MS);
    this.next(run);
  }

  /** The camera's picture into the page; an error when none has come after a while. */
  private async show(stream: MediaStream, run: number) {
    const {video} = this;
    this.stream = stream;
    for (const track of stream.getVideoTracks()) {
      const mine = () => run === this.run && this.stream === stream;
      track.addEventListener('ended', () => { if (mine()) this.stop('taken'); });
      track.addEventListener('mute', () => { if (mine()) this.pause(true); });
      track.addEventListener('unmute', () => { if (mine()) this.pause(false); });
    }
    video.srcObject = stream;
    // WebKit's play() may never answer; the size of the picture says that it is there.
    const played = video.play();
    await within(new Promise<void>((ok, no) => {
      const there = () => { if (video.videoWidth) ok(); };
      for (const word of ['loadedmetadata', 'loadeddata', 'playing', 'resize']) {
        video.addEventListener(word, there, {once: true});
      }
      played.then(ok, no);
      there();
    }), FIRST_MS);
  }

  /** What this iPad's camera gives the hand finder, in short lines. Null when something else took over meanwhile. */
  async measure(say: (now: Say) => void, cover: (tone: string | null) => void): Promise<Line[] | null> {
    this.stop('new');
    const {media, secure} = this.parts;
    if (this.parts.talking() || !media) {
      this.stop(media ? 'chad' : secure ? 'missing' : 'https');
      return null;
    }
    document.body.append(this.video);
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
    this.video.remove();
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
    const {currentTime} = this.video;
    if (this.stillMs > 2 * CHECK_MS && currentTime > this.playedTo && !this.byScreen) {
      this.byScreen = true;
      this.next(run);
    }
    this.playedTo = currentTime;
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
    const loop = ++this.loop;
    const step = (_now: number, picture?: VideoFrameCallbackMetadata) => {
      if (run !== this.run || loop !== this.loop) return;
      this.look(picture?.captureTime);
      this.next(run);
    };
    if ('requestVideoFrameCallback' in video && !this.byScreen) video.requestVideoFrameCallback(step);
    else requestAnimationFrame(step);
  }

  /** When the picture was taken, on the page's own clock. Browsers do not agree on which clock it is, and a picture
   *  may have waited behind a slow look: a time that is no use for how the hand moves is left out. */
  private when(now: number, taken?: number) {
    if (taken === undefined || taken <= this.takenAt || taken > now || now - taken > LATEST_MS) return {};
    this.takenAt = taken;
    return {taken};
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

// A deliberate voice gesture starts a conversation on the wall, as the room's Voice PE
// does after its wake word. The wall is the device: its microphone goes to PodVoice's own talk engine and the engine
// runs the conversation (it listens, answers, takes follow-ups and ends on silence), as for the puck.
//
// The panel never talks to the add-on itself: the integration relays one authenticated WebSocket
// (custom_components/podvoice/wall_talk.py, /api/podvoice/wall_talk?room=<room>), opened on a path HA signed for it
// (auth/sign_path: a WebSocket cannot carry a header). The engine's protocol is the Talk tab's (gatekeeper/talk.py,
// its browser client in gatekeeper/static/index.html): the wall sends {type: wake} once its microphone runs and the
// engine says hello. With Live on (production), the engine asks for a WebRTC peer (live_offer_request): the wall
// offers its microphone track and an »oai-events« data channel (live_offer), takes the provider's answer (live_answer),
// reports the provider's session.started (live_started) and enables the microphone only when the engine says the
// conversation is ready (live_ready); live_hold / live_stop hold and close it, live_activity reports what WebRTC
// measured, as the Talk tab does. Without Live the older path stands: 20 ms frames of 24 kHz mono PCM16 while the
// engine says the microphone is on, and {type: media} around each reply fetched through the integration (a signed
// one-shot path) and played through the ONE AudioContext the long press created.
//
// iOS (HA's app is a WKWebView): audio starts only from a gesture. The long press creates the AudioContext and the
// <audio> element that plays the Live peer's voice, and calls getUserMedia, all inside the press. WebKit lets a
// MediaStream-backed media element play while the page captures the microphone, and the element was also started in
// the gesture; should it still refuse, the voice is routed through the unlocked AudioContext instead. The element is
// the first choice because the browser's echo canceller knows its output (the Talk tab plays Live the same way).
//
// What the key shows comes from the engine (mic, live_ready and state), never from a local guess. The microphone is
// opened only by the long press and closed when the engine closes it, when the conversation ends, when the page is
// hidden or the panel goes away; the peer closes with it. Every failure says what happened in Danish on the key for a
// moment and ends at rest.
import {create} from 'zustand';
import {z} from 'zod';
import {recordFault} from '../lib/diagnostics/faults';
import {useAnswerSession} from '../lib/ha/answers';
import {callWs} from '../lib/ha/transport';
import type {SvarPillState, VoicePhase} from '../ui';
import {cancelPendingTaps} from '../ui/tap';
import {WallNavigation} from './wall-navigation';

export type WallTalkPhase = 'idle' | 'starting' | 'listening' | 'followup' | 'thinking' | 'speaking' | 'failed';

export interface WallTalkState {
  phase: WallTalkPhase;
  /** Keep a board explicitly opened by Chad interactive while the talk continues in the topbar. */
  board?: boolean;
  /** User preference for this talk only. Separate from an iOS interruption or an engine hold. */
  muted?: boolean;
  /** What went wrong, in the words the Svar key shows (phase »failed« only). */
  failure: string | null;
}

/** The key's words for a failure; short, they stand on the Svar key. */
export const FAILURE = {
  micHttps: 'Mikrofon kræver HTTPS',
  micDenied: 'Mikrofonen er ikke tilladt',
  micMissing: 'Ingen mikrofon fundet',
  micBusy: 'Mikrofonen er optaget',
  micUnavailable: 'Mikrofonen kan ikke bruges her',
  network: 'Kan ikke oprette forbindelse',
  unavailable: 'PodVoice svarer ikke',
  unknownRoom: 'Rummet kendes ikke af PodVoice',
  context: 'Kan ikke fortsætte fra dette svar',
  refused: 'Samtalen kunne ikke starte',
  lost: 'Forbindelsen blev afbrudt',
  noCredit: 'Saldoen hos OpenAI er brugt.',
  missingKey: 'Nøglen til OpenAI mangler. Tilføj den i PodVoice.',
  invalidKey: 'Nøglen til OpenAI blev afvist. Ret den i PodVoice.',
  providerDown: 'Taletjenesten er nede lige nu. Prøv om lidt.',
  waking: 'PodVoice starter. Vent et øjeblik',
  broken: 'Samtalen blev afbrudt',
} as const;

/** The engine's own reasons (gatekeeper/talk.py TalkUnavailable, _ACTIONABLE); any other code is unknown here. */
const REASON = new Map<unknown, string>([
  ['unknown_room', FAILURE.unknownRoom], ['no_credit', FAILURE.noCredit], ['missing_key', FAILURE.missingKey],
  ['invalid_key', FAILURE.invalidKey], ['provider_down', FAILURE.providerDown],
  ['starting', FAILURE.waking],
]);
/** These do not pass by themselves: they stand until the user acts. */
const STANDING: ReadonlySet<string | null> = new Set([FAILURE.noCredit, FAILURE.missingKey, FAILURE.invalidKey]);

/** How long a failure stands on the key before it rests again. */
export const FAILURE_SHOW_MS = 4000;
/** The engine has this long to say hello and the microphone this long to open before the start is given up. */
export const START_TIMEOUT_MS = 8000;
/** The engine gives the adapter 2 s for silence. Never hold the next deliberate start indefinitely. */
export const STOP_RECEIPT_MS = 2500;
/** From the wake until the engine says the conversation listens: its own provider connect is bounded at 8 s
 *  (gatekeeper/constants.py CONNECT_TIMEOUT_S), the WebRTC handshake runs inside that. */
export const LIVE_START_TIMEOUT_MS = 15_000;
export const MIC_PROMPT_TIMEOUT_MS = 30_000;
/** Leave six of the engine's eight seconds for the provider and data-channel handshake. */
export const ICE_TIMEOUT_MS = 2000;
const SIGN_DELAYS_MS = [150, 300, 600];
/** How often the Live peer's measured audio is reported (the Talk tab's cadence). */
export const ACTIVITY_MS = 250;
/** Measured output from this level (RMS, 0..1) is Chad speaking; quiet this long, he has finished. */
const VOICE_LEVEL = 0.01;
const VOICE_QUIET_MS = 1000;
export const TALK_PATH = '/api/podvoice/wall_talk';
const RATE = 24000;
const FRAME = 480; // 20 ms at 24 kHz

export const useWallTalk = create<WallTalkState>(() => ({phase: 'idle', failure: null}));

/** Sender level from the existing WebRTC measurements, 0..1. Absent evidence is not silence.
 *  Keep samples outside the navigation store so only the microphone meter repaints. */
export const useWallMicLevel = create<number | null>(() => null);

/** Incoming WebRTC audio, 0..1 or unknown. A sample is not proof of audible playback. */
export const useWallOutputLevel = create<number | null>(() => null);

function clearLevels() {
  useWallMicLevel.setState(null);
  useWallOutputLevel.setState(null);
}

/** A talk is running (from the hold until it ends). */
export const talking = (state: WallTalkState) => state.phase !== 'idle' && state.phase !== 'failed';

/** The key's words while the hold's talk is starting (the engine has not said it listens yet): busy, not at rest,
 *  so nobody speaks into a microphone that is not open yet (owner, 8 Dec: »jeg ved ikke hvornår jeg skal starte«). */
export const STARTING_LABEL = 'Et øjeblik…';
/** The key's words while the wall's own talk listens: the moment to speak, said outright. */
export const LISTENING_LABEL = 'Tal nu';

/** What the Svar key shows for the wall's own talk (null: no talk, the room's voice phase shows). Listening,
 *  thinking and answering are the engine's own states; waiting for a follow-up scatters the grille as on the puck. */
export function talkPill(state: WallTalkState):
  {state: SvarPillState; voice?: VoicePhase; label?: string} | null {
  switch (state.phase) {
    case 'starting':
      return {state: 'taenker', label: STARTING_LABEL};
    case 'listening':
      return {state: 'lytter', label: LISTENING_LABEL};
    case 'followup':
      return {state: 'lytter', voice: 'chat'};
    case 'thinking':
      return {state: 'taenker'};
    case 'speaking':
      return {state: 'svarer'};
    case 'failed':
      return {state: 'fejl', label: state.failure ?? FAILURE.refused};
    default:
      return null;
  }
}

// --- what the client needs from the browser (injected, so the state machine is tested without one) ---------------

export interface SocketLike {
  binaryType: string;
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: {data: unknown}) => void) | null;
  onclose: ((event: {code: number; reason?: string}) => void) | null;
  onerror: (() => void) | null;
  send(data: string | ArrayBuffer): void;
  close(code?: number): void;
}

/** The parts of WebRTC the wall's Live peer uses (an RTCPeerConnection and its data channel, stats and senders). */
export interface StatsLike {
  forEach(callback: (row: Record<string, unknown>) => void): void;
}

export interface SenderLike {
  readonly track: MediaStreamTrack | null;
  replaceTrack?(track: MediaStreamTrack): Promise<void>;
  getStats?(): Promise<StatsLike>;
}

export interface ReceiverLike {
  getStats?(): Promise<StatsLike>;
}

export interface ChannelLike {
  onmessage: ((event: {data: unknown}) => void) | null;
  onclose: (() => void) | null;
  close(): void;
}

export interface PeerLike {
  readonly localDescription: {sdp: string} | null;
  readonly iceGatheringState: string;
  readonly connectionState: string;
  ontrack: ((event: {streams: readonly MediaStream[]; track: MediaStreamTrack; receiver: ReceiverLike}) => void)
    | null;
  onconnectionstatechange: (() => void) | null;
  onicegatheringstatechange: (() => void) | null;
  addTrack(track: MediaStreamTrack, stream: MediaStream): SenderLike;
  addTransceiver?(kind: 'audio', init: {direction: 'sendrecv'}): {sender: SenderLike};
  createDataChannel(label: string): ChannelLike;
  createOffer(): Promise<{type: RTCSdpType; sdp?: string}>;
  setLocalDescription(description: {type: RTCSdpType; sdp?: string}): Promise<void>;
  setRemoteDescription(description: {type: RTCSdpType; sdp: string}): Promise<void>;
  close(): void;
}

/** The element the Live peer's voice plays in (an <audio>). */
export interface SpeakerLike {
  srcObject: MediaProvider | null;
  readonly currentTime: number;
  readonly paused: boolean;
  readonly muted: boolean;
  readonly volume: number;
  readonly readyState: number;
  play(): Promise<void>;
  pause(): void;
}

export interface TalkDeps {
  insecureContext?(): boolean;
  /** Only a request known never to have left HA's frontend can wait for reconnection. */
  signPath(path: string): Promise<string | null | {outcome: 'not_sent'}>;
  /** The page's base: a signed path is resolved against it (the iframe's base is on HA's origin). */
  base(): string;
  openSocket(url: string): SocketLike;
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createAudioContext(): AudioContext | null;
  fetch(url: string, init: {signal: AbortSignal}): Promise<Response>;
  /** Captures the microphone into 20 ms PCM16 frames on the given context; returns its stop. */
  capture(context: AudioContext, stream: MediaStream, onFrame: (frame: ArrayBuffer) => void): Promise<() => void>;
  /** A new WebRTC peer for one Live attempt, or null (no WebRTC here). */
  createPeer(): PeerLike | null;
  prepareLive?(room: string, sdp: string): Promise<{token: string; ttl_s: number} | null>;
  /** The <audio> element for the Live peer's voice; made inside the long press. */
  createSpeaker(): SpeakerLike | null;
  /** A monotonic clock in ms (the Talk tab's performance.now()). */
  now(): number;
  /** The short »speak now« tone, played once when the microphone first opens (on the long press's context). */
  cue?(context: AudioContext): void;
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

// The »speak now« tone: two soft rising notes (A5 → E6, 90 ms each), quiet beside the room's ducked music. Siri's
// and the puck's way of saying the microphone is open; the long press is the tap that asks for it.
export function playReadyCue(context: AudioContext) {
  const start = context.currentTime + 0.02;
  const gain = context.createGain();
  gain.connect(context.destination);
  gain.gain.setValueAtTime(0.0001, start);
  for (const [index, hz] of [880, 1318.5].entries()) {
    const at = start + index * 0.09;
    const tone = context.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(hz, at);
    gain.gain.exponentialRampToValueAtTime(0.12, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.085);
    tone.connect(gain);
    tone.start(at);
    tone.stop(at + 0.09);
  }
}

const preparationSchema = z.object({token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), ttl_s: z.number().positive()});
const providerId = /^[A-Za-z0-9_.:-]{1,256}$/;
const signedSchema = z.object({path: z.string().min(1).max(4096)});

export function browserDeps(win: Window & typeof globalThis = window): TalkDeps {
  return {
    insecureContext: () => !win.isSecureContext,
    prepareLive: async (room, sdp) => {
      const result = await callWs({type: 'podvoice/prepare_live', room, sdp}, preparationSchema);
      return result.ok ? result.value : null;
    },
    signPath: async path => {
      const answer = await callWs({type: 'auth/sign_path', path, expires: 30}, signedSchema);
      if (!answer.ok && answer.outcome === 'not_sent') return {outcome: 'not_sent'};
      return answer.ok && answer.value.path.startsWith('/') ? answer.value.path : null;
    },
    base: () => win.document.baseURI,
    openSocket: url => new win.WebSocket(url) as unknown as SocketLike,
    getUserMedia: constraints => {
      const media = (win.navigator as Partial<Navigator>).mediaDevices;
      if (!win.isSecureContext || typeof media?.getUserMedia !== 'function') {
        return Promise.reject(new DOMException('no microphone api', 'NotSupportedError'));
      }
      return media.getUserMedia(constraints);
    },
    createAudioContext: () => {
      const Context = win.AudioContext as typeof AudioContext | undefined;
      if (!Context) return null;
      try {
        return new Context({latencyHint: 'interactive'});
      } catch {
        return null;
      }
    },
    fetch: (url, init) => win.fetch(url, {...init, cache: 'no-store', credentials: 'same-origin'}),
    capture: captureFrames,
    createPeer: () => {
      const Peer = win.RTCPeerConnection as typeof RTCPeerConnection | undefined;
      if (typeof Peer !== 'function') return null;
      try {
        return new Peer() as unknown as PeerLike;
      } catch {
        return null;
      }
    },
    createSpeaker: () => {
      const audio = win.document.createElement('audio');
      audio.autoplay = true;
      audio.setAttribute('playsinline', '');
      return audio;
    },
    now: () => win.performance.now(),
    cue: playReadyCue,
    setTimeout: (handler, ms) => win.setTimeout(handler, ms),
    clearTimeout: handle => {
      win.clearTimeout(handle as number);
    },
  };
}

// --- the 24 kHz framer ------------------------------------------------------------------------------------------------

/** Turns float samples at `inRate` into `frame`-sample PCM16 frames at `outRate`: each output sample is the mean of
 *  the input interval it covers (a box filter, so 48 kHz → 24 kHz does not alias as dropping samples would). It
 *  closes over nothing, so the capture worklet runs this very function (its source is inlined there). */
export function pcmFramer(inRate: number, outRate: number, frame: number, emit: (frame: ArrayBuffer) => void) {
  const step = inRate / outRate;
  let out = new Int16Array(frame);
  let filled = 0;
  let sum = 0;
  let count = 0;
  let travelled = 0;
  return (samples: Float32Array) => {
    for (const sample of samples) {
      sum += sample;
      count += 1;
      travelled += 1;
      if (travelled >= step) {
        travelled -= step;
        const value = Math.max(-1, Math.min(1, sum / count));
        out[filled++] = value < 0 ? Math.round(value * 32768) : Math.round(value * 32767);
        sum = 0;
        count = 0;
        if (filled === frame) {
          emit(out.buffer);
          out = new Int16Array(frame);
          filled = 0;
        }
      }
    }
  };
}

// The capture: an AudioWorklet (inlined as a Blob URL, loaded once per context) frames the microphone off the main
// thread. Nothing is heard: the graph ends in a muted gain. A web view without AudioWorklet (iOS before 14.5) has no
// capture: the talk says the microphone cannot be used here.
const workletLoaded = new WeakSet<AudioContext>();

async function captureFrames(context: AudioContext, stream: MediaStream, onFrame: (frame: ArrayBuffer) => void) {
  if (typeof AudioWorkletNode !== 'function') throw new Error('no AudioWorklet');
  if (!workletLoaded.has(context)) {
    const code = `const pcmFramer = ${pcmFramer.toString()};
class PodViewMic extends AudioWorkletProcessor {
  constructor() { super(); this.push = pcmFramer(sampleRate, ${String(RATE)}, ${String(FRAME)},
    frame => this.port.postMessage(frame, [frame])); }
  process(inputs) { const channel = inputs[0] && inputs[0][0]; if (channel) this.push(channel); return true; }
}
registerProcessor('podview-mic', PodViewMic);`;
    const url = URL.createObjectURL(new Blob([code], {type: 'application/javascript'}));
    try {
      await context.audioWorklet.addModule(url);
      workletLoaded.add(context);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const source = context.createMediaStreamSource(stream);
  const mute = context.createGain();
  mute.gain.value = 0;
  const node = new AudioWorkletNode(context, 'podview-mic', {numberOfInputs: 1, numberOfOutputs: 1});
  node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    onFrame(event.data);
  };
  source.connect(node);
  node.connect(mute);
  mute.connect(context.destination);
  return () => {
    node.port.onmessage = null;
    source.disconnect();
    node.disconnect();
    mute.disconnect();
  };
}

// --- a reply: the engine's stream, played as it arrives -------------------------------------------------------------

// The engine's Live reply is a never-ending WAV header and 24 kHz PCM16 until the stream ends (live_audio.py); an
// older reply (FLAC) is decoded whole. Either way it plays through the one AudioContext.
class ReplyPlayer {
  #sources = new Set<AudioBufferSourceNode>();
  #next = 0;
  #abort = new AbortController();
  #stopped = false;

  private readonly context: AudioContext;

  constructor(context: AudioContext) {
    this.context = context;
  }

  isStopped(): boolean {
    return this.#stopped;
  }

  /** Plays the reply; `started` once its first sound is scheduled; resolves when the last sound has ended. */
  async play(response: Response, started: () => void): Promise<void> {
    const kind = response.headers.get('Content-Type') ?? '';
    let announced = false;
    const announce = () => {
      if (!announced) {
        announced = true;
        started();
      }
    };
    if (kind.includes('wav') && response.body) {
      const reader = response.body.getReader();
      let header: Uint8Array | null = new Uint8Array(0);
      let odd: number | null = null;
      for (;;) {
        const {done, value} = await reader.read();
        if (done || this.#stopped) break;
        let bytes: Uint8Array = value;
        if (header) {
          const joined: Uint8Array = new Uint8Array(header.length + bytes.length);
          joined.set(header);
          joined.set(bytes, header.length);
          const start = wavDataStart(joined);
          if (start === null) {
            header = joined;
            continue;
          }
          header = null;
          bytes = joined.subarray(start);
        }
        if (odd !== null) {
          const joined = new Uint8Array(bytes.length + 1);
          joined[0] = odd;
          joined.set(bytes, 1);
          bytes = joined;
          odd = null;
        }
        if (bytes.length % 2) {
          odd = bytes[bytes.length - 1] ?? 0;
          bytes = bytes.subarray(0, bytes.length - 1);
        }
        if (bytes.length) {
          this.#schedule(pcmToFloat(bytes), RATE);
          announce();
        }
      }
      if (this.#stopped) reader.cancel().catch(() => undefined);
    } else {
      const decoded = await this.context.decodeAudioData(await response.arrayBuffer());
      if (!this.#stopped) {
        this.#scheduleBuffer(decoded);
        announce();
      }
    }
    announce();
    await this.#drained();
  }

  get signal() {
    return this.#abort.signal;
  }

  stop() {
    this.#stopped = true;
    this.#abort.abort();
    for (const source of this.#sources) {
      try {
        source.stop();
      } catch {
        // Never started or already ended.
      }
      source.disconnect();
    }
    this.#sources.clear();
  }

  #schedule(samples: Float32Array, rate: number) {
    const buffer = this.context.createBuffer(1, samples.length, rate);
    buffer.getChannelData(0).set(samples);
    this.#scheduleBuffer(buffer);
  }

  #scheduleBuffer(buffer: AudioBuffer) {
    if (this.#stopped) return;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);
    const at = Math.max(this.context.currentTime + 0.03, this.#next);
    source.start(at);
    this.#next = at + buffer.duration;
    this.#sources.add(source);
    source.onended = () => {
      this.#sources.delete(source);
      source.disconnect();
    };
  }

  #drained(): Promise<void> {
    return new Promise(resolve => {
      const check = () => {
        if (this.#stopped || this.#sources.size === 0) resolve();
        else setTimeout(check, 50);
      };
      check();
    });
  }
}

/** Where a WAV's sample data starts, once the header up to its data chunk is there (null until then). */
export function wavDataStart(bytes: Uint8Array): number | null {
  const text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12) return null;
  if (text(0) !== 'RIFF' || text(8) !== 'WAVE') return 0;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const size = new DataView(bytes.buffer, bytes.byteOffset + at + 4, 4).getUint32(0, true);
    if (text(at) === 'data') return at + 8;
    at += 8 + size + (size % 2);
  }
  return null;
}

export function pcmToFloat(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const out = new Float32Array(bytes.length / 2);
  for (let index = 0; index < out.length; index++) out[index] = view.getInt16(index * 2, true) / 32768;
  return out;
}

// --- one talk ---------------------------------------------------------------------------------------------------------

const MIC = {echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1};

function micFailure(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return FAILURE.micDenied;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return FAILURE.micMissing;
  if (name === 'NotReadableError' || name === 'AbortError') return FAILURE.micBusy;
  return FAILURE.micUnavailable;
}

// The relay, the provider and the browser may all supply private details. Only fixed outcomes leave this client.
type TalkOutcome = 'ok' | 'rejected' | 'timeout' | 'unreadable' | 'offline' | 'unavailable' | 'policy' | 'conflict'
  | 'error';

function failureCode(failure: string): TalkOutcome {
  switch (failure) {
    case FAILURE.micDenied: return 'policy';
    case FAILURE.micBusy: return 'conflict';
    case FAILURE.micMissing:
    case FAILURE.micUnavailable:
    case FAILURE.providerDown:
    case FAILURE.waking:
    case FAILURE.unavailable: return 'unavailable';
    case FAILURE.noCredit:
    case FAILURE.missingKey:
    case FAILURE.invalidKey:
    case FAILURE.unknownRoom:
    case FAILURE.refused: return 'rejected';
    default: return 'error';
  }
}

const CLOSE_FAILURE: Record<number, string> = {
  1009: FAILURE.lost,
  4404: FAILURE.unknownRoom,
  4408: FAILURE.lost,
  4503: FAILURE.unavailable,
};

const STATES: Record<string, WallTalkPhase> = {
  LISTENING: 'listening',
  LOUNGE_WINDOW: 'followup',
  THINKING: 'thinking',
  AI_SPEAKING: 'speaking',
};

interface Reply {
  player: ReplyPlayer;
  id: string | null;
  connection: unknown;
  generation: unknown;
}

// --- the Live peer (the Talk tab's openLivePeer / answerLivePeer / handleLiveMessage, for the wall) -------------------

class IceTimeout extends Error {}

interface StatsMark {
  id: unknown;
  timestamp: number;
  generation: number;
  duration: number;
  energy: number;
}

// Local negotiation has no remote endpoint or engine identity until an offer is requested.
interface LocalOffer {
  pc: PeerLike;
  sender: SenderLike;
  channel: ChannelLike;
  describedAt: Promise<number | null>;
  instant?: {token: string; sdp: string; expires: number};
}

// Only one screen and one room can own the silent offer. There is no microphone, audio
// context, remote description, Talk socket or wake until a deliberate press.
let preparation: {
  take(room: string | null, source: TalkDeps): LocalOffer | null;
  suspend(): void;
  resume(): void;
} | null = null;
let nextPrepareAt = 0;

export function prepareWallTalk(room: string, source: TalkDeps = deps ?? (deps = browserDeps())) {
  const request = source.prepareLive?.bind(source);
  if (!request || source.insecureContext?.() || !room || current) return;
  preparation?.suspend();
  let idle: LocalOffer | null = null;
  let timer: unknown = null;
  let backoff = 60_000;
  function visible() {
    if (document.visibilityState !== 'visible') return false;
    try { return window.parent.document.visibilityState === 'visible'; }
    catch { return true; } // Inaccessible host; the panel still has its own visibility guard.
  }
  function suspend() {
    source.clearTimeout(timer);
    timer = null;
    const local = idle;
    idle = null;
    if (local) {
      local.pc.onicegatheringstatechange = null;
      local.channel.close();
      local.pc.close();
    }
  }
  function resume() {
    if (current || timer !== null || !visible()) return;
    timer = source.setTimeout(() => { void begin(); }, Math.max(750, nextPrepareAt - source.now()));
  }
  function failed() {
    suspend();
    nextPrepareAt = source.now() + backoff;
    backoff = Math.min(600_000, backoff * 2);
    resume();
  }
  async function begin() {
    timer = null;
    if (current || !visible() || preparation !== owner || !request) return;
    const pc = source.createPeer();
    if (!pc) return;
    try {
      const sender = pc.addTransceiver?.('audio', {direction: 'sendrecv'}).sender;
      if (!sender?.replaceTrack || sender.track) {
        pc.close();
        return;
      }
      const channel = pc.createDataChannel('oai-events');
      const local: LocalOffer = {pc, sender, channel, describedAt: Promise.resolve(null)};
      idle = local;
      timer = source.setTimeout(failed, 10_000);
      const offer = await pc.createOffer();
      if (idle !== local) return;
      await pc.setLocalDescription(offer);
      if (idle !== local) return;
      local.describedAt = Promise.resolve(source.now());
      const gathered = async () => {
        if (idle !== local || pc.iceGatheringState !== 'complete') return;
        pc.onicegatheringstatechange = null;
        const sdp = pc.localDescription?.sdp;
        if (!sdp || sdp.length > 65_536 || current || !visible()) { suspend(); return; }
        const sentAt = source.now();
        nextPrepareAt = sentAt + 10_500;
        const result = await request(room, sdp).catch(() => null);
        if (idle !== local) return;
        const expires = sentAt + Math.min(result?.ttl_s ?? 0, 600) * 1000;
        if (!result || expires <= source.now()) { failed(); return; }
        local.instant = {token: result.token, sdp, expires};
        backoff = 60_000;
        source.clearTimeout(timer);
        timer = source.setTimeout(() => { suspend(); resume(); }, expires - source.now());
      };
      pc.onicegatheringstatechange = () => { void gathered(); };
      await gathered();
    } catch {
      if (idle?.pc === pc) failed();
      else pc.close();
    }
  }
  const owner = {
    suspend, resume,
    take(target: string | null, clock: TalkDeps) {
      const ready = idle?.instant && target === room && clock === source && visible() &&
        idle.instant.expires > source.now() && idle.pc.connectionState === 'new' &&
        idle.pc.localDescription?.sdp === idle.instant.sdp ? idle : null;
      if (ready) idle = null;
      suspend();
      preparation = null;
      return ready;
    },
  };
  preparation = owner;
  resume();
  return () => {
    if (preparation === owner) {
      suspend();
      preparation = null;
    }
  };
}

interface Peer {
  attemptId: string;
  connectionId: string;
  rotationToken: string | null;
  providerSessionId: string | null;
  generation: number | null;
  pc: PeerLike;
  sender: SenderLike | null;
  receiver: ReceiverLike | null;
  channel: ChannelLike | null;
  /** The voice routed through the AudioContext (only when the element refused to play). */
  routed: AudioNode | null;
  offeredMicrophone: boolean;
  instant: {answer?: string; started?: string} | null;
  ready: boolean;
  held: boolean;
  finalized: boolean;
  cancelIce: (() => void) | null;
  activityTimer: unknown;
  activityBusy: boolean;
  activityEpoch: number;
  activitySeq: number;
  inputStats: StatsMark | null;
  outputStats: StatsMark | null;
}

type AudioRow = Record<string, unknown> & {status: string};

const finiteNonNegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** One stats row of `type` as the engine reads it (gatekeeper/talk.py _activity_audio); unknown unless exactly one. */
export function liveAudioStats(report: StatsLike | null, type: string, previous: StatsMark | null):
  {row: AudioRow; mark: StatsMark | null} {
  const rows: Record<string, unknown>[] = [];
  report?.forEach(row => {
    if (row.type === type && row.kind === 'audio') rows.push(row);
  });
  const only = rows.length === 1 ? rows[0] : undefined;
  if (!only) return {row: {status: 'unknown', reason: 'missing_or_ambiguous_stats'}, mark: null};
  const {timestamp, totalAudioEnergy: energy, totalSamplesDuration: duration, audioLevel: level} = only;
  if (!finiteNonNegative(timestamp) || !finiteNonNegative(energy) || !finiteNonNegative(duration)) {
    return {row: {status: 'unknown', reason: 'missing_stats_fields'}, mark: null};
  }
  if (previous && previous.id === only.id
    && (timestamp <= previous.timestamp || duration <= previous.duration || energy < previous.energy)) {
    return {row: {status: 'unknown', reason: 'nonadvancing_stats'}, mark: null};
  }
  const generation = previous ? previous.generation + (previous.id !== only.id ? 1 : 0) : 1;
  return {
    row: {status: 'observed', stats_timestamp_ms: timestamp, total_audio_energy: energy,
      total_samples_duration: duration,
      audio_level: finiteNonNegative(level) && level <= 1 ? level : null, source_generation: generation},
    mark: {id: only.id, timestamp, generation, duration, energy},
  };
}

// A browser may expose only accumulated energy. Derive local RMS for one advancing interval of the same
// source without changing the observation sent to the engine.
function measuredLevel(stats: ReturnType<typeof liveAudioStats>, previous: StatsMark | null): number | null {
  if (typeof stats.row.audio_level === 'number') return stats.row.audio_level;
  const current = stats.mark;
  if (!current || current.generation !== previous?.generation) return null;
  const power = (current.energy - previous.energy) / (current.duration - previous.duration);
  return power >= 0 && power <= 1 ? Math.sqrt(power) : null;
}

class Talk {
  #socket: SocketLike | null = null;
  #previousStop = stopping;
  #stream: MediaStream | null = null;
  #stopCapture: (() => void) | null = null;
  #capturing = false;
  #micOn = false;
  #muted = false;
  #inputEpoch = 0;
  #hello = false;
  #navigation: WallNavigation | null = null;
  #engaged = false;
  #interruptedPhase: WallTalkPhase | null = null;
  readonly #startedAt: number;
  #establishedMs = 0;
  #replyFailed = false;
  /** When his voice was last measured (null: not since he last fell quiet), and whether the engine says it works. */
  #heardAt: number | null = null;
  #working = false;
  /** Why the engine is closing this conversation on its own (null: it is not). */
  #broken: string | null = null;
  #ended = false;
  #woke = false;
  #answerUse = false;
  #wakeAccepted = false;
  #wakeId = '';
  #timer: unknown = null;
  #signTimer: unknown = null;
  #reply: Reply | null = null;
  #outRate = RATE;
  #clipAt = 0;
  readonly #clips = new Set<AudioBufferSourceNode>();
  #local: LocalOffer | null = null;
  #attaching = false;
  #peer: Peer | null = null;
  #retired: string[] = [];
  /** The engine's hold of the Live capture (a provider rotation): the next offer must carry its token. */
  #hold: {token: string; attemptId: string; connectionId: string} | null = null;

  #cued = false;

  private readonly room: string;
  private readonly answerContext: AnswerContext | undefined;
  private readonly deps: TalkDeps;
  private readonly context: AudioContext | null;
  private readonly speaker: SpeakerLike | null;
  private readonly onEnd: (talk: Talk, failure: string | null) => void;

  constructor(room: string, deps: TalkDeps, context: AudioContext | null, speaker: SpeakerLike | null,
    onEnd: (talk: Talk, failure: string | null) => void, answerContext?: AnswerContext) {
    this.answerContext = answerContext;
    this.room = room;
    this.deps = deps;
    this.#startedAt = deps.now();
    this.context = context;
    this.speaker = speaker;
    this.onEnd = onEnd;
  }

  start() {
    this.#local = preparation?.take(this.answerContext ? null : this.room, this.deps) ?? null;
    useAnswerSession.setState(null);
    useWallTalk.setState({phase: 'starting', failure: null}, true);
    // iOS's first »allow the microphone?« waits for the owner; the engine then has START_TIMEOUT_MS.
    this.#deadline(MIC_PROMPT_TIMEOUT_MS, FAILURE.micUnavailable);
    // The microphone is asked for at once (inside the long press); the socket is signed and opened beside it.
    void this.#openMic();
    void this.#openSocket();
  }

  /** The owner's stop (a new hold, leaving the page): the engine closes the conversation as for »stop«. */
  stop() {
    if (this.#ended) return;
    // A press on a broken talk's message is not a stop of a good one: the fault is still reported.
    this.#end(null, useWallTalk.getState().phase === 'failed' ? 'error' : undefined, true);
  }

  /** The user's gate only restricts the engine's. A toggle never opens a pending, held or disconnected peer. */
  tellAnswerUse(answer: AnswerContext) {
    if (this.#answerUse && this.#wakeAccepted && !this.#ended) this.#send({type: 'answer_use', answer});
  }

  toggleMicMute() {
    if (this.#ended || (this.#woke && !this.#stream)) return;
    this.#muted = !this.#muted;
    this.#inputEpoch += 1;
    useWallMicLevel.setState(null);
    if (this.#peer) this.#peer.inputStats = null;
    if (!this.#syncInput()) return;
    useWallTalk.setState({muted: this.#muted});
    if (this.#woke) this.#tellMuted();
  }

  /** »Slå mikrofon fra« is a pause: the engine holds the conversation open for up to a minute (talk.py mic_muted). */
  #tellMuted() {
    this.#send({type: 'mic_muted', muted: this.#muted});
  }

  #engineAllowsInput() {
    const peer = this.#peer;
    return !this.#ended && !this.#hold && (peer
      ? peer.ready && !peer.held && !['disconnected', 'failed', 'closed'].includes(peer.pc.connectionState)
      : this.#micOn);
  }

  // Sole writer of enabled. Verify the browser really applied it before showing a muted state.
  #syncInput(forceClosed = false) {
    const enabled = !forceClosed && !this.#muted && this.#engineAllowsInput();
    try {
      const tracks = new Set(this.#stream?.getAudioTracks());
      const sender = this.#peer?.sender?.track ?? this.#local?.sender.track;
      if (sender) tracks.add(sender);
      for (const track of tracks) {
        if (track.enabled !== enabled) track.enabled = enabled;
        if (track.enabled !== enabled) throw new Error('microphone gate');
      }
      return true;
    } catch {
      // If the device refuses the gate, tear down both the peer and capture rather than leave a live sender.
      if (!this.#ended) this.#fail(FAILURE.micUnavailable);
      return false;
    }
  }

  /** Read anew after every await: the talk may have ended meanwhile. */
  isEnded(): boolean {
    return this.#ended;
  }

  async #openMic() {
    try {
      const stream = await this.deps.getUserMedia({audio: MIC});
      if (this.isEnded()) {
        stopTracks(stream);
        return;
      }
      this.#stream = stream;
      // iOS can revoke capture independently of the socket. Never keep showing »Tal nu« for a dead track.
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === 'ended') {
        this.#fail(track ? FAILURE.micUnavailable : FAILURE.micMissing);
        return;
      }
      if (!this.#syncInput(true)) return;
      track.onended = () => {
        if (this.#stream === stream) this.#fail(FAILURE.micUnavailable);
      };
      track.onmute = track.onunmute = () => {
        if (this.#stream !== stream || (this.#muted && !this.#syncInput(true))) return;
        this.#captureReady();
      };
      if (!this.#engaged) this.#deadline(START_TIMEOUT_MS, FAILURE.unavailable);
      const local = this.#local;
      if (local?.instant) {
        this.#attaching = true;
        try {
          await local.sender.replaceTrack?.(track);
          if (local.sender.track !== track || track.enabled || this.deps.now() >= local.instant.expires) {
            this.#discardLocal();
          }
        } catch {
          this.#discardLocal(); // Nothing went to Talk yet. A normal local offer can still use this gesture.
        } finally {
          this.#attaching = false;
        }
        if (this.#ended || this.#stream !== stream) return;
      }
      this.#wake();
      // Gather locally during HA signing, socket setup and wake. No SDP is sent from here.
      if (!this.#ended && !this.#peer) this.#local ??= this.#prepareLocal(stream, track);
    } catch (error) {
      if (!this.#ended) this.#fail(micFailure(error));
    }
  }

  // Without Live the engine takes 24 kHz PCM16 over the socket: the capture starts when it first opens the microphone.
  async #startCapture() {
    const stream = this.#stream;
    if (this.#capturing || !stream) return;
    this.#capturing = true;
    try {
      if (!this.context) throw new Error('no audio context');
      const stop = await this.deps.capture(this.context, stream, frame => {
        if (!this.#muted && this.#micOn && !this.#peer && this.#stream === stream && this.#captureAvailable() &&
            this.#socket?.readyState === 1) this.#socket.send(frame);
      });
      if (this.isEnded() || this.#stream !== stream) {
        stop();
        return;
      }
      this.#stopCapture = stop;
      this.context.onstatechange = () => {
        if (this.#stream === stream) this.#captureReady();
      };
      this.#captureReady();
    } catch {
      if (!this.#ended) this.#fail(FAILURE.micUnavailable);
    }
  }

  async #openSocket(attempt = 0) {
    const path = `${TALK_PATH}?room=${encodeURIComponent(this.room)}`;
    let signed: Awaited<ReturnType<TalkDeps['signPath']>>;
    try {
      signed = await this.deps.signPath(path);
    } catch {
      signed = null;
    }
    if (this.#ended) return;
    if (signed && typeof signed === 'object') {
      const delay = SIGN_DELAYS_MS[attempt];
      if (delay !== undefined) {
        this.#signTimer = this.deps.setTimeout(() => {
          if (!this.#ended) void this.#openSocket(attempt + 1);
        }, delay);
        return;
      }
    }
    if (!signed || typeof signed !== 'string') {
      this.#fail(FAILURE.unavailable);
      return;
    }
    // HA retires the previous wall socket as soon as the new one opens. Prepare media and
    // sign in parallel, but let the previous Stop finish before replacing its receipt channel.
    const previous = this.#previousStop;
    if (previous) {
      if (previous.expired()) previous.finish();
      const result = await previous.done;
      this.#previousStop = null;
      if (this.isEnded()) return;
      if (result === 'rejected') {
        this.#fail(FAILURE.refused);
        return;
      }
    }
    let socket: SocketLike;
    try {
      const url = new URL(signed, this.deps.base());
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = this.deps.openSocket(url.href);
    } catch {
      this.#fail(FAILURE.unavailable);
      return;
    }
    this.#socket = socket;
    socket.binaryType = 'arraybuffer';
    socket.onmessage = event => {
      if (!this.#ended) this.#receive(event.data);
    };
    socket.onclose = event => {
      if (this.#ended) return;
      // custom_components/podvoice/wall_talk.py says with 4503 whether PodVoice is on its way up or gone.
      const failure = event.code === 4503 && event.reason === 'starting' ? FAILURE.waking : CLOSE_FAILURE[event.code];
      if (event.code === 4409) this.#end(null); // a newer talk took over: it shows its own state
      else if (failure) {
        const code = event.code === 4408 ? 'timeout' : event.code === 1009 ? 'unreadable' : failureCode(failure);
        this.#fail(failure, code);
      } else if (!this.#engaged) this.#fail(FAILURE.unavailable);
      else if (event.code === 1000) this.#finish();
      else this.#fail(FAILURE.lost, 'offline');
    };
    socket.onerror = () => {
      // onclose follows and says what happened.
    };
  }

  #wake() {
    if (this.#woke || !this.#hello || !this.#stream || this.#attaching || this.#ended) return;
    this.#woke = true;
    this.#wakeId = `wall-${Math.random().toString(36).slice(2, 12)}`;
    const track = this.#stream.getAudioTracks()[0];
    const settings = track?.getSettings() ?? {};
    this.#send({type: 'mic_config', context_rate: this.context?.sampleRate ?? null,
      track_rate: settings.sampleRate ?? null, echo_cancellation: settings.echoCancellation ?? null,
      noise_suppression: settings.noiseSuppression ?? null, auto_gain_control: settings.autoGainControl ?? null});
    this.#send({type: 'wake', ...(this.#navigation ? {navigation: true} : {}),
      ...(this.answerContext ? {answer_context: this.#answerUse ? this.answerContext
        : {...this.answerContext, use: undefined}} : {}),
      command_id: this.#wakeId});
    if (this.#muted) this.#tellMuted();
    // A Live conversation opens a WebRTC peer and the provider before it listens.
    if (!this.#engaged) this.#deadline(LIVE_START_TIMEOUT_MS, FAILURE.refused);
  }

  #receive(data: unknown) {
    if (typeof data !== 'string') {
      if (data instanceof ArrayBuffer) this.#clip(data);
      return;
    }
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (!parsed || typeof parsed !== 'object') return;
      message = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    const fresh = this.#navigation?.receive(message);
    switch (message.type) {
      case 'navigate':
        if (!fresh) return;
        this.#navigation?.request(message, () => current === this && !this.#ended && this.#woke &&
          this.#engaged && !this.#hold && this.#socket?.readyState === 1 && useWallTalk.getState().phase !== 'starting',
          () => { useWallTalk.setState({board: true}); }, result => { this.#send(result); });
        return;
      case 'hello':
        if (this.#hello) return;
        // Older HA relays silently filter navigate_result. Only advertise support on a two-way bridge.
        if (message.wall_navigation === true && message.v === 2 && typeof message.connection_id === 'string' &&
            /^[a-f0-9]{32}$/.test(message.connection_id) && typeof message.seq === 'number' &&
            Number.isSafeInteger(message.seq) && message.seq > 0) {
          this.#navigation = new WallNavigation(message.connection_id, message.seq);
        }
        if (this.answerContext && message.answer_context !== true) {
          this.#fail(FAILURE.context);
          return;
        }
        // An older add-on refuses an answer it does not know every part of.
        this.#answerUse = message.answer_use === true;
        this.#hello = true;
        if (typeof message.rate === 'number' && message.rate >= 8000 && message.rate <= 48000) {
          this.#outRate = message.rate;
        }
        this.#wake();
        return;
      case 'command_result':
        if (typeof message.command_id === 'string' && message.command_id.startsWith('wall-')) {
          if (message.status === 'accepted') {
            this.#wakeAccepted = true;
            // session_id is the history key, distinct from the WebRTC provider id and any previous thread.
            const id = message.session_id;
            if (fresh && current === this && this.#woke && message.command_id === this.#wakeId &&
                typeof id === 'string' && /^talk:[0-9]{1,24}$/.test(id)) {
              useAnswerSession.setState({room: this.room, sessionId: id, until: Infinity});
            }
          } else this.#fail(message.code === 'answer_context_unavailable' ? FAILURE.context : FAILURE.refused);
        }
        return;
      case 'mic':
        this.#mic(message.on === true);
        return;
      case 'state':
        this.#state(String(message.state));
        return;
      case 'play':
        void this.#play(message);
        return;
      case 'stop_playback':
        this.#stopPlayback(message);
        return;
      case 'live_offer_request':
        void this.#openPeer(message);
        return;
      case 'live_instant':
      case 'live_answer':
        void this.#answerPeer(message);
        return;
      case 'live_ready':
        this.#liveReady(message);
        return;
      case 'live_hold':
        this.#liveHold(message);
        return;
      case 'live_stop':
        this.#liveStop(message);
        return;
      case 'live_finalized':
        if (this.#peer && this.#matches(this.#peer, message)) this.#peer.finalized = true;
        return;
      case 'error':
        if (!this.#engaged) {
          this.#fail(REASON.get(message.code) ?? FAILURE.refused);
          return;
        }
        this.#replyFailed = true;
        this.#broken = REASON.get(message.code) ?? FAILURE.broken;
        if (!this.#peer && !this.#micOn) this.#showBroken();
        return;
      default:
        return;
    }
  }

  #mic(on: boolean) {
    // A PCM gate cannot enable a Live sender. Only its matching live_ready can do that.
    if (on && (!this.#woke || this.#peer || this.#hold || !this.#stream)) return;
    const closing = this.#micOn || this.#engaged;
    this.#micOn = on;
    if (on) {
      this.#discardLocal();
      if (this.#syncInput()) void this.#startCapture();
      return;
    }
    // The engine closed the microphone: so does the wall (it is never open without the engine listening).
    if (closing) this.#closeMic();
  }

  #state(state: string) {
    if (state === 'IDLE') {
      // A conversation the engine opened and closed again before it listened did not start.
      if (this.#engaged) this.#finish();
      else if (this.#wakeAccepted) this.#fail(FAILURE.refused);
      return;
    }
    const phase = STATES[state];
    // The engine can already be LISTENING while a browser track is still silent or an AudioWorklet loads.
    if (!phase || !this.#engaged || useWallTalk.getState().phase === 'failed') return;
    this.#working = phase === 'thinking';
    // Listening again, the conversation got over the fault it reported.
    if (phase === 'listening' || phase === 'followup') this.#broken = null;
    // While he is heard, that is what stands; the engine's state follows when he is quiet (#voice).
    if (this.#heardAt !== null && useWallTalk.getState().phase === 'speaking') return;
    if (this.#interruptedPhase) {
      this.#interruptedPhase = phase;
      return;
    }
    if (useWallTalk.getState().phase === 'starting') return;
    if ((phase === 'listening' || phase === 'followup') && !this.#captureAvailable()) return;
    useWallTalk.setState({phase});
  }

  // The engine closes a broken conversation for up to four seconds more. The microphone is already closed, so the
  // wall says at once what happened; a press meanwhile starts a new talk (holdToTalk).
  #showBroken() {
    if (this.#broken && !this.#ended) useWallTalk.setState({phase: 'failed', failure: this.#broken}, true);
  }

  #finish() {
    if (this.#broken) this.#fail(this.#broken, 'error');
    else this.#end(null, 'ok');
  }

  #deadline(ms: number, failure: string) {
    this.deps.clearTimeout(this.#timer);
    this.#timer = this.deps.setTimeout(() => {
      this.#fail(failure, 'timeout');
    }, ms);
  }

  // A deliberately disabled input is not a failed connection. Device mute, a suspended audio
  // context and a disconnected peer still have their normal recovery deadlines.
  #captureAvailable() {
    const track = this.#track();
    if (!track || track.muted || track.readyState !== 'live' || (!this.#muted && !track.enabled)) return false;
    return this.#engineAllowsInput() && (!!this.#peer || (!!this.#stopCapture && this.context?.state === 'running'));
  }

  /** iOS may temporarily mute a live track. Keep the same session, never reopen a closed microphone. */
  #captureReady() {
    if (this.#peer ? !this.#peer.ready : !this.#stopCapture) return;
    if (!this.#captureAvailable()) {
      useWallMicLevel.setState(null);
      const phase = useWallTalk.getState().phase;
      if (!this.#interruptedPhase) {
        this.#interruptedPhase = phase === 'starting' ? 'listening' : phase;
        useWallTalk.setState({phase: 'starting'});
        const disconnected = this.#peer?.pc.connectionState === 'disconnected';
        this.#deadline(START_TIMEOUT_MS, disconnected ? FAILURE.lost : FAILURE.micUnavailable);
      }
      return;
    }
    if (useWallTalk.getState().phase !== 'starting') return;
    if (!this.#engaged) this.#establishedMs = this.deps.now() - this.#startedAt;
    this.#engaged = true;
    this.deps.clearTimeout(this.#timer);
    this.#timer = null;
    const peer = this.#peer;
    if (peer?.rotationToken) {
      this.#send({type: 'live_resumed', rotation_token: peer.rotationToken,
        capture_ready: true, ...Talk.#identity(peer)});
      peer.rotationToken = null;
    }
    const phase = this.#interruptedPhase ?? 'listening';
    this.#interruptedPhase = null;
    useWallTalk.setState({phase});
    if (this.#muted || this.#cued || !this.context) return;
    this.#cued = true;
    try {
      this.deps.cue?.(this.context);
    } catch {
      // The tone is a courtesy: the key says »Tal nu« without it.
    }
  }

  // --- Live over WebRTC ---------------------------------------------------------------------------------------------

  #current(peer: Peer | null): peer is Peer {
    return peer !== null && peer === this.#peer && !this.#ended;
  }

  #matches(peer: Peer, message: Record<string, unknown>): boolean {
    return peer.attemptId === message.attempt_id && peer.connectionId === message.connection_id
      && peer.providerSessionId === message.provider_session_id && peer.generation === message.generation;
  }

  static #identity(peer: Peer) {
    return {attempt_id: peer.attemptId, provider_session_id: peer.providerSessionId, generation: peer.generation};
  }

  #track(): MediaStreamTrack | null {
    const track = this.#stream?.getAudioTracks()[0];
    return track && track.readyState !== 'ended' ? track : null;
  }

  #prepareLocal(stream: MediaStream, track: MediaStreamTrack): LocalOffer | null {
    const pc = this.deps.createPeer();
    if (!pc) return null;
    try {
      if (!this.#syncInput(true)) {
        pc.close();
        return null;
      }
      const sender = pc.addTrack(track, stream);
      if (sender.track !== track) throw new Error('unexpected microphone sender');
      const channel = pc.createDataChannel('oai-events');
      const describedAt = pc.createOffer().then(async offer => {
        if (this.#ended || pc.connectionState === 'closed') return null;
        await pc.setLocalDescription(offer);
        return this.deps.now();
      }).catch(() => null); // A cancelled or failed local attempt may have no waiter yet.
      return {pc, sender, channel, describedAt};
    } catch {
      pc.close();
      return null;
    }
  }

  #discardLocal() {
    const local = this.#local;
    this.#local = null;
    local?.channel.close();
    local?.pc.close();
  }

  async #openPeer(message: Record<string, unknown>) {
    const attemptId = message.attempt_id;
    const connectionId = message.connection_id;
    if (!this.#woke || typeof attemptId !== 'string' || typeof connectionId !== 'string') return;
    if (this.#retired.includes(attemptId) || this.#peer?.attemptId === attemptId) return;
    const rotation = typeof message.rotation_token === 'string' ? message.rotation_token : null;
    const hold = this.#hold;
    // A rotation's offer is answered only for the engine's own hold on this socket; a fresh one only without a token.
    if (rotation !== null
      ? hold?.token !== rotation || hold.connectionId !== connectionId
      : message.rotation_token != null) return;
    this.#hold = null;
    this.#closePeer();
    const stream = this.#stream;
    const track = this.#track();
    const local = stream && track ? this.#local ?? this.#prepareLocal(stream, track) : null;
    if (!track || !local) {
      this.#refuseOffer(attemptId);
      return;
    }
    this.#local = null; // Only this attempt owns this offer. Rotations always build fresh ones.
    const {pc, sender, channel} = local;
    const peer: Peer = {attemptId, connectionId, rotationToken: rotation, providerSessionId: null, generation: null,
      pc, sender, receiver: null, channel, routed: null, offeredMicrophone: false, instant: null, ready: false,
      held: false, finalized: false, cancelIce: null, activityTimer: null, activityBusy: false, activityEpoch: 0,
      activitySeq: 0, inputStats: null, outputStats: null};
    this.#peer = peer;
    try {
      pc.ontrack = event => {
        if (!this.#current(peer)) return;
        if (peer.receiver) {
          this.#liveFault(peer);
          return;
        }
        peer.receiver = event.receiver;
        this.#hear(peer, event.streams[0] ?? new MediaStream([event.track]));
      };
      pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        if (state === 'failed' || state === 'closed') {
          this.#liveFault(peer);
          return;
        }
        // A brief transport interruption is recoverable on the same peer. Never re-open a held or retired track.
        if (!this.#current(peer) || !peer.ready || peer.held || this.#track() !== track) return;
        if (state === 'disconnected' || state === 'connected') {
          if (this.#syncInput()) this.#captureReady();
        }
      };
      channel.onclose = () => {
        this.#liveFault(peer);
      };
      channel.onmessage = event => {
        this.#channelMessage(peer, event.data);
      };
      const describedAt = await local.describedAt;
      if (!this.#current(peer)) return;
      if (describedAt === null || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.#liveFault(peer);
        return;
      }
      if (pc.iceGatheringState !== 'complete') {
        await new Promise<void>((resolve, reject) => {
          // Count gathering during HA setup, but keep the original deadline if no usable UDP candidate exists.
          const requestedAt = this.deps.now();
          const remaining = Math.max(0, ICE_TIMEOUT_MS - (requestedAt - describedAt));
          const check = () => {
            // WebKit can leave gathering open on another interface. Use only its own SDP, never invent a candidate.
            const sdp = pc.localDescription?.sdp ?? '';
            if (/^a=candidate:\S+ 1 udp \d+ \S+ [1-9]\d{0,4} typ (host|srflx|prflx|relay)\b/im.test(sdp)) {
              resolve();
              return;
            }
            const grace = ICE_TIMEOUT_MS - (this.deps.now() - requestedAt);
            if (grace > 0) timer = this.deps.setTimeout(check, Math.ceil(grace));
            else reject(new IceTimeout('ice timeout'));
          };
          let timer = this.deps.setTimeout(check, Math.ceil(remaining));
          peer.cancelIce = () => {
            this.deps.clearTimeout(timer);
            resolve();
          };
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete') {
              this.deps.clearTimeout(timer);
              resolve();
            }
          };
        });
      }
      const sdp = pc.localDescription?.sdp;
      if (!this.#current(peer)) return;
      if (!sdp) throw new Error('no offer');
      peer.offeredMicrophone = true;
      const warm = local.instant;
      const token = warm?.sdp === sdp && warm.expires > this.deps.now() ? warm.token : null;
      if (token) peer.instant = {};
      this.#send({type: 'live_offer', attempt_id: attemptId, sdp, microphone: true,
        ...(token ? {instant_token: token} : {})});
    } catch (error) {
      this.#liveFault(peer, error instanceof IceTimeout ? 'timeout' : 'error');
    }
  }

  // No peer can be made here (no WebRTC, no microphone): the engine is told at once and the talk fails.
  #refuseOffer(attemptId: string) {
    this.#retired.push(attemptId);
    this.#send({type: 'live_fault', attempt_id: attemptId, provider_session_id: null, generation: null});
    this.#fail(this.#engaged ? FAILURE.lost : FAILURE.micUnavailable);
  }

  // The peer's voice: the <audio> element the long press made (WebKit plays a MediaStream in it while the page
  // captures the microphone); if it still refuses, the AudioContext the long press unlocked plays it instead.
  #hear(peer: Peer, remote: MediaStream) {
    const speaker = this.speaker;
    const route = () => {
      if (!this.#current(peer) || peer.routed) return;
      const context = this.context;
      try {
        if (!context) throw new Error('no audio context');
        if (speaker) speaker.srcObject = null;
        const source = context.createMediaStreamSource(remote);
        source.connect(context.destination);
        peer.routed = source;
        void context.resume().catch(() => undefined);
      } catch {
        this.#liveFault(peer);
      }
    };
    if (!speaker) {
      route();
      return;
    }
    speaker.srcObject = remote;
    speaker.play().catch(route);
  }

  #channelMessage(peer: Peer, data: unknown) {
    if (!this.#current(peer)) return;
    let event: {type?: unknown; event_id?: unknown; session?: {id?: unknown}} | null;
    try {
      event = JSON.parse(String(data)) as typeof event;
    } catch {
      this.#liveFault(peer);
      return;
    }
    if (event?.type === 'session.started') {
      const id = event.session?.id;
      if (peer.instant?.answer) {
        if (peer.instant.started || typeof id !== 'string' || !providerId.test(id) ||
            typeof event.event_id !== 'string' || !providerId.test(event.event_id)) {
          this.#liveFault(peer);
          return;
        }
        peer.instant.started = id;
        this.#send({type: 'live_instant_started', attempt_id: peer.attemptId, provider_session_id: id,
          event_id: event.event_id});
        return;
      }
      if (typeof id !== 'string' || id !== peer.providerSessionId || peer.generation === null) {
        this.#liveFault(peer);
        return;
      }
      this.#reportStarted(peer, id);
    } else if (event?.type === 'session.closed') {
      peer.finalized = true; // the provider's finalization, never proof the wall stopped playing
    } else if (event?.type === 'error') {
      this.#liveFault(peer);
    }
  }

  #reportStarted(peer: Peer, id: string) {
    this.#send({type: 'live_started', event: {type: 'session.started', session: {id}}, ...Talk.#identity(peer)});
  }

  async #answerPeer(message: Record<string, unknown>) {
    const peer = this.#peer;
    if (!this.#current(peer) || peer.attemptId !== message.attempt_id
      || peer.connectionId !== message.connection_id) return;
    const {provider_session_id: session, generation, sdp} = message;
    if (!peer.offeredMicrophone || peer.providerSessionId !== null || typeof sdp !== 'string' || !sdp) {
      this.#liveFault(peer); return;
    }
    if (message.type === 'live_instant') {
      if (!peer.instant || peer.instant.answer) { this.#liveFault(peer); return; }
      peer.instant.answer = sdp;
    } else {
      if (typeof session !== 'string' || !session || typeof generation !== 'number' ||
          !Number.isInteger(generation)) { this.#liveFault(peer); return; }
      const instant = peer.instant;
      if (instant?.answer && (instant.answer !== sdp || instant.started !== session)) { this.#liveFault(peer); return; }
      peer.providerSessionId = session;
      peer.generation = generation;
      peer.instant = null;
      // The data channel saw session.started before the engine bound its sideband. Never apply the answer twice.
      if (instant?.answer) { this.#reportStarted(peer, session); return; }
    }
    try {
      await peer.pc.setRemoteDescription({type: 'answer', sdp});
    } catch {
      this.#liveFault(peer);
    }
  }

  // The engine opened the conversation: the microphone is heard from now on.
  #liveReady(message: Record<string, unknown>) {
    const peer = this.#peer;
    if (!this.#current(peer) || peer.held || !this.#matches(peer, message) || peer.ready) return;
    const track = this.#track();
    if (!peer.offeredMicrophone || !track || !peer.providerSessionId || peer.generation === null) {
      this.#liveFault(peer);
      return;
    }
    peer.ready = true;
    if (!this.#syncInput()) return;
    this.#startActivity(peer);
    this.#captureReady();
  }

  // The engine rotates the provider session: the microphone goes silent until the next peer is ready. The wall keeps
  // its microphone stream (a new one outside the long press could ask the owner again); no audio leaves it meanwhile.
  #liveHold(message: Record<string, unknown>) {
    const peer = this.#peer;
    const token = message.rotation_token;
    if (!this.#current(peer) || !this.#matches(peer, message) || typeof token !== 'string' || !token) return;
    if (peer.held) return;
    peer.held = true;
    peer.ready = false;
    this.#stopActivity(peer);
    if (!this.#syncInput(true)) return;
    this.#hold = {token, attemptId: peer.attemptId, connectionId: peer.connectionId};
    this.#interruptedPhase = null;
    useWallTalk.setState({phase: 'starting'});
    this.#deadline(LIVE_START_TIMEOUT_MS, FAILURE.lost);
    this.#send({type: 'live_held', rotation_token: token, capture_held: true, ...Talk.#identity(peer)});
  }

  // The engine stopped Live (the conversation closes): the peer and the microphone close, and the wall says so.
  #liveStop(message: Record<string, unknown>) {
    const attemptId = message.attempt_id;
    if (typeof attemptId !== 'string') return;
    if (this.#hold?.attemptId === attemptId && this.#hold.connectionId === message.connection_id) this.#hold = null;
    const peer = this.#peer;
    if (peer?.attemptId === attemptId && peer.connectionId === message.connection_id) {
      this.#closePeer();
      this.#closeMic();
      this.#showBroken();
      // The final IDLE normally follows immediately. A half-open socket must not leave the
      // wall thinking indefinitely after capture ended. Never repeat the user's command.
      this.#deadline(START_TIMEOUT_MS, FAILURE.lost);
    }
    if (this.#retired.includes(attemptId)) {
      this.#send({type: 'live_stopped', attempt_id: attemptId, provider_session_id: message.provider_session_id ?? null,
        generation: message.generation ?? null, rotation_token: message.rotation_token ?? null,
        tracks_stopped: true, peer_closed: true});
    }
  }

  #liveFault(peer: Peer, code: TalkOutcome = 'error') {
    if (!this.#current(peer) || (peer.held && peer.finalized)) return;
    this.#send({type: 'live_fault', ...Talk.#identity(peer)});
    this.#closePeer();
    this.#fail(this.#engaged ? FAILURE.lost : code === 'timeout' ? FAILURE.network : FAILURE.refused, code);
  }

  #closePeer() {
    const peer = this.#peer;
    if (!peer) return;
    // If activation never reached confirmation, leave the next user press on the normal route.
    if (peer.instant?.answer) nextPrepareAt = this.deps.now() + 60_000;
    this.#peer = null; // fences every callback of this peer first
    this.#retired.push(peer.attemptId);
    if (this.#retired.length > 32) this.#retired.shift();
    this.#stopActivity(peer);
    peer.cancelIce?.();
    this.#syncInput(true);
    if (peer.channel) {
      peer.channel.onclose = null;
      peer.channel.onmessage = null;
    }
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    peer.pc.onicegatheringstatechange = null;
    try {
      peer.channel?.close();
      peer.pc.close();
    } catch {
      // Already closed.
    }
    peer.routed?.disconnect();
    peer.routed = null;
    const speaker = this.speaker;
    if (speaker) {
      try {
        speaker.pause();
        speaker.srcObject = null;
      } catch {
        // Nothing playing.
      }
    }
  }

  // What WebRTC measured (never a claim of silence), for the engine's end-on-silence (talk.py _receive_activity).
  #startActivity(peer: Peer) {
    if (peer.activityTimer === null && !peer.activityBusy) {
      peer.activityTimer = this.deps.setTimeout(() => {
        peer.activityTimer = null;
        void this.#sampleActivity(peer);
      }, ACTIVITY_MS);
    }
  }

  #stopActivity(peer: Peer) {
    clearLevels();
    this.deps.clearTimeout(peer.activityTimer);
    peer.activityTimer = null;
    peer.activityEpoch += 1;
  }

  // Over Live the engine stays in LISTENING through a whole answer (the microphone is open, so he can be interrupted).
  // What is heard is measured here: his voice is »Jeg svarer«, and once it is quiet the engine's own state stands
  // again, listening as after any answer. Without a measurement he is not said to begin, nor to speak on.
  #voice(level: number | null) {
    const {phase} = useWallTalk.getState();
    if (!['listening', 'followup', 'thinking', 'speaking'].includes(phase)) return;
    if (level !== null && level >= VOICE_LEVEL) {
      this.#heardAt = this.deps.now();
      if (phase !== 'speaking') useWallTalk.setState({phase: 'speaking'});
    } else if (phase === 'speaking' && this.#heardAt !== null && this.deps.now() - this.#heardAt >= VOICE_QUIET_MS) {
      this.#heardAt = null;
      useWallTalk.setState({phase: this.#working ? 'thinking' : 'followup'});
    }
  }

  async #sampleActivity(peer: Peer) {
    const epoch = peer.activityEpoch;
    // Read anew after the await (a function, so nothing narrowed before it is trusted after it).
    const sampling = () => this.#current(peer) && peer.ready && !peer.held && epoch === peer.activityEpoch;
    if (!sampling() || peer.activityBusy) return;
    const sender = peer.sender;
    const input = this.#muted ? null : sender?.track ?? null;
    const inputEpoch = this.#inputEpoch;
    const receiver = peer.receiver;
    const sampledAt = this.deps.now();
    const live = (track: MediaStreamTrack | null) => track !== null && track.enabled && track.readyState === 'live';
    peer.activityBusy = true;
    // getStats may stall on a suspended device. Expire the last levels without starting concurrent reads.
    const maxAge = 2 * ACTIVITY_MS;
    peer.activityTimer = this.deps.setTimeout(() => {
      if (sampling()) clearLevels();
    }, maxAge);
    try {
      const results = await Promise.allSettled([
        live(input) && sender?.getStats ? sender.getStats() : Promise.resolve(null),
        receiver?.getStats ? receiver.getStats() : Promise.resolve(null),
      ]);
      if (!sampling() || receiver !== peer.receiver) return;
      const expired = this.deps.now() - sampledAt >= maxAge;
      const report = (result: PromiseSettledResult<StatsLike | null>) =>
        result.status === 'fulfilled' ? result.value : null;
      const reportInput = !this.#muted && inputEpoch === this.#inputEpoch && live(input);
      const inStats = liveAudioStats(reportInput ? report(results[0]) : null, 'media-source', peer.inputStats);
      useWallMicLevel.setState(reportInput && !expired && this.#captureAvailable()
        ? measuredLevel(inStats, peer.inputStats) : null);
      if (inStats.mark) peer.inputStats = inStats.mark;
      const outStats = liveAudioStats(report(results[1]), 'inbound-rtp', peer.outputStats);
      const audio = peer.routed ? null : this.speaker;
      const playing = audio ? !audio.paused && !audio.muted && audio.volume > 0 && audio.readyState >= 2
        : peer.routed && this.context?.state === 'running';
      useWallOutputLevel.setState(!expired && playing && peer.pc.connectionState !== 'disconnected'
        ? measuredLevel(outStats, peer.outputStats) : null);
      if (outStats.mark) peer.outputStats = outStats.mark;
      this.#voice(useWallOutputLevel.getState());
      const render = audio && Number.isFinite(audio.currentTime) && Number.isFinite(audio.volume)
        && Number.isInteger(audio.readyState)
        ? {status: 'observed', current_time_s: audio.currentTime, paused: audio.paused, muted: audio.muted,
          volume: audio.volume, ready_state: audio.readyState}
        : {status: 'unknown'};
      peer.activitySeq += 1;
      this.#send({type: 'live_activity', observation_seq: peer.activitySeq, browser_monotonic_ms: sampledAt,
        input: inStats.row, output: outStats.row, render, ...Talk.#identity(peer)});
    } catch {
      // An observation that fails never faults the conversation.
      if (sampling()) clearLevels();
    } finally {
      this.deps.clearTimeout(peer.activityTimer);
      peer.activityTimer = null;
      peer.activityBusy = false;
      if (sampling()) this.#startActivity(peer);
    }
  }

  // --- replies over the socket (the path without Live) --------------------------------------------------------------

  async #play(message: Record<string, unknown>) {
    const id = typeof message.playback_id === 'string' ? message.playback_id : null;
    this.#stopReply();
    const url = typeof message.url === 'string' && message.url.startsWith(`${TALK_PATH}/reply/`) ? message.url : null;
    if (!url || !this.context) {
      this.#replyFailed = true;
      this.#send({type: 'media', state: 'fault', playback_id: id});
      return;
    }
    const reply: Reply = {player: new ReplyPlayer(this.context), id, connection: message.playback_connection,
      generation: message.playback_generation};
    this.#reply = reply;
    try {
      if (this.context.state !== 'running') await this.context.resume();
      const signed = await this.deps.signPath(url);
      if (typeof signed !== 'string' || !signed || reply.player.isStopped()) throw new Error('not signed');
      const response = await this.deps.fetch(new URL(signed, this.deps.base()).href, {signal: reply.player.signal});
      if (!response.ok) throw new Error('reply refused');
      await reply.player.play(response, () => {
        if (!reply.player.isStopped()) this.#send({type: 'media', announcing: true, playback_id: id});
      });
      if (!reply.player.isStopped() && this.#reply === reply) {
        this.#reply = null;
        this.#send({type: 'media', announcing: false, playback_id: id});
      }
    } catch {
      if (!reply.player.isStopped() && this.#reply === reply) {
        this.#reply = null;
        reply.player.stop();
        this.#replyFailed = true;
        this.#send({type: 'media', state: 'fault', playback_id: id});
      }
    }
  }

  // The engine's stop (a barge-in, »stop«): silence now, and say so exactly (gatekeeper/talk.py receive_playback_stop).
  #stopPlayback(message: Record<string, unknown>) {
    const reply = this.#reply;
    const mine = !reply || !message.playback_id || message.playback_id === reply.id;
    if (mine) this.#stopReply();
    this.#send({type: 'playback_stopped', stop_id: message.stop_id, playback_id: message.playback_id ?? null,
      playback_connection: message.playback_connection, playback_generation: message.playback_generation,
      peer_id: message.peer_id ?? null, stopped: mine, source_detached: mine});
  }

  #stopReply() {
    const reply = this.#reply;
    this.#reply = null;
    reply?.player.stop();
  }

  // A short error clip the engine speaks itself (24 kHz PCM16 over the socket).
  #clip(data: ArrayBuffer) {
    const context = this.context;
    if (!context || data.byteLength < 2) return;
    const samples = pcmToFloat(new Uint8Array(data, 0, data.byteLength - (data.byteLength % 2)));
    const buffer = context.createBuffer(1, samples.length, this.#outRate);
    buffer.getChannelData(0).set(samples);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const at = Math.max(context.currentTime + 0.03, this.#clipAt);
    source.start(at);
    this.#clipAt = at + buffer.duration;
    this.#clips.add(source);
    source.onended = () => { this.#clips.delete(source); };
  }

  #send(message: Record<string, unknown>) {
    const socket = this.#socket;
    if (socket?.readyState !== 1) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // onclose says what happened.
    }
  }

  #closeMic() {
    this.#discardLocal();
    this.#micOn = false;
    useWallMicLevel.setState(null);
    const phase = useWallTalk.getState().phase;
    if (!this.#ended && (phase === 'listening' || phase === 'followup')) useWallTalk.setState({phase: 'thinking'});
    const stop = this.#stopCapture;
    if (stop && this.context) this.context.onstatechange = null;
    this.#stopCapture = null;
    this.#capturing = false;
    stop?.();
    const stream = this.#stream;
    this.#stream = null;
    if (stream) {
      for (const track of stream.getAudioTracks()) track.onended = track.onmute = track.onunmute = null;
      stopTracks(stream);
    }
  }

  #fail(failure: string, code = failureCode(failure)) {
    // What the engine said comes before what its closing looks like from here.
    this.#end(this.#broken ?? failure, code);
  }

  // One verdict at the terminal transition. An explicit stop or takeover has none. For a successful talk
  // measure the wait until the engine engaged, not the time spent speaking.
  #end(failure: string | null, outcome?: TalkOutcome, requested = false) {
    if (this.#ended) return;
    this.#ended = true;
    this.#navigation?.close();
    // Allow a final read-only push in flight after idle. Stop, takeover and faults cancel immediately.
    const audience = useAnswerSession.getState();
    if (current === this) useAnswerSession.setState(audience && outcome === 'ok' ?
      {...audience, until: Date.now() + 15_000} : null);
    this.deps.clearTimeout(this.#signTimer);
    if (outcome) {
      const code = outcome === 'ok' && this.#replyFailed ? 'error' : outcome;
      recordFault('talk', code, code === 'ok' ? this.#establishedMs : this.deps.now() - this.#startedAt);
    }
    this.deps.clearTimeout(this.#timer);
    this.#timer = null;
    const peer = this.#peer;
    const tracks = this.#stream?.getTracks() ?? [];
    const reply = this.#reply;
    this.#closePeer();
    this.#closeMic();
    this.#stopReply();
    if (requested) {
      for (const source of this.#clips) {
        try { source.stop(); } catch { /* Already ended. */ }
        source.disconnect();
      }
      this.#clips.clear();
    }
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      if (requested && this.#woke && socket.readyState === 1) {
        drainStop(socket, this.deps, peer, tracks.every(track => track.readyState === 'ended'), reply);
      } else closeSocket(socket);
    }
    this.onEnd(this, failure);
  }
}

function closeSocket(socket: SocketLike) {
  socket.onmessage = socket.onclose = socket.onerror = null;
  try { socket.close(1000); } catch { /* Already closed. */ }
}

type StopResult = 'accepted' | 'rejected' | 'unknown';
let stopping: {done: Promise<StopResult>; finish: () => void; expired: () => boolean} | null = null;

// No microphone, output, navigation or session UI survives here. The old socket can only acknowledge
// the engine's exact shutdown requests and receive the result of its own Stop. Never retry a lost Stop.
function drainStop(socket: SocketLike, deps: TalkDeps, peer: Peer | null, tracksStopped: boolean, reply: Reply | null) {
  const command = 'stop-' + Math.random().toString(36).slice(2);
  const started = deps.now();
  let resolve!: (value: StopResult) => void;
  const promise = new Promise<StopResult>(done => { resolve = done; });
  const finish = (result: StopResult = 'unknown') => {
    if (stopping?.done !== promise) return;
    stopping = null;
    deps.clearTimeout(timeout);
    closeSocket(socket);
    resolve(result);
  };
  const timeout = deps.setTimeout(finish, STOP_RECEIPT_MS);
  stopping = {done: promise, finish, expired: () => deps.now() - started >= STOP_RECEIPT_MS};
  socket.onerror = () => { finish(); };
  socket.onclose = event => {
    if (stopping?.done !== promise) return;
    // A different wall took over before this one could restart. Do not steal its session back.
    if (event.code === 4409) current?.stop();
    finish();
  };
  const send = (packet: Record<string, unknown>) => {
    try { socket.send(JSON.stringify(packet)); } catch { finish(); }
  };
  socket.onmessage = ({data}) => {
    if (stopping?.done !== promise || typeof data !== 'string') return;
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (!parsed || typeof parsed !== 'object') return;
      message = parsed as Record<string, unknown>;
    } catch { return; }
    if (message.type === 'command_result' && message.command_id === command &&
        (message.status === 'accepted' || message.status === 'rejected')) {
      finish(message.status);
    } else if (message.type === 'live_stop' && peer && message.connection_id === peer.connectionId &&
        message.attempt_id === peer.attemptId &&
        (peer.providerSessionId === null || (message.provider_session_id === peer.providerSessionId &&
          message.generation === peer.generation))) {
      send({type: 'live_stopped', attempt_id: peer.attemptId, provider_session_id: message.provider_session_id ?? null,
        generation: message.generation ?? null, rotation_token: message.rotation_token ?? null,
        tracks_stopped: tracksStopped, peer_closed: peer.pc.connectionState === 'closed'});
    } else if (message.type === 'stop_playback' && typeof message.stop_id === 'string') {
      const mine = !reply || (message.playback_id === reply.id && message.playback_connection === reply.connection &&
        message.playback_generation === reply.generation);
      send({type: 'playback_stopped', stop_id: message.stop_id, playback_id: message.playback_id ?? null,
        playback_connection: message.playback_connection, playback_generation: message.playback_generation,
        peer_id: message.peer_id ?? null, stopped: mine, source_detached: mine});
    }
  };
  send({type: 'stop', command_id: command});
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

// --- the wall's one talk ------------------------------------------------------------------------------------------------

let current: Talk | null = null;
let context: AudioContext | null = null;
let speaker: SpeakerLike | null = null;
let failureTimer: unknown = null;
let deps: TalkDeps | null = null;

// iOS plays nothing from an AudioContext until a gesture has started it: resumed and one silent sample played inside
// the long press, it may play every reply of the conversation.
function unlockedContext(source: TalkDeps): AudioContext | null {
  if (context && context.state !== 'running') releaseAudio();
  context ??= source.createAudioContext();
  if (!context) return null;
  try {
    void context.resume().catch(() => undefined);
    const buffer = context.createBuffer(1, 1, context.sampleRate);
    const silence = context.createBufferSource();
    silence.buffer = buffer;
    silence.connect(context.destination);
    silence.start();
  } catch {
    // A context that cannot play yet still plays once resumed.
  }
  return context;
}

// The Live peer's voice plays in one <audio> element. WebKit lets an element that a gesture has played play again,
// and lets a MediaStream play while the page captures the microphone; play() inside the long press gives it the first
// (it has no source yet, so the promise may refuse: that refusal is expected and harmless).
function unlockedSpeaker(source: TalkDeps): SpeakerLike | null {
  speaker ??= source.createSpeaker();
  if (!speaker) return null;
  try {
    speaker.play().catch(() => undefined);
  } catch {
    // An element that cannot play yet is still given its stream later.
  }
  return speaker;
}

export interface AnswerContext {receiptId: string; sessionId: string; turnId?: string; use?: AnswerUse}
/** What the family has done with the answer (screens/svar-use.ts): figures and places in it, never words. */
export interface AnswerUse {portions?: number; step?: number; ticks?: number[]; picked?: number; timers?: number[]}

/** Something was changed on the open answer while a talk runs: Chad is told in it. Nothing starts or stops. */
export function tellAnswerUse(answer: AnswerContext) {
  current?.tellAnswerUse(answer);
}

/** The long press on Svar: a running talk stops (as the puck's button); otherwise one starts for `room`. Call it
 *  inside the press's own handler, so iOS counts it as the gesture that starts audio. */
export function holdToTalk(room: string | null, source: TalkDeps = deps ?? (deps = browserDeps()),
  answerContext?: AnswerContext) {
  const running = current;
  if (running) {
    // A broken talk that is still closing shows its message and »Prøv igen«: the press means a new one.
    const broken = useWallTalk.getState().phase === 'failed';
    running.stop();
    if (!broken) return;
  }
  const clock = source;
  clock.clearTimeout(failureTimer);
  failureTimer = null;
  if (!room) {
    recordFault('talk', 'not_sent', 0);
    showFailure(FAILURE.unknownRoom, clock);
    return;
  }
  // The whole HA page must be secure. A permission prompt or a new connection cannot fix plain HTTP.
  if (source.insecureContext?.()) {
    recordFault('talk', 'blocked', 0);
    showFailure(FAILURE.micHttps, clock);
    return;
  }
  const talk = new Talk(room, source, unlockedContext(source), unlockedSpeaker(source), (ended, failure) => {
    if (current === ended) current = null;
    if (failure) showFailure(failure, clock);
    else useWallTalk.setState({phase: 'idle', failure: null}, true);
  }, answerContext);
  current = talk;
  talk.start();
}

// Only a failure lingers, and only for a moment (STANDING: until the user acts): every end comes to rest.
function showFailure(failure: string, clock: TalkDeps) {
  useWallTalk.setState({phase: 'failed', failure}, true);
  clock.clearTimeout(failureTimer);
  if (STANDING.has(failure)) return;
  failureTimer = clock.setTimeout(() => {
    if (useWallTalk.getState().phase === 'failed') useWallTalk.setState({phase: 'idle', failure: null}, true);
  }, failure === FAILURE.micHttps ? 12000 : FAILURE_SHOW_MS);
}

/** A second tap cannot make an HTTP page secure. Leave the music and navigation alone. */
export function dismissInsecurePage() {
  const state = useWallTalk.getState();
  if (state.phase !== 'failed' || state.failure !== FAILURE.micHttps) return;
  deps?.clearTimeout(failureTimer);
  failureTimer = null;
  useWallTalk.setState({phase: 'idle', failure: null}, true);
}

/** The user moved on (another screen, Ro): a reason that stands has been read. */
export function restFailure() {
  const state = useWallTalk.getState();
  if (!current && state.phase === 'failed' && STANDING.has(state.failure)) {
    useWallTalk.setState({phase: 'idle', failure: null}, true);
  }
}

/** Local microphone only. Never starts a new session or affects the remote voice. */
export function toggleWallMicMute() {
  current?.toggleMicMute();
}

/** Ends a running talk (the page hidden, the panel gone); the microphone closes at once. */
export function stopWallTalk() {
  current?.stop();
}

// A suspended WebKit context can outlive the page's microphone. The next deliberate hold unlocks a new pair.
function releaseAudio() {
  const old = context;
  context = null;
  const audio = speaker;
  speaker = null;
  if (audio) {
    audio.pause();
    audio.srcObject = null;
  }
  if (old && old.state !== 'closed') void old.close().catch(() => undefined);
}

/** Either the HA host or the panel may be the only one told about an app switch. Focus alone can be a mic prompt. */
export function installWallTalkGuard(doc: Document = document): () => void {
  const suspend = () => {
    preparation?.suspend();
    stopWallTalk();
    releaseAudio();
    if (doc.defaultView) cancelPendingTaps(doc.defaultView);
  };
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) suspend();
    preparation?.resume();
  };
  const watch = (page: Document) => {
    const win = page.defaultView;
    const hidden = () => {
      if (page.visibilityState === 'hidden') suspend();
      else preparation?.resume();
    };
    page.addEventListener('visibilitychange', hidden);
    page.addEventListener('freeze', suspend);
    win?.addEventListener('pagehide', suspend);
    win?.addEventListener('pageshow', restored);
    return () => {
      page.removeEventListener('visibilitychange', hidden);
      page.removeEventListener('freeze', suspend);
      win?.removeEventListener('pagehide', suspend);
      win?.removeEventListener('pageshow', restored);
    };
  };
  const remove = watch(doc);
  let removeHost: (() => void) | undefined;
  try {
    const host = doc.defaultView?.parent.document;
    if (host && host !== doc) removeHost = watch(host);
  } catch { /* A cross-origin host is inaccessible. */ }
  return () => {
    remove();
    removeHost?.();
    suspend();
  };
}

/** Forget the talk, its context and its failure (tests). */
export function resetWallTalk() {
  preparation?.suspend();
  preparation = null;
  nextPrepareAt = 0;
  useAnswerSession.setState(null);
  stopping?.finish();
  clearLevels();
  current = null;
  context = null;
  speaker = null;
  deps = null;
  failureTimer = null;
  useWallTalk.setState({phase: 'idle', failure: null}, true);
}

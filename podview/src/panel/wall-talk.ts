// Hold to talk on Svar (the owner, 6 Dec 2026): a long press on the Svar key listens exactly as the room's Voice PE
// does after its wake word. The wall is the device: its microphone goes to PodVoice's own talk engine and the engine
// runs the conversation (it listens, answers, takes follow-ups and ends on silence), as for the puck.
//
// The panel never talks to the add-on itself: the integration relays one authenticated WebSocket
// (custom_components/podvoice/wall_talk.py, /api/podvoice/wall_talk?room=<room>), opened on a path HA signed for it
// (auth/sign_path: a WebSocket cannot carry a header). The engine's protocol is the Talk tab's (gatekeeper/talk.py):
// the wall sends {type: wake} once its microphone runs, 20 ms frames of 24 kHz mono PCM16 while the engine says the
// microphone is on, and {type: media} around each reply it plays; the engine sends hello, mic, state, play and
// stop_playback. A reply is fetched through the integration (a signed one-shot path) and played through the ONE
// AudioContext the long press created (iOS lets audio start only from a gesture; never a bare <audio>.play()).
//
// What the key shows comes from the engine (mic and state), never from a local guess. The microphone is opened only
// by the long press and closed when the engine closes it, when the conversation ends, when the page is hidden or the
// panel goes away. Every failure says what happened in Danish on the key for a moment and ends at rest.
import {create} from 'zustand';
import {z} from 'zod';
import {callWs} from '../lib/ha/transport';
import type {SvarPillState, VoicePhase} from '../ui';

export type WallTalkPhase = 'idle' | 'starting' | 'listening' | 'followup' | 'thinking' | 'speaking' | 'failed';

export interface WallTalkState {
  phase: WallTalkPhase;
  /** What went wrong, in the words the Svar key shows (phase »failed« only). */
  failure: string | null;
}

/** The key's words for a failure; short, they stand on the Svar key. */
export const FAILURE = {
  micDenied: 'Mikrofonen er ikke tilladt',
  micMissing: 'Ingen mikrofon fundet',
  micBusy: 'Mikrofonen er optaget',
  micUnavailable: 'Mikrofonen kan ikke bruges her',
  unavailable: 'PodVoice svarer ikke',
  unknownRoom: 'Rummet kendes ikke af PodVoice',
  refused: 'Samtalen kunne ikke starte',
  lost: 'Forbindelsen blev afbrudt',
} as const;

/** How long a failure stands on the key before it rests again. */
export const FAILURE_SHOW_MS = 4000;
/** The engine has this long to say hello and the microphone this long to open before the start is given up. */
export const START_TIMEOUT_MS = 8000;
export const MIC_PROMPT_TIMEOUT_MS = 30_000;
export const TALK_PATH = '/api/podvoice/wall_talk';
const RATE = 24000;
const FRAME = 480; // 20 ms at 24 kHz

export const useWallTalk = create<WallTalkState>(() => ({phase: 'idle', failure: null}));

/** A talk is running (from the hold until it ends). */
export const talking = (state: WallTalkState) => state.phase !== 'idle' && state.phase !== 'failed';

/** The key's words while the hold's talk is starting (the engine has not said it listens yet). */
export const STARTING_LABEL = 'Starter…';

/** What the Svar key shows for the wall's own talk (null: no talk, the room's voice phase shows). Listening,
 *  thinking and answering are the engine's own states; waiting for a follow-up scatters the grille as on the puck. */
export function talkPill(state: WallTalkState):
  {state: SvarPillState; voice?: VoicePhase; label?: string} | null {
  switch (state.phase) {
    case 'starting':
      return {state: 'hvile', label: STARTING_LABEL};
    case 'listening':
      return {state: 'lytter'};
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
  onclose: ((event: {code: number}) => void) | null;
  onerror: (() => void) | null;
  send(data: string | ArrayBuffer): void;
  close(code?: number): void;
}

export interface TalkDeps {
  /** The signed path for an absolute HA path, or null (no link, HA refused). */
  signPath(path: string): Promise<string | null>;
  /** The page's base: a signed path is resolved against it (the iframe's base is on HA's origin). */
  base(): string;
  openSocket(url: string): SocketLike;
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createAudioContext(): AudioContext | null;
  fetch(url: string, init: {signal: AbortSignal}): Promise<Response>;
  /** Captures the microphone into 20 ms PCM16 frames on the given context; returns its stop. */
  capture(context: AudioContext, stream: MediaStream, onFrame: (frame: ArrayBuffer) => void): Promise<() => void>;
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const signedSchema = z.object({path: z.string().min(1).max(4096)});

export function browserDeps(win: Window & typeof globalThis = window): TalkDeps {
  return {
    signPath: async path => {
      const answer = await callWs({type: 'auth/sign_path', path, expires: 30}, signedSchema);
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

class Talk {
  #socket: SocketLike | null = null;
  #stream: MediaStream | null = null;
  #stopCapture: (() => void) | null = null;
  #micOn = false;
  #hello = false;
  #engaged = false;
  #ended = false;
  #woke = false;
  #timer: unknown = null;
  #reply: Reply | null = null;
  #outRate = RATE;
  #clipAt = 0;

  private readonly room: string;
  private readonly deps: TalkDeps;
  private readonly context: AudioContext | null;
  private readonly onEnd: (talk: Talk, failure: string | null) => void;

  constructor(room: string, deps: TalkDeps, context: AudioContext | null,
    onEnd: (talk: Talk, failure: string | null) => void) {
    this.room = room;
    this.deps = deps;
    this.context = context;
    this.onEnd = onEnd;
  }

  start() {
    useWallTalk.setState({phase: 'starting', failure: null});
    // iOS's first »allow the microphone?« waits for the owner; the engine then has START_TIMEOUT_MS.
    this.#deadline(MIC_PROMPT_TIMEOUT_MS, FAILURE.micUnavailable);
    // The microphone is asked for at once (inside the long press); the socket is signed and opened beside it.
    void this.#openMic();
    void this.#openSocket();
  }

  /** The owner's stop (a new hold, leaving the page): the engine closes the conversation as for »stop«. */
  stop() {
    if (this.#ended) return;
    this.#send({type: 'stop'});
    this.#end(null);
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
      if (!this.#engaged) this.#deadline(START_TIMEOUT_MS, FAILURE.unavailable);
      if (!this.context) throw new Error('no audio context');
      this.#stopCapture = await this.deps.capture(this.context, stream, frame => {
        if (this.#micOn && this.#socket?.readyState === 1) this.#socket.send(frame);
      });
      if (this.isEnded()) {
        this.#closeMic();
        return;
      }
      this.#wake();
    } catch (error) {
      if (!this.#ended) this.#fail(this.#stream ? FAILURE.micUnavailable : micFailure(error));
    }
  }

  async #openSocket() {
    const path = `${TALK_PATH}?room=${encodeURIComponent(this.room)}`;
    let signed: string | null = null;
    try {
      signed = await this.deps.signPath(path);
    } catch {
      signed = null;
    }
    if (this.#ended) return;
    if (!signed) {
      this.#fail(FAILURE.unavailable);
      return;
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
      const failure = CLOSE_FAILURE[event.code];
      if (event.code === 4409) this.#end(null); // a newer talk took over: it shows its own state
      else if (failure) this.#fail(failure);
      else this.#end(this.#engaged ? null : FAILURE.unavailable);
    };
    socket.onerror = () => {
      // onclose follows and says what happened.
    };
  }

  #wake() {
    if (this.#woke || !this.#hello || !this.#stopCapture || this.#ended) return;
    this.#woke = true;
    const track = this.#stream?.getAudioTracks()[0];
    const settings = track?.getSettings() ?? {};
    this.#send({type: 'mic_config', context_rate: this.context?.sampleRate ?? null,
      track_rate: settings.sampleRate ?? null, echo_cancellation: settings.echoCancellation ?? null,
      noise_suppression: settings.noiseSuppression ?? null, auto_gain_control: settings.autoGainControl ?? null});
    this.#send({type: 'wake', command_id: `wall-${Math.random().toString(36).slice(2, 12)}`});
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
    switch (message.type) {
      case 'hello':
        this.#hello = true;
        if (typeof message.rate === 'number' && message.rate >= 8000 && message.rate <= 48000) {
          this.#outRate = message.rate;
        }
        this.#wake();
        return;
      case 'command_result':
        if (typeof message.command_id === 'string' && message.command_id.startsWith('wall-')
          && message.status !== 'accepted') {
          this.#fail(FAILURE.refused);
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
      case 'error':
        if (!this.#engaged) this.#fail(message.code === 'unknown_room' ? FAILURE.unknownRoom : FAILURE.refused);
        return;
      default:
        return;
    }
  }

  #mic(on: boolean) {
    this.#micOn = on;
    if (on) {
      this.#engage();
      if (useWallTalk.getState().phase === 'starting') useWallTalk.setState({phase: 'listening'});
      return;
    }
    // The engine closed the microphone: so does the wall (it is never open without the engine listening).
    if (this.#engaged) this.#closeMic();
  }

  #state(state: string) {
    if (state === 'IDLE') {
      if (this.#engaged) this.#end(null);
      return;
    }
    const phase = STATES[state];
    if (!phase) return;
    this.#engage();
    useWallTalk.setState({phase});
  }

  #deadline(ms: number, failure: string) {
    this.deps.clearTimeout(this.#timer);
    this.#timer = this.deps.setTimeout(() => {
      this.#fail(failure);
    }, ms);
  }

  #engage() {
    if (this.#engaged) return;
    this.#engaged = true;
    this.deps.clearTimeout(this.#timer);
    this.#timer = null;
  }

  async #play(message: Record<string, unknown>) {
    const id = typeof message.playback_id === 'string' ? message.playback_id : null;
    this.#stopReply();
    const url = typeof message.url === 'string' && message.url.startsWith(`${TALK_PATH}/reply/`) ? message.url : null;
    if (!url || !this.context) {
      this.#send({type: 'media', state: 'fault', playback_id: id});
      return;
    }
    const reply: Reply = {player: new ReplyPlayer(this.context), id, connection: message.playback_connection,
      generation: message.playback_generation};
    this.#reply = reply;
    try {
      if (this.context.state !== 'running') await this.context.resume();
      const signed = await this.deps.signPath(url);
      if (!signed || reply.player.isStopped()) throw new Error('not signed');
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
    this.#micOn = false;
    const stop = this.#stopCapture;
    this.#stopCapture = null;
    stop?.();
    if (this.#stream) stopTracks(this.#stream);
    this.#stream = null;
  }

  #fail(failure: string) {
    this.#end(failure);
  }

  #end(failure: string | null) {
    if (this.#ended) return;
    this.#ended = true;
    this.deps.clearTimeout(this.#timer);
    this.#timer = null;
    this.#closeMic();
    this.#stopReply();
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      try {
        socket.close(1000);
      } catch {
        // Already closed.
      }
    }
    this.onEnd(this, failure);
  }
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

// --- the wall's one talk ------------------------------------------------------------------------------------------------

let current: Talk | null = null;
let context: AudioContext | null = null;
let failureTimer: unknown = null;
let deps: TalkDeps | null = null;

// iOS plays nothing from an AudioContext until a gesture has started it: resumed and one silent sample played inside
// the long press, it may play every reply of the conversation.
function unlockedContext(source: TalkDeps): AudioContext | null {
  if (!context || context.state === 'closed') context = source.createAudioContext();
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

/** The long press on Svar: a running talk stops (as the puck's button); otherwise one starts for `room`. Call it
 *  inside the press's own handler, so iOS counts it as the gesture that starts audio. */
export function holdToTalk(room: string | null, source: TalkDeps = deps ?? (deps = browserDeps())) {
  const running = current;
  if (running) {
    running.stop();
    return;
  }
  const clock = source;
  clock.clearTimeout(failureTimer);
  failureTimer = null;
  if (!room) {
    showFailure(FAILURE.unknownRoom, clock);
    return;
  }
  const talk = new Talk(room, source, unlockedContext(source), (ended, failure) => {
    if (current === ended) current = null;
    if (failure) showFailure(failure, clock);
    else useWallTalk.setState({phase: 'idle', failure: null});
  });
  current = talk;
  talk.start();
}

// Only a failure lingers, and only for a moment: every end comes to rest.
function showFailure(failure: string, clock: TalkDeps) {
  useWallTalk.setState({phase: 'failed', failure});
  clock.clearTimeout(failureTimer);
  failureTimer = clock.setTimeout(() => {
    if (useWallTalk.getState().phase === 'failed') useWallTalk.setState({phase: 'idle', failure: null});
  }, FAILURE_SHOW_MS);
}

/** Ends a running talk (the page hidden, the panel gone); the microphone closes at once. */
export function stopWallTalk() {
  current?.stop();
}

/** Stops the wall's talk whenever the page is hidden. Returns its removal. */
export function installWallTalkGuard(doc: Document = document): () => void {
  const hidden = () => {
    if (doc.visibilityState === 'hidden') stopWallTalk();
  };
  doc.addEventListener('visibilitychange', hidden);
  return () => {
    doc.removeEventListener('visibilitychange', hidden);
    stopWallTalk();
  };
}

/** Forget the talk, its context and its failure (tests). */
export function resetWallTalk() {
  current = null;
  context = null;
  deps = null;
  failureTimer = null;
  useWallTalk.setState({phase: 'idle', failure: null});
}

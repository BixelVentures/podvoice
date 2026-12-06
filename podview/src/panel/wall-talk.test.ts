// The wall's long-press conversation (wall-talk.ts): the wall's talk client against a fake engine socket, a fake microphone and a fake
// AudioContext. What the key shows follows the engine; every failure is said in Danish and comes to rest; the
// microphone is closed whenever the talk ends.
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  FAILURE, FAILURE_SHOW_MS, holdToTalk, installWallTalkGuard, pcmFramer, resetWallTalk, START_TIMEOUT_MS, talkPill,
  useWallTalk, wavDataStart,
} from './wall-talk';
import type {SocketLike, TalkDeps} from './wall-talk';

class FakeSocket implements SocketLike {
  binaryType = 'blob';
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: {data: unknown}) => void) | null = null;
  onclose: ((event: {code: number}) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: (string | ArrayBuffer)[] = [];
  closedWith: number | null = null;
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }

  close(code?: number) {
    this.closedWith = code ?? 1000;
    this.readyState = 3;
  }

  // The engine's side.
  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  server(message: Record<string, unknown>) {
    this.onmessage?.({data: JSON.stringify(message)});
  }

  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({code});
  }

  json() {
    return this.sent.filter((item): item is string => typeof item === 'string').map(item =>
      JSON.parse(item) as Record<string, unknown>);
  }

  frames() {
    return this.sent.filter(item => item instanceof ArrayBuffer);
  }
}

function fakeStream() {
  const track = {stop: vi.fn(), getSettings: () => ({sampleRate: 48000, echoCancellation: true})};
  return {
    track,
    stream: {getTracks: () => [track], getAudioTracks: () => [track]} as unknown as MediaStream,
  };
}

function fakeContext() {
  const sources: {start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; onended: (() => void) | null}[]
    = [];
  const context = {
    state: 'running',
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    resume: vi.fn(() => Promise.resolve()),
    createBuffer: (_channels: number, length: number, rate: number) => {
      const data = new Float32Array(length);
      return {duration: length / rate, getChannelData: () => data};
    },
    createBufferSource: () => {
      const source = {buffer: null, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
        onended: null as (() => void) | null};
      sources.push(source);
      return source;
    },
    decodeAudioData: vi.fn(),
  };
  return {context: context as unknown as AudioContext, sources};
}

function setup({mic = 'ok', signed = true}: {mic?: 'ok' | Error; signed?: boolean} = {}) {
  const sockets: FakeSocket[] = [];
  const {stream, track} = fakeStream();
  const getUserMedia = vi.fn(() => (mic === 'ok' ? Promise.resolve(stream) : Promise.reject(mic)));
  const {context, sources} = fakeContext();
  let frame: ((frame: ArrayBuffer) => void) | null = null;
  const stopCapture = vi.fn();
  const fetches: string[] = [];
  let reply: Response | null = null;
  const deps: TalkDeps = {
    signPath: vi.fn((path: string) => Promise.resolve(signed ? `${path}${path.includes('?') ? '&' : '?'}authSig=s`
      : null)),
    base: () => 'https://ha.local/podvoice_static/frontend/abc/',
    openSocket: url => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    getUserMedia,
    createAudioContext: () => context,
    fetch: vi.fn((url: string) => {
      fetches.push(url);
      return reply ? Promise.resolve(reply) : Promise.reject(new Error('offline'));
    }),
    capture: vi.fn((_context: AudioContext, _stream: MediaStream, onFrame: (frame: ArrayBuffer) => void) => {
      frame = onFrame;
      return Promise.resolve(stopCapture);
    }),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: handle => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
  return {
    deps, sockets, track, sources, stopCapture, fetches, getUserMedia,
    socket: () => {
      const socket = sockets.at(0);
      if (!socket) throw new Error('no socket');
      return socket;
    },
    frame: (data: ArrayBuffer) => frame?.(data),
    setReply: (response: Response) => {
      reply = response;
    },
  };
}

// The engine's Live WAV (live_audio.py): its RIFF and data sizes left open, then `bytes` of PCM.
function streamingWav(bytes: number): Uint8Array<ArrayBuffer> {
  const wav = new Uint8Array(44 + bytes);
  const text = new TextEncoder();
  wav.set(text.encode('RIFF'), 0);
  wav.set(text.encode('WAVEfmt '), 8);
  new DataView(wav.buffer).setUint32(16, 16, true);
  wav.set(text.encode('data'), 36);
  new DataView(wav.buffer).setUint32(40, 0xffffffff, true);
  return wav;
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const phase = () => useWallTalk.getState().phase;

// A talk the engine has started listening in.
async function listening() {
  const fake = setup();
  holdToTalk('kokken', fake.deps);
  await settle();
  fake.socket().open();
  fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
  await settle();
  fake.socket().server({type: 'mic', on: true});
  fake.socket().server({type: 'state', state: 'LISTENING'});
  return fake;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetWallTalk();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the wall talk', () => {
  it('starts on the hold: the microphone and a signed socket for the room, then the wake word', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    expect(phase()).toBe('starting');
    expect(talkPill(useWallTalk.getState())).toEqual({state: 'hvile', label: 'Starter…'});
    await settle();
    expect(fake.getUserMedia).toHaveBeenCalledWith({audio: {echoCancellation: true, noiseSuppression: true,
      autoGainControl: true, channelCount: 1}});
    expect(fake.socket().url).toBe('wss://ha.local/api/podvoice/wall_talk?room=kokken&authSig=s');
    fake.socket().open();
    expect(fake.socket().json()).toEqual([]);
    fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
    await settle();
    expect(fake.socket().json().map(message => message.type)).toEqual(['mic_config', 'wake']);
    // Not listening until the engine says so: the key still says it is starting.
    expect(phase()).toBe('starting');
  });

  it('follows the engine: listening, thinking, answering, a follow-up; idle ends it and closes the microphone',
    async () => {
      const fake = await listening();
      expect(talkPill(useWallTalk.getState())).toEqual({state: 'lytter'});
      fake.socket().server({type: 'state', state: 'THINKING'});
      expect(talkPill(useWallTalk.getState())).toEqual({state: 'taenker'});
      fake.socket().server({type: 'state', state: 'AI_SPEAKING'});
      expect(talkPill(useWallTalk.getState())).toEqual({state: 'svarer'});
      fake.socket().server({type: 'state', state: 'LOUNGE_WINDOW'});
      expect(talkPill(useWallTalk.getState())).toEqual({state: 'lytter', voice: 'chat'});
      fake.socket().server({type: 'state', state: 'IDLE'});
      expect(phase()).toBe('idle');
      expect(talkPill(useWallTalk.getState())).toBeNull();
      expect(fake.track.stop).toHaveBeenCalled();
      expect(fake.stopCapture).toHaveBeenCalled();
      expect(fake.socket().closedWith).toBe(1000);
    });

  it('sends the microphone only while the engine has it on', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
    await settle();
    fake.frame(new ArrayBuffer(960));
    expect(fake.socket().frames()).toHaveLength(0);
    fake.socket().server({type: 'mic', on: true});
    fake.frame(new ArrayBuffer(960));
    expect(fake.socket().frames()).toHaveLength(1);
    // The engine closes the microphone: so does the wall.
    fake.socket().server({type: 'mic', on: false});
    expect(fake.track.stop).toHaveBeenCalled();
    fake.frame(new ArrayBuffer(960));
    expect(fake.socket().frames()).toHaveLength(1);
  });

  it('a refused microphone is said on the key and comes to rest; no socket stays open', async () => {
    const fake = setup({mic: new DOMException('nej', 'NotAllowedError')});
    holdToTalk('kokken', fake.deps);
    await settle();
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.micDenied});
    expect(talkPill(useWallTalk.getState())).toEqual({state: 'fejl', label: 'Mikrofonen er ikke tilladt'});
    expect(fake.sockets.every(socket => socket.closedWith !== null)).toBe(true);
    await vi.advanceTimersByTimeAsync(FAILURE_SHOW_MS);
    expect(phase()).toBe('idle');
  });

  it.each([
    [new DOMException('x', 'NotFoundError'), FAILURE.micMissing],
    [new DOMException('x', 'NotReadableError'), FAILURE.micBusy],
    [new DOMException('x', 'NotSupportedError'), FAILURE.micUnavailable],
  ])('a microphone that cannot open says why (%s)', async (error, failure) => {
    holdToTalk('kokken', setup({mic: error}).deps);
    await settle();
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure});
  });

  it.each([
    [4404, FAILURE.unknownRoom],
    [4503, FAILURE.unavailable],
    [1006, FAILURE.unavailable],
  ])('the relay closing with %i before the engine listens is said and closes the microphone', async (code, failure) => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().drop(code);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure});
    expect(fake.track.stop).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FAILURE_SHOW_MS);
    expect(phase()).toBe('idle');
  });

  it('a lost link mid-conversation simply ends it', async () => {
    const fake = await listening();
    fake.socket().drop(1006);
    expect(phase()).toBe('idle');
    expect(fake.track.stop).toHaveBeenCalled();
  });

  it('HA refusing to sign the path is said as PodVoice not answering', async () => {
    holdToTalk('kokken', setup({signed: false}).deps);
    await settle();
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.unavailable});
  });

  it('an engine that never says hello is given up after START_TIMEOUT_MS', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.unavailable});
    expect(fake.track.stop).toHaveBeenCalled();
    expect(fake.socket().closedWith).toBe(1000);
  });

  it('a refused wake is said', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
    await settle();
    const wake = fake.socket().json().find(message => message.type === 'wake');
    fake.socket().server({type: 'command_result', command_id: wake?.command_id, status: 'rejected'});
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.refused});
  });

  it('a hold while it runs stops it as the puck’s button does', async () => {
    const fake = await listening();
    holdToTalk('kokken', fake.deps);
    expect(fake.socket().json().at(-1)).toEqual({type: 'stop'});
    expect(phase()).toBe('idle');
    expect(fake.track.stop).toHaveBeenCalled();
  });

  it('a hidden page closes the microphone at once', async () => {
    const fake = await listening();
    const remove = installWallTalkGuard(document);
    Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'visible'});
    remove();
    expect(phase()).toBe('idle');
    expect(fake.track.stop).toHaveBeenCalled();
  });

  it('no room for the wall is said, and nothing is opened', async () => {
    const fake = setup();
    holdToTalk(null, fake.deps);
    await settle();
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.unknownRoom});
    expect(fake.getUserMedia).not.toHaveBeenCalled();
    expect(fake.sockets).toHaveLength(0);
  });

  it('plays a reply through the relay and reports its start and end', async () => {
    const fake = await listening();
    fake.setReply(new Response(streamingWav(960), {headers: {'Content-Type': 'audio/wav'}}));
    fake.socket().server({type: 'play', url: '/api/podvoice/wall_talk/reply/abcdefghijklmnopqrstuvwx',
      playback_id: 'p1'});
    await settle();
    await settle();
    expect(fake.fetches).toEqual(['https://ha.local/api/podvoice/wall_talk/reply/abcdefghijklmnopqrstuvwx?authSig=s']);
    expect(fake.socket().json().filter(message => message.type === 'media')).toEqual([
      {type: 'media', announcing: true, playback_id: 'p1'},
    ]);
    for (const source of fake.sources) source.onended?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(fake.socket().json().filter(message => message.type === 'media').at(-1)).toEqual(
      {type: 'media', announcing: false, playback_id: 'p1'});
  });

  it('a reply that is not the relay’s, or cannot be fetched, is reported as a fault', async () => {
    const fake = await listening();
    fake.socket().server({type: 'play', url: 'http://elsewhere/x.wav', playback_id: 'p1'});
    fake.socket().server({type: 'play', url: '/api/podvoice/wall_talk/reply/abcdefghijklmnopqrstuvwx',
      playback_id: 'p2'});
    await settle();
    await settle();
    expect(fake.socket().json().filter(message => message.type === 'media')).toEqual([
      {type: 'media', state: 'fault', playback_id: 'p1'},
      {type: 'media', state: 'fault', playback_id: 'p2'},
    ]);
  });

  it('the engine’s stop silences the reply and answers exactly', async () => {
    const fake = await listening();
    fake.socket().server({type: 'stop_playback', stop_id: 's1', playback_id: null, playback_connection: 'c',
      playback_generation: 0, peer_id: null});
    expect(fake.socket().json().at(-1)).toEqual({type: 'playback_stopped', stop_id: 's1', playback_id: null,
      playback_connection: 'c', playback_generation: 0, peer_id: null, stopped: true, source_detached: true});
  });
});

describe('the microphone framer', () => {
  it('turns 48 kHz into 20 ms frames of 24 kHz PCM16, each sample the mean of its interval', () => {
    const frames: Int16Array[] = [];
    const push = pcmFramer(48000, 24000, 480, frame => frames.push(new Int16Array(frame)));
    const samples = new Float32Array(960 + 2);
    for (let index = 0; index < samples.length; index++) samples[index] = index % 2 ? 0.5 : 0;
    push(samples);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toHaveLength(480);
    expect([...(frames.at(0) ?? [])].every(value => value === Math.round(0.25 * 32767))).toBe(true);
  });

  it('keeps the 24 kHz rate as it is and clips', () => {
    const frames: Int16Array[] = [];
    const push = pcmFramer(24000, 24000, 4, frame => frames.push(new Int16Array(frame)));
    push(new Float32Array([1.5, -2, 0, 0.5]));
    expect([...(frames.at(0) ?? [])]).toEqual([32767, -32768, 0, Math.round(0.5 * 32767)]);
  });

  it('finds a WAV’s sample data, the streaming header too, and waits for a header in parts', () => {
    const header = streamingWav(0);
    expect(wavDataStart(header)).toBe(44);
    expect(wavDataStart(header.subarray(0, 30))).toBeNull();
  });
});

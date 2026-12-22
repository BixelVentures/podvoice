// The wall's long-press conversation (wall-talk.ts): the wall's talk client against a fake engine socket, a fake microphone and a fake
// AudioContext. What the key shows follows the engine; every failure is said in Danish and comes to rest; the
// microphone is closed whenever the talk ends.
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  ACTIVITY_MS, FAILURE, FAILURE_SHOW_MS, holdToTalk, ICE_TIMEOUT_MS, installWallTalkGuard, LIVE_START_TIMEOUT_MS,
  liveAudioStats, pcmFramer, prepareWallTalk, resetWallTalk, START_TIMEOUT_MS, STOP_RECEIPT_MS, stopWallTalk, talkPill, toggleWallMicMute,
  useWallMicLevel, useWallTalk, useWallOutputLevel, wavDataStart, tellAnswerUse} from './wall-talk';
import type {ChannelLike, PeerLike, ReceiverLike, SenderLike, SocketLike, StatsLike, TalkDeps} from
  './wall-talk';

import {useAnswerSession} from '../lib/ha/answers';
import {currentScreen, resetNav, useNav} from './nav';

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
  const track = {
    enabled: true,
    readyState: 'live',
    muted: false,
    onmute: null as (() => void) | null,
    onunmute: null as (() => void) | null,
    onended: null as (() => void) | null,
    stop: vi.fn(() => {
      track.readyState = 'ended';
    }),
    getSettings: () => ({sampleRate: 48000, echoCancellation: true}),
  };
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
    onstatechange: null as (() => void) | null,
    sampleRate: 48000,
    currentTime: 0,
    destination: {},
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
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
    createMediaStreamSource: vi.fn(() => routed),
  };
  const routed = {connect: vi.fn(), disconnect: vi.fn()};
  return {context, sources, routed, createMediaStreamSource:
    context.createMediaStreamSource};
}

function stats(rows: Record<string, unknown>[]): StatsLike {
  return {forEach: callback => {
    rows.forEach(callback);
  }};
}

class FakeChannel implements ChannelLike {
  onmessage: ((event: {data: unknown}) => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();
  readonly label: string;

  constructor(label: string) {
    this.label = label;
  }

  // The provider's side.
  event(message: Record<string, unknown>) {
    this.onmessage?.({data: JSON.stringify(message)});
  }
}

// A WebRTC peer: ICE gathers until the test says it is complete.
class FakePeer implements PeerLike {
  localDescription: {sdp: string} | null = null;
  iceGatheringState = 'new';
  connectionState = 'new';
  ontrack: PeerLike['ontrack'] = null;
  onconnectionstatechange: (() => void) | null = null;
  onicegatheringstatechange: (() => void) | null = null;
  tracks: {track: MediaStreamTrack; stream: MediaStream}[] = [];
  channels: FakeChannel[] = [];
  remote: {type: string; sdp: string} | null = null;
  closed = false;
  energy = 0;
  sender: SenderLike | null = null;
  readonly receiver: ReceiverLike = {getStats: () => Promise.resolve(stats([
    {type: 'inbound-rtp', kind: 'audio', id: 'in', timestamp: 2000 + this.energy, totalAudioEnergy: this.energy,
      totalSamplesDuration: 1 + this.energy},
  ]))};

  addTransceiver() {
    const sender = {track: null as MediaStreamTrack | null, replaceTrack: vi.fn((track: MediaStreamTrack) => {
      if (track.enabled) throw new Error('open microphone');
      sender.track = track;
      return Promise.resolve();
    })};
    this.sender = sender;
    return {sender};
  }

  addTrack(track: MediaStreamTrack, stream: MediaStream): SenderLike {
    this.tracks.push({track, stream});
    this.sender = {track, getStats: () => {
      this.energy += 1;
      return Promise.resolve(stats([{type: 'media-source', kind: 'audio', id: 'mic', timestamp: 1000 + this.energy,
        totalAudioEnergy: this.energy, totalSamplesDuration: this.energy, audioLevel: 0.2}]));
    }};
    return this.sender;
  }

  createDataChannel(label: string) {
    const channel = new FakeChannel(label);
    this.channels.push(channel);
    return channel;
  }

  createOffer() {
    return Promise.resolve({type: 'offer' as const, sdp: 'v=0 offer'});
  }

  setLocalDescription(description: {sdp?: string}) {
    this.localDescription = {sdp: `${description.sdp ?? ''} with candidates`};
    this.iceGatheringState = 'gathering';
    return Promise.resolve();
  }

  setRemoteDescription(description: {type: string; sdp: string}) {
    this.remote = description;
    return Promise.resolve();
  }

  close() {
    this.closed = true;
    this.connectionState = 'closed';
  }

  // The network's side.
  gathered() {
    this.iceGatheringState = 'complete';
    this.onicegatheringstatechange?.();
  }

  hear(stream: MediaStream) {
    this.ontrack?.({streams: [stream], track: {} as MediaStreamTrack, receiver: this.receiver});
  }

  fail() {
    this.connectionState = 'failed';
    this.onconnectionstatechange?.();
  }
}

function fakeSpeaker(refuse = false) {
  const speaker = {srcObject: null as MediaProvider | null, currentTime: 0.5, paused: false, muted: false, volume: 1,
    readyState: 4, play: vi.fn(() => (refuse && speaker.srcObject ? Promise.reject(new Error('no'))
      : Promise.resolve())), pause: vi.fn()};
  return speaker;
}

function setup({mic = 'ok', signed = true, webrtc = true, refusePlay = false}:
  {mic?: 'ok' | Error; signed?: boolean; webrtc?: boolean; refusePlay?: boolean} = {}) {
  const peers: FakePeer[] = [];
  const speaker = fakeSpeaker(refusePlay);
  const sockets: FakeSocket[] = [];
  const {stream, track} = fakeStream();
  const getUserMedia = vi.fn(() => (mic === 'ok' ? Promise.resolve(stream) : Promise.reject(mic)));
  const {context, sources, routed, createMediaStreamSource} = fakeContext();
  let frame: ((frame: ArrayBuffer) => void) | null = null;
  const stopCapture = vi.fn();
  const cue = vi.fn();
  const fetches: string[] = [];
  let reply: Response | null = null;
  const capture = vi.fn((_context: AudioContext, _stream: MediaStream, onFrame: (frame: ArrayBuffer) => void) => {
    frame = onFrame;
    return Promise.resolve(stopCapture);
  });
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
    createAudioContext: () => context as unknown as AudioContext,
    fetch: vi.fn((url: string) => {
      fetches.push(url);
      return reply ? Promise.resolve(reply) : Promise.reject(new Error('offline'));
    }),
    capture,
    createPeer: () => {
      if (!webrtc) return null;
      const peer = new FakePeer();
      peers.push(peer);
      return peer;
    },
    createSpeaker: () => speaker,
    now: () => Date.now(),
    cue,
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: handle => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
  return {
    deps, cue, context, sockets, track, stream, sources, stopCapture, capture, fetches, getUserMedia, peers, speaker, routed,
    createMediaStreamSource,
    peer: (index = 0) => {
      const peer = peers.at(index);
      if (!peer) throw new Error('no peer');
      return peer;
    },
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
async function listening(navigation = false) {
  const fake = setup();
  holdToTalk('kokken', fake.deps);
  await settle();
  fake.socket().open();
  fake.socket().server({type: 'hello', protocol: 2, rate: 24000, wall_navigation: navigation,
    v: 2, connection_id: 'c'.repeat(32), seq: 1});
  await settle();
  fake.socket().server({type: 'mic', on: true});
  fake.socket().server({type: 'state', state: 'LISTENING'});
  await settle();
  return fake;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetWallTalk();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('navigation on the speaking wall', () => {
  const request = {type: 'navigate', v: 2, connection_id: 'c'.repeat(32), seq: 4, request_id: 'a'.repeat(32), destination: 'weather'};
  beforeEach(() => {
    resetNav();
    document.body.innerHTML = '<main aria-label="PodView"></main>';
  });
  afterEach(() => {
    resetWallTalk();
    resetNav();
    document.body.replaceChildren();
  });

  it('binds answers only to this acknowledged wake and clears ownership on manual Stop', async () => {
    const fake = await listening(true);
    const socket = fake.socket();
    const command = socket.json().find(m => m.type === 'wake');
    const ack = {type: 'command_result', command_id: command?.command_id, status: 'accepted',
      v: 2, connection_id: 'c'.repeat(32), seq: 4, session_id: 'talk:1766677889900012345'};
    socket.server({...ack, connection_id: 'a'.repeat(32)});
    socket.server({...ack, command_id: 'wall-other', seq: 3});
    expect(useAnswerSession.getState()).toBeNull();
    socket.server(ack);
    expect(useAnswerSession.getState()).toEqual({room: 'kokken', sessionId: ack.session_id, until: Infinity});
    stopWallTalk();
    expect(useAnswerSession.getState()).toBeNull();
  });

  it('keeps only a short final-delivery window when the server ends the conversation', async () => {
    const fake = await listening(true);
    const socket = fake.socket();
    const command = socket.json().find(m => m.type === 'wake');
    socket.server({type: 'command_result', command_id: command?.command_id, status: 'accepted',
      v: 2, connection_id: 'c'.repeat(32), seq: 4, session_id: 'talk:1766677889900012345'});
    socket.server({type: 'state', state: 'IDLE'});
    expect(useAnswerSession.getState()?.until).toBe(Date.now() + 15_000);
  });

  it('only advertises navigation with a two-way bridge and ignores unsolicited messages on old bridges', async () => {
    const fake = await listening();
    expect(fake.socket().json().find(m => m.type === 'wake')).not.toHaveProperty('navigation');
    fake.socket().server(request);
    expect(currentScreen(useNav.getState())).toBe('home');
    expect(fake.socket().json().some(m => m.type === 'navigate_result')).toBe(false);
  });

  it('confirms the rendered destination once, keeps listening, and forgets pending work at stop', async () => {
    const fake = await listening(true);
    const socket = fake.socket();
    expect(socket.json().find(m => m.type === 'wake')).toHaveProperty('navigation', true);
    const replies = () => socket.json().filter(m => m.type === 'navigate_result');
    socket.server({...request, connection_id: 'e'.repeat(32)});
    socket.server({...request, seq: 1});
    expect(currentScreen(useNav.getState())).toBe('home');
    socket.server(request);
    expect(currentScreen(useNav.getState())).toBe('weather');
    vi.advanceTimersByTime(100);
    expect(replies()).toEqual([]);
    const main = document.querySelector('main');
    if (!main) throw Error('missing main');
    main.innerHTML = '<div data-screen="weather" data-place="center"><section id="weather-view"></section></div>';
    const section = main.querySelector('section');
    if (!section) throw Error('missing section');
    vi.spyOn(section, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 80, 60)] as
      unknown as DOMRectList);
    vi.advanceTimersByTime(100);
    expect(replies()).toEqual([{request_id: request.request_id, destination: 'weather', type: 'navigate_result',
      status: 'opened'}]);
    expect(phase()).toBe('listening');
    socket.server({...request, seq: 5, destination: 'back'});
    expect(currentScreen(useNav.getState())).toBe('weather');
    socket.server({...request, seq: 6, destination: 'back', request_id: 'b'.repeat(32)});
    expect(currentScreen(useNav.getState())).toBe('home');
    stopWallTalk();
    vi.advanceTimersByTime(3500);
    expect(replies()).toHaveLength(1);
    expect(phase()).toBe('idle');
  });
});

describe('the wall talk', () => {
  it('starts access and signing in the same gesture, without waiting for either', () => {
    const fake = setup();
    const sign = vi.spyOn(fake.deps, 'signPath');
    holdToTalk('kokken', fake.deps);
    expect(fake.getUserMedia).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledTimes(1);
    stopWallTalk();
  });

  it('waits for capture, even if the engine already says LISTENING, and ignores a late start', async () => {
    const fake = setup();
    let finish!: (stop: typeof fake.stopCapture) => void;
    fake.capture.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello'});
    fake.socket().server({type: 'mic', on: true});
    fake.socket().server({type: 'state', state: 'LISTENING'});
    expect(phase()).toBe('starting');
    stopWallTalk();
    finish(fake.stopCapture);
    await settle();
    expect(fake.stopCapture).toHaveBeenCalledOnce();
    expect(fake.cue).not.toHaveBeenCalled();
    expect(phase()).toBe('idle');
  });

  it('refuses a stream without a microphone track before waking the engine', async () => {
    const fake = setup();
    fake.stream.getAudioTracks = () => [];
    holdToTalk('kokken', fake.deps);
    await settle();
    expect(useWallTalk.getState().failure).toBe(FAILURE.micMissing);
    expect(fake.track.stop).toHaveBeenCalledOnce();
  });

  it('only presents and forwards PCM while the iPad capture context is running', async () => {
    const fake = setup();
    fake.context.state = 'suspended';
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello'});
    fake.socket().server({type: 'mic', on: true});
    await settle();
    expect(phase()).toBe('starting');
    expect(fake.cue).not.toHaveBeenCalled();
    fake.context.state = 'running';
    fake.context.onstatechange?.();
    expect(phase()).toBe('listening');
    fake.context.state = 'interrupted';
    fake.context.onstatechange?.();
    fake.frame(new ArrayBuffer(960));
    expect(fake.socket().frames()).toHaveLength(0);
    expect(phase()).toBe('starting');
    fake.context.state = 'running';
    fake.context.onstatechange?.();
    expect(phase()).toBe('listening');
    expect(fake.cue).toHaveBeenCalledOnce();
    stopWallTalk();
    expect(fake.context.onstatechange).toBeNull();
  });

  it('starts on the hold: the microphone and a signed socket for the room, then the wake word', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    expect(phase()).toBe('starting');
    expect(talkPill(useWallTalk.getState())).toEqual({state: 'taenker', label: 'Et øjeblik…'});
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
      expect(talkPill(useWallTalk.getState())).toEqual({state: 'lytter', label: 'Tal nu'});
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
    // Without Live the capture starts when the engine first opens the microphone.
    expect(fake.capture).not.toHaveBeenCalled();
    fake.socket().server({type: 'mic', on: true});
    await settle();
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

  it('a lost link mid-conversation ends it and says so', async () => {
    const fake = await listening();
    fake.socket().drop(1006);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.lost});
    expect(fake.track.stop).toHaveBeenCalled();
  });

  it('HA refusing to sign the path is said as PodVoice not answering', async () => {
    holdToTalk('kokken', setup({signed: false}).deps);
    await settle();
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.unavailable});
  });

  it('waits briefly for HA after resume only when signing never left this page', async () => {
    const fake = setup();
    const sign = vi.spyOn(fake.deps, 'signPath').mockResolvedValueOnce({outcome: 'not_sent'});
    holdToTalk('kokken', fake.deps);
    await settle();
    expect(phase()).toBe('starting');
    expect(fake.sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1500);
    expect(sign).toHaveBeenCalledTimes(2);
    expect(fake.getUserMedia).toHaveBeenCalledOnce();
    expect(fake.sockets).toHaveLength(1);
    fake.socket().open();
    fake.socket().server({type: 'hello'});
    expect(sent(fake, 'wake')).toHaveLength(1);
  });

  it('cancels the unsent signing wait on Stop and never repeats an uncertain request', async () => {
    const fake = setup();
    const sign = vi.spyOn(fake.deps, 'signPath').mockResolvedValueOnce({outcome: 'not_sent'});
    holdToTalk('kokken', fake.deps);
    await settle();
    stopWallTalk();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sign).toHaveBeenCalledOnce();
    expect(fake.getUserMedia).toHaveBeenCalledOnce();
    expect(fake.sockets).toHaveLength(0);
    const next = setup();
    const rejected = vi.spyOn(next.deps, 'signPath').mockRejectedValueOnce(new Error('unknown'));
    holdToTalk('kokken', next.deps);
    await vi.advanceTimersByTimeAsync(2000);
    expect(rejected).toHaveBeenCalledOnce();
    expect(next.sockets).toHaveLength(0);
    expect(phase()).toBe('failed');
  });

  it('releases the microphone promptly when HA stays disconnected', async () => {
    const fake = setup();
    const sign = vi.spyOn(fake.deps, 'signPath').mockResolvedValue({outcome: 'not_sent'});
    holdToTalk('kokken', fake.deps);
    await vi.advanceTimersByTimeAsync(1500);
    expect(useWallTalk.getState().failure).toBe(FAILURE.unavailable);
    expect(sign).toHaveBeenCalledTimes(4);
    expect(fake.track.stop).toHaveBeenCalledOnce();
    expect(fake.sockets).toHaveLength(0);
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

  it.each([true, false])('uses an explicit, supported answer reference only (supported=%s)', async supported => {
    const fake = setup();
    const ref = {receiptId: '4'.repeat(32), sessionId: 'chat', turnId: 'turn'};
    holdToTalk('kokken', fake.deps, ref);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello', answer_context: supported});
    await settle();
    const wake = fake.socket().json().find(message => message.type === 'wake');
    if (supported) {
      expect(wake?.answer_context).toEqual(ref);
      fake.socket().server({type: 'command_result', command_id: wake?.command_id,
        status: 'rejected', code: 'answer_context_unavailable'});
    } else expect(wake).toBeUndefined();
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.context});
  });

  it.each([true, false])('tells a running talk what was changed on the answer (add-on knows it: %s)', async known => {
    const fake = setup();
    const ref = {receiptId: '4'.repeat(32), sessionId: 'chat'};
    tellAnswerUse({...ref, use: {step: 1}});
    holdToTalk('kokken', fake.deps, {...ref, use: {portions: 6}});
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello', answer_context: true, ...(known ? {answer_use: true} : {})});
    await settle();
    tellAnswerUse({...ref, use: {step: 1}});
    const sent = () => fake.socket().json().filter(message => message.type === 'answer_use');
    const wake = fake.socket().json().find(message => message.type === 'wake');
    expect(wake?.answer_context).toEqual(known ? {...ref, use: {portions: 6}} : ref);
    expect(sent()).toHaveLength(0);
    fake.socket().server({type: 'command_result', command_id: wake?.command_id, status: 'accepted'});
    await settle();
    tellAnswerUse({...ref, use: {step: 2}});
    expect(sent().map(message => message.answer)).toEqual(known ? [{...ref, use: {step: 2}}] : []);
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
    expect(fake.socket().json().at(-1)?.type).toBe('stop');
    expect(sent(fake, 'stop')[0]?.command_id).toMatch(/^stop-/);
    expect(phase()).toBe('idle');
    expect(fake.track.stop).toHaveBeenCalled();
  });

  it('a hidden page closes the microphone at once', async () => {
    const fake = await listening();
    const remove = installWallTalkGuard(document);
    try {
      Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
      expect(phase()).toBe('idle');
      expect(fake.track.stop).toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'visible'});
      remove();
    }
  });

  it.each(['pagehide', 'freeze', 'pageshow'])('releases capture on %s without visibilitychange', async event => {
    const remove = installWallTalkGuard(document);
    try {
      const fake = await listening();
      if (event === 'freeze') document.dispatchEvent(new Event(event));
      else window.dispatchEvent(Object.assign(new Event(event), {persisted: true}));
      expect(phase()).toBe('idle');
      expect(fake.track.stop).toHaveBeenCalledTimes(1);
      expect(fake.stopCapture).toHaveBeenCalledTimes(1);
      expect(fake.socket().closedWith).toBeNull();
      fake.socket().server({type: 'command_result', command_id: sent(fake, 'stop')[0]?.command_id, status: 'accepted'});
      expect(fake.socket().closedWith).toBe(1000);
      expect(fake.context.close).toHaveBeenCalledTimes(1);
      expect(fake.speaker.pause).toHaveBeenCalled();
      expect(fake.speaker.srcObject).toBeNull();
      const next = setup();
      holdToTalk('kokken', next.deps);
      await settle();
      expect(next.context.resume).toHaveBeenCalledTimes(1);
      expect(next.speaker.play).toHaveBeenCalledTimes(1);
      expect(next.getUserMedia).toHaveBeenCalledTimes(1);
    } finally { remove(); }
  });

  it('retires an idle audio context on departure, even if the conversation ended first', async () => {
    const remove = installWallTalkGuard(document);
    try {
      const fake = await listening();
      stopWallTalk();
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pagehide'));
      expect(fake.context.close).toHaveBeenCalledTimes(1);
      const next = setup();
      window.dispatchEvent(new Event('pageshow'));
      holdToTalk('kokken', next.deps);
      await settle();
      expect(next.context.resume).toHaveBeenCalledTimes(1);
    } finally { remove(); }
  });

  it('HA hiding during a permission prompt fences the late stream without touching the next hold', async () => {
    const panel = new EventTarget() as Document;
    const child = Object.assign(new EventTarget(), {parent: window, document: panel});
    Object.assign(panel, {defaultView: child, visibilityState: 'visible'});
    const remove = installWallTalkGuard(panel);
    try {
      const fake = setup();
      let allow!: (stream: MediaStream) => void;
      fake.getUserMedia.mockImplementation(() => new Promise(resolve => { allow = resolve; }));
      holdToTalk('kokken', fake.deps);
      await settle();
      fake.socket().open();
      fake.socket().server({type: 'hello'});
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
      expect(phase()).toBe('starting');
      Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'visible'});
      document.dispatchEvent(new Event('visibilitychange'));
      expect(phase()).toBe('idle');
      expect(fake.getUserMedia).toHaveBeenCalledTimes(1);
      const next = await listening();
      allow(fake.stream);
      await settle();
      expect(fake.track.stop).toHaveBeenCalledTimes(1);
      expect(fake.socket().json().some(message => message.type === 'wake')).toBe(false);
      expect(next.track.stop).not.toHaveBeenCalled();
      expect(phase()).toBe('listening');
    } finally {
      Object.defineProperty(document, 'visibilityState', {configurable: true, value: 'visible'});
      remove();
    }
  });

  it('a hold after an unannounced interruption does not reuse the stale iOS context', async () => {
    const old = await listening();
    stopWallTalk();
    old.socket().server({type: 'command_result', command_id: sent(old, 'stop')[0]?.command_id, status: 'accepted'});
    old.context.state = 'interrupted';
    const next = await listening();
    expect(old.context.close).toHaveBeenCalledTimes(1);
    expect(next.context.resume).toHaveBeenCalledTimes(1);
    expect(next.capture).toHaveBeenCalledWith(next.context, next.stream, expect.any(Function));
  });

  it('a microphone ended by iOS no longer says Tal nu, and the next hold starts afresh', async () => {
    const fake = await listening();
    fake.track.readyState = 'ended';
    fake.track.onended?.();
    expect(phase()).toBe('failed');
    expect(fake.socket().closedWith).toBe(1000);
    const next = await listening();
    expect(next.getUserMedia).toHaveBeenCalledTimes(1);
    expect(phase()).toBe('listening');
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

// The engine's Live handshake (gatekeeper/talk.py BrowserLink): every message carries the socket's connection_id.
const CONNECTION = 'c0ffee';
const identity = {attempt_id: 'a1', connection_id: CONNECTION, provider_session_id: 's1', generation: 1};
const sent = (fake: ReturnType<typeof setup>, type: string) => fake.socket().json().filter(message => message.type === type);

// A woken talk the engine has asked for a Live peer, the offer gathered and sent.
async function offered(options: Parameters<typeof setup>[0] = {}) {
  const fake = setup(options);
  holdToTalk('kokken', fake.deps);
  await settle();
  fake.socket().open();
  fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
  await settle();
  fake.socket().server({type: 'state', state: 'THINKING', connection_id: CONNECTION});
  fake.socket().server({type: 'live_offer_request', attempt_id: 'a1', rotation_token: null,
    connection_id: CONNECTION});
  await settle();
  if (fake.peers.length) {
    fake.peer().gathered();
    await settle();
  }
  return fake;
}

// The provider answered, its session started and the engine opened the conversation.
async function liveListening(options: Parameters<typeof setup>[0] = {}) {
  const fake = await offered(options);
  fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
  await settle();
  fake.peer().hear({id: 'remote'} as unknown as MediaStream);
  await settle();
  fake.peer().channels[0]?.event({type: 'session.started', session: {id: 's1'}});
  fake.socket().server({type: 'live_ready', ...identity});
  fake.socket().server({type: 'state', state: 'LISTENING', connection_id: CONNECTION});
  return fake;
}

describe('Instant Connect on the visible idle wall', () => {
  const request = {attempt_id: 'a1', connection_id: CONNECTION};
  const sdp = 'v=0 candidate-complete';
  const instant = {type: 'live_instant', ...request, sdp: 'v=0 answer'};
  const started = {type: 'session.started', event_id: 'evt', session: {id: 's1'}};
  const answer = {type: 'live_answer', sdp: instant.sdp, ...identity};
  async function warm() {
    const fake = setup();
    const prepare = vi.fn(() => Promise.resolve({token: 'one-use', ttl_s: 30}));
    fake.deps.prepareLive = prepare;
    const release = prepareWallTalk('kokken', fake.deps);
    if (!release) throw new Error('expected preparation');
    await vi.advanceTimersByTimeAsync(1000);
    expect(prepare).not.toHaveBeenCalled();
    const pc = fake.peer();
    pc.localDescription = {sdp};
    pc.gathered();
    await settle();
    expect(prepare).toHaveBeenCalledExactlyOnceWith('kokken', sdp);
    return {...fake, pc, release, prepare};
  }
  async function press(fake: Awaited<ReturnType<typeof warm>>, followup = false) {
    holdToTalk('kokken', fake.deps, followup ? {receiptId: 'r', sessionId: 's'} : undefined);
    fake.release();
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello', answer_context: true});
    await settle();
    fake.socket().server({type: 'live_offer_request', ...request});
    await settle();
  }
  afterEach(() => {
    stopWallTalk();
    resetWallTalk();
  });
  it('prepares only the silent peer, claims once and keeps input off until the engine is ready', async () => {
    const fake = await warm();
    expect(fake.sockets).toHaveLength(0);
    expect(fake.getUserMedia).not.toHaveBeenCalled();
    expect(fake.pc.sender?.track).toBeNull();
    expect(phase()).toBe('idle');
    const apply = vi.spyOn(fake.pc, 'setRemoteDescription');
    await press(fake);
    expect(fake.peers).toHaveLength(1);
    expect(fake.pc.sender?.track).toBe(fake.track);
    expect(sent(fake, 'live_offer')).toEqual([{type: 'live_offer', attempt_id: 'a1', microphone: true,
      sdp, instant_token: 'one-use'}]);
    fake.socket().server({...instant, connection_id: 'stale'});
    expect(apply).not.toHaveBeenCalled();
    fake.socket().server(instant);
    await settle();
    fake.pc.channels[0]?.event(started);
    expect(sent(fake, 'live_instant_started')).toEqual([{type: 'live_instant_started', attempt_id: 'a1',
      provider_session_id: 's1', event_id: 'evt'}]);
    expect(sent(fake, 'live_started')).toHaveLength(0);
    fake.socket().server(answer);
    await settle();
    expect(apply).toHaveBeenCalledExactlyOnceWith({type: 'answer', sdp: instant.sdp});
    expect(sent(fake, 'live_started')).toEqual([{type: 'live_started', attempt_id: 'a1', generation: 1,
      provider_session_id: 's1', event: {type: 'session.started', session: {id: 's1'}}}]);
    expect(fake.track.enabled).toBe(false);
    expect(phase()).toBe('starting');
    fake.socket().server({type: 'live_ready', ...identity});
    expect(fake.track.enabled).toBe(true);
    expect(phase()).toBe('listening');
  });
  it('accepts a normal server answer to the same offer without replay', async () => {
    const fake = await warm();
    await press(fake);
    fake.socket().server(answer);
    await settle();
    fake.pc.channels[0]?.event(started);
    expect(sent(fake, 'live_instant_started')).toHaveLength(0);
    expect(sent(fake, 'live_started')).toHaveLength(1);
    expect(sent(fake, 'live_offer')).toHaveLength(1);
    expect(fake.track.enabled).toBe(false);
  });
  it.each([{sdp: 'v=0 changed'}, {provider_session_id: 'other'}])('rejects mismatched confirmation %j', async diff => {
    const fake = await warm();
    await press(fake);
    fake.socket().server(instant);
    await settle();
    fake.pc.channels[0]?.event(started);
    fake.socket().server({...answer, ...diff});
    await settle();
    expect(phase()).toBe('failed');
    expect(fake.pc.closed).toBe(true);
    expect(sent(fake, 'live_started')).toHaveLength(0);
    expect(sent(fake, 'live_offer')).toHaveLength(1);
    const cleanup = prepareWallTalk('kokken', fake.deps);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(fake.peers).toHaveLength(1);
    cleanup?.();
  });
  it('fails closed without a provider event id, without retrying a wake', async () => {
    const fake = await warm();
    await press(fake);
    fake.socket().server(instant);
    await settle();
    fake.pc.channels[0]?.event({...started, event_id: ''});
    expect(sent(fake, 'live_instant_started')).toHaveLength(0);
    expect(sent(fake, 'wake')).toHaveLength(1);
    expect(fake.pc.closed).toBe(true);
    expect(phase()).toBe('failed');
  });
  it('keeps the normal start when the browser refuses to attach its track', async () => {
    const fake = await warm();
    if (!fake.pc.sender) throw new Error('sender missing');
    fake.pc.sender.replaceTrack = () => Promise.reject(new Error('refused'));
    await press(fake);
    expect(fake.pc.closed).toBe(true);
    fake.peer(1).gathered();
    await settle();
    expect(sent(fake, 'wake')).toHaveLength(1);
    expect(sent(fake, 'live_offer')).toHaveLength(1);
    expect(sent(fake, 'live_offer')[0]).not.toHaveProperty('instant_token');
  });
  it('does not wait for or reuse a late ticket when tapped during preparation', async () => {
    const fake = setup();
    fake.deps.prepareLive = () => new Promise(resolve => {
      setTimeout(() => { resolve({token: 'late', ttl_s: 30}); }, 100);
    });
    const release = prepareWallTalk('kokken', fake.deps);
    await vi.advanceTimersByTimeAsync(1000);
    fake.peer().gathered();
    await settle();
    holdToTalk('kokken', fake.deps);
    release?.();
    await settle();
    expect(fake.peer().closed).toBe(true);
    expect(fake.getUserMedia).toHaveBeenCalledOnce();
    expect(fake.peers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(100);
    fake.socket().open();
    fake.socket().server({type: 'hello'});
    fake.socket().server({type: 'live_offer_request', ...request});
    fake.peer(1).gathered();
    await settle();
    expect(sent(fake, 'live_offer')).toHaveLength(1);
    expect(sent(fake, 'live_offer')[0]).not.toHaveProperty('instant_token');
  });
  it('backs off after failed preparation and leaves a normal tap available', async () => {
    const fake = setup();
    fake.deps.prepareLive = vi.fn(() => Promise.resolve(null));
    const release = prepareWallTalk('kokken', fake.deps);
    await vi.advanceTimersByTimeAsync(1000);
    fake.peer().gathered();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fake.peer().closed).toBe(true);
    expect(fake.peers).toHaveLength(1);
    expect(phase()).toBe('idle');
    holdToTalk('kokken', fake.deps);
    release?.();
    await settle();
    expect(fake.peers).toHaveLength(2);
    expect(fake.getUserMedia).toHaveBeenCalledOnce();
    expect(phase()).toBe('starting');
  });
  it('leaves insecure walls alone before a tap', async () => {
    const fake = setup();
    fake.deps.prepareLive = vi.fn(() => Promise.resolve(null));
    fake.deps.insecureContext = () => true;
    const release = prepareWallTalk('kokken', fake.deps);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.peers).toHaveLength(0);
    expect(fake.getUserMedia).not.toHaveBeenCalled();
    release?.();
  });
  it('uses a fresh offer for answer follow-ups', async () => {
    const fake = await warm();
    await press(fake, true);
    expect(fake.pc.closed).toBe(true);
    fake.peer(1).gathered();
    await settle();
    expect(sent(fake, 'live_offer')).toHaveLength(1);
    expect(sent(fake, 'live_offer')[0]).not.toHaveProperty('instant_token');
  });
  it('closes on hide and ignores a late completion', async () => {
    const remove = installWallTalkGuard(document);
    const fake = await warm();
    window.dispatchEvent(new Event('pagehide'));
    expect(fake.pc.closed).toBe(true);
    fake.pc.gathered();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(fake.prepare).toHaveBeenCalledOnce();
    fake.release();
    remove();
  });
  it('expires the unused peer, then closes its replacement on room change', async () => {
    const fake = await warm();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(fake.pc.closed).toBe(true);
    fake.release();
    expect(fake.peers.every(peer => peer.closed)).toBe(true);
    expect(fake.getUserMedia).not.toHaveBeenCalled();
  });
});

describe('a stopped wall only retains the receipt channel', () => {
  it('detaches Live at once, confirms its exact retired peer, and releases a prepared start on the Stop receipt', async () => {
    const old = await liveListening();
    const socket = old.socket();
    stopWallTalk();
    const command = sent(old, 'stop')[0]?.command_id;
    expect(phase()).toBe('idle');
    expect(old.track.readyState).toBe('ended');
    expect(old.peer().closed).toBe(true);
    expect(old.speaker.srcObject).toBeNull();
    expect(socket.closedWith).toBeNull();
    const next = setup();
    holdToTalk('kokken', next.deps);
    await settle();
    expect(next.getUserMedia).toHaveBeenCalledOnce();
    expect(next.track.enabled).toBe(false);
    expect(next.sockets).toHaveLength(0);
    socket.server({type: 'command_result', command_id: 'old', status: 'accepted'});
    socket.server({type: 'state', state: 'IDLE'});
    socket.server({type: 'live_stop', ...identity, connection_id: 'other'});
    socket.server({type: 'live_stop', ...identity, generation: 4});
    socket.server({type: 'live_ready', ...identity});
    socket.server({type: 'play', url: '/api/podvoice/wall_talk/reply/abcdefghijklmnopqrstuvwx'});
    expect(old.fetches).toEqual([]);
    expect(sent(old, 'live_stopped')).toHaveLength(0);
    socket.server({type: 'live_stop', ...identity});
    expect(sent(old, 'live_stopped')).toEqual([{type: 'live_stopped', attempt_id: 'a1', provider_session_id: 's1',
      generation: 1, rotation_token: null, tracks_stopped: true, peer_closed: true}]);
    expect(socket.closedWith).toBeNull();
    expect(next.sockets).toHaveLength(0);
    socket.server({type: 'command_result', command_id: command, status: 'accepted'});
    await settle();
    expect(socket.closedWith).toBe(1000);
    expect(next.sockets).toHaveLength(1);
    next.socket().open();
    next.socket().server({type: 'hello'});
    expect(sent(next, 'wake')).toHaveLength(1);
    expect(sent(old, 'stop')).toHaveLength(1);
    expect(phase()).toBe('starting');
  });

  it('stops local PCM sources immediately and confirms the same reply over the original socket', async () => {
    const fake = await listening();
    const socket = fake.socket();
    fake.setReply(new Response(streamingWav(960), {headers: {'Content-Type': 'audio/wav'}}));
    const reply = {playback_id: 'reply', playback_connection: 'conn', playback_generation: 7};
    socket.server({type: 'play', url: '/api/podvoice/wall_talk/reply/abcdefghijklmnopqrstuvwx', ...reply});
    await settle();
    await settle();
    socket.onmessage?.({data: new ArrayBuffer(16)});
    const clip = fake.sources.at(-1);
    stopWallTalk();
    expect(clip?.stop).toHaveBeenCalledOnce();
    expect(fake.stopCapture).toHaveBeenCalledOnce();
    socket.server({type: 'stop_playback', stop_id: 's1', ...reply, playback_generation: 5});
    expect(sent(fake, 'playback_stopped').at(-1)).toMatchObject({stopped: false, source_detached: false});
    socket.server({type: 'stop_playback', stop_id: 's2', ...reply});
    expect(sent(fake, 'playback_stopped').at(-1)).toMatchObject({...reply, stop_id: 's2', stopped: true,
      source_detached: true});
    socket.server({type: 'command_result', command_id: sent(fake, 'stop')[0]?.command_id, status: 'accepted'});
    expect(socket.closedWith).toBe(1000);
  });

  it.each(['timeout', 'drop', 'error', 'rejected'])('releases the pending stop once on %s without replay', async end => {
    const old = await listening();
    stopWallTalk();
    const next = setup();
    holdToTalk('kokken', next.deps);
    await settle();
    await vi.advanceTimersByTimeAsync(STOP_RECEIPT_MS - 1);
    expect(next.sockets).toHaveLength(0);
    if (end === 'timeout') await vi.advanceTimersByTimeAsync(1);
    if (end === 'drop') old.socket().drop(1006);
    if (end === 'error') old.socket().onerror?.();
    if (end === 'rejected') old.socket().server({type: 'command_result',
      command_id: sent(old, 'stop')[0]?.command_id, status: 'rejected'});
    await settle();
    expect(sent(old, 'stop')).toHaveLength(1);
    expect(old.socket().closedWith).toBe(1000);
    if (end === 'rejected') {
      expect(next.sockets).toHaveLength(0);
      expect(next.track.stop).toHaveBeenCalledOnce();
      expect(useWallTalk.getState().failure).toBe(FAILURE.refused);
    } else {
      expect(next.sockets).toHaveLength(1);
      next.socket().open();
      next.socket().server({type: 'hello'});
      expect(sent(next, 'wake')).toHaveLength(1);
    }
  });

  it('does not steal a different wall’s takeover during a rapid restart', async () => {
    const old = await liveListening();
    stopWallTalk();
    const next = setup();
    holdToTalk('kokken', next.deps);
    await settle();
    old.socket().drop(4409);
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
    expect(next.sockets).toHaveLength(0);
    expect(next.track.stop).toHaveBeenCalledOnce();
    expect(phase()).toBe('idle');
  });

  it('never sends a pending wake if the page hides while the previous Stop is being confirmed', async () => {
    const remove = installWallTalkGuard(document);
    try {
      const old = await liveListening();
      stopWallTalk();
      const next = setup();
      holdToTalk('kokken', next.deps);
      await settle();
      window.dispatchEvent(new Event('pagehide'));
      old.socket().server({type: 'command_result', command_id: sent(old, 'stop')[0]?.command_id, status: 'accepted'});
      await vi.advanceTimersByTimeAsync(STOP_RECEIPT_MS);
      expect(next.track.stop).toHaveBeenCalledOnce();
      expect(next.sockets).toHaveLength(0);
      expect(phase()).toBe('idle');
    } finally { remove(); }
  });
});

describe('muting only the microphone of this wall talk', () => {
  const muted = () => !!useWallTalk.getState().muted;

  it('gates all tracks before a late grant, including the first PCM frame, until explicit unmute', async () => {
    toggleWallMicMute();
    expect(muted()).toBe(false);
    const fake = setup({webrtc: false});
    const second = fakeStream();
    fake.stream.getAudioTracks = () => [...fake.stream.getTracks(), ...second.stream.getTracks()];
    holdToTalk('kokken', fake.deps);
    toggleWallMicMute();
    expect(phase()).toBe('starting');
    expect(muted()).toBe(true);
    await settle();
    expect(fake.track.enabled).toBe(false);
    expect(second.track.enabled).toBe(false);
    fake.socket().open();
    fake.socket().server({type: 'hello'});
    fake.socket().server({type: 'mic', on: true});
    await settle();
    fake.socket().server({type: 'mic', on: true});
    fake.frame(new ArrayBuffer(16));
    expect(fake.socket().frames()).toEqual([]);
    expect(fake.cue).not.toHaveBeenCalled();
    expect(fake.track.enabled).toBe(false);
    expect(phase()).toBe('listening');
    toggleWallMicMute();
    expect(fake.track.enabled).toBe(true);
    fake.frame(new ArrayBuffer(16));
    expect(fake.socket().frames()).toHaveLength(1);
    toggleWallMicMute();
    fake.frame(new ArrayBuffer(16));
    expect(fake.socket().frames()).toHaveLength(1);
    stopWallTalk();
    expect(fake.track.stop).toHaveBeenCalledOnce();
    expect(muted()).toBe(false);
  });

  it('tells the engine of the pause, so the conversation waits: right after the start, and at every press', async () => {
    const fake = setup({webrtc: false});
    const told = () => fake.socket().json().filter(message => message.type === 'mic_muted').map(message => message.muted);
    holdToTalk('kokken', fake.deps);
    toggleWallMicMute();
    await settle();
    fake.socket().open();
    // The engine has not opened the conversation yet.
    expect(told()).toEqual([]);
    fake.socket().server({type: 'hello'});
    await settle();
    const kinds = fake.socket().json().map(message => message.type);
    expect(kinds.indexOf('mic_muted')).toBe(kinds.indexOf('wake') + 1);
    toggleWallMicMute();
    toggleWallMicMute();
    expect(told()).toEqual([true, false, true]);
    // A new conversation starts unmuted, and says nothing about it.
    stopWallTalk();
    fake.socket().drop(1000);
    const next = setup({webrtc: false});
    holdToTalk('kokken', next.deps);
    await settle();
    next.socket().open();
    next.socket().server({type: 'hello'});
    await settle();
    expect(next.socket().json().map(message => message.type)).not.toContain('mic_muted');
  });

  it('does not open a pending sender, give a misleading cue or let a PCM gate override Live', async () => {
    const fake = await offered();
    toggleWallMicMute();
    toggleWallMicMute();
    expect(fake.track.enabled).toBe(false);
    toggleWallMicMute();
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
    await settle();
    fake.socket().server({type: 'live_ready', ...identity});
    fake.socket().server({type: 'mic', on: true});
    expect(muted()).toBe(true);
    expect(fake.track.enabled).toBe(false);
    expect(fake.cue).not.toHaveBeenCalled();
    expect(fake.capture).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LIVE_START_TIMEOUT_MS);
    expect(phase()).toBe('listening');
    toggleWallMicMute();
    expect(fake.track.enabled).toBe(true);
  });

  it('keeps the reply and output level, suppressing the sender meter through reconnect and iOS interruptions', async () => {
    const fake = await liveListening();
    const peer = fake.peer();
    peer.receiver.getStats = () => Promise.resolve(stats([{type: 'inbound-rtp', kind: 'audio', id: 'rx',
      timestamp: Date.now(), totalAudioEnergy: Date.now() / 4000, totalSamplesDuration: Date.now() / 1000, audioLevel: .6}]));
    fake.socket().server({type: 'state', state: 'AI_SPEAKING'});
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallMicLevel.getState()).toBe(.2);
    const remote = fake.speaker.srcObject;
    toggleWallMicMute();
    expect(useWallMicLevel.getState()).toBeNull();
    expect(fake.track.enabled).toBe(false);
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBe(.6);
    expect(sent(fake, 'live_activity').at(-1)?.input).toMatchObject({status: 'unknown'});
    expect(phase()).toBe('speaking');
    peer.connectionState = 'disconnected';
    peer.onconnectionstatechange?.();
    expect(phase()).toBe('starting');
    toggleWallMicMute();
    expect(fake.track.enabled).toBe(false);
    toggleWallMicMute();
    peer.connectionState = 'connected';
    peer.onconnectionstatechange?.();
    fake.track.muted = true;
    fake.track.onmute?.();
    fake.track.muted = false;
    fake.track.enabled = true; // A resumed capture must still honour the user's toggle.
    fake.track.onunmute?.();
    expect(phase()).toBe('speaking');
    expect(fake.track.enabled).toBe(false);
    expect(muted()).toBe(true);
    expect(fake.speaker.srcObject).toBe(remote);
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallMicLevel.getState()).toBeNull();
    toggleWallMicMute();
    expect(fake.track.enabled).toBe(true);
    expect(fake.getUserMedia).toHaveBeenCalledOnce();
  });

  it('drops measurements from before the mute even if unmuted before stats return', async () => {
    const fake = await liveListening();
    const sender = fake.peer().sender;
    if (!sender) throw Error('missing sender');
    let finish!: (data: StatsLike) => void;
    sender.getStats = () => new Promise(resolve => { finish = resolve; });
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    toggleWallMicMute();
    toggleWallMicMute();
    finish(stats([{type: 'media-source', kind: 'audio', id: 'old', timestamp: 1100, totalAudioEnergy: 1,
      totalSamplesDuration: 2, audioLevel: .8}]));
    await settle();
    expect(useWallMicLevel.getState()).toBeNull();
    expect(sent(fake, 'live_activity').at(-1)?.input).toMatchObject({status: 'unknown'});
  });

  it('preserves the disconnected deadline while muted, and a new conversation starts unmuted', async () => {
    const fake = await liveListening();
    toggleWallMicMute();
    fake.peer().connectionState = 'disconnected';
    fake.peer().onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
    expect(useWallTalk.getState().failure).toBe(FAILURE.lost);
    expect(muted()).toBe(false);
    const next = await liveListening();
    expect(next.track.enabled).toBe(true);
    expect(muted()).toBe(false);
  });

  it.each(['ignore', 'throw'])('fails closed if a device refuses to mute (%s)', async mode => {
    const fake = await liveListening();
    Object.defineProperty(fake.track, 'enabled', {
      get: () => true,
      set: () => { if (mode === 'throw') throw Error('cannot mute'); },
    });
    toggleWallMicMute();
    expect(fake.track.stop).toHaveBeenCalledOnce();
    expect(fake.peer().closed).toBe(true);
    expect(useWallTalk.getState().failure).toBe(FAILURE.micUnavailable);
    expect(muted()).toBe(false);
  });
});

describe('the wall talk over Live (WebRTC, as the Talk tab)', () => {
  it('says »Jeg svarer« while his voice is heard and »Jeg lytter igen« after it; the microphone stays open', async () => {
    const fake = await liveListening();
    const peer = fake.peer();
    let voice = 0;
    peer.receiver.getStats = () => Promise.resolve(stats([{type: 'inbound-rtp', kind: 'audio', id: 'rx',
      timestamp: Date.now(), totalAudioEnergy: Date.now() / 4000, totalSamplesDuration: Date.now() / 1000,
      audioLevel: voice}]));
    const after = (samples: number) => vi.advanceTimersByTimeAsync(samples * ACTIVITY_MS);
    await after(4);
    expect(phase()).toBe('listening');
    voice = .3;
    await after(1);
    expect(phase()).toBe('speaking');
    expect(fake.track.enabled).toBe(true);
    // A breath between two sentences is not the end of the answer.
    voice = 0;
    await after(2);
    expect(phase()).toBe('speaking');
    voice = .3;
    await after(1);
    voice = 0;
    await after(5);
    expect(phase()).toBe('followup');
    // The engine at work (as when it looks something up) stands again after a word on the way.
    voice = .3;
    await after(1);
    fake.socket().server({type: 'state', state: 'THINKING'});
    expect(phase()).toBe('speaking');
    voice = 0;
    await after(5);
    expect(phase()).toBe('thinking');
    // A voice nobody can hear is not an answer.
    fake.socket().server({type: 'state', state: 'LISTENING'});
    voice = .3;
    fake.speaker.muted = true;
    await after(3);
    expect(phase()).toBe('listening');
  });

  it('keeps received level separate from the mic and clears it on a hold', async () => {
    const fake = await liveListening();
    const peer = fake.peer();
    peer.receiver.getStats = () => Promise.resolve(stats([{type: 'inbound-rtp', kind: 'audio', id: 'rx',
      timestamp: peer.energy, totalAudioEnergy: peer.energy / 4, totalSamplesDuration: peer.energy, audioLevel: .6}]));
    fake.socket().server({type: 'state', state: 'AI_SPEAKING'});
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBe(.6);
    expect(useWallMicLevel.getState()).toBe(.2);
    fake.speaker.muted = true;
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBeNull();
    fake.speaker.muted = false;
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBe(.6);
    fake.socket().server({type: 'live_hold', rotation_token: 'r1', ...identity});
    expect(useWallOutputLevel.getState()).toBeNull();
  });

  it('uses advancing receiver energy for RMS and distinguishes silence from missing evidence', async () => {
    const fake = await liveListening({refusePlay: true});
    const peer = fake.peer();
    let energy = 0;
    peer.receiver.getStats = () => Promise.resolve(stats([{type: 'inbound-rtp', kind: 'audio', id: 'rx',
      timestamp: peer.energy, totalAudioEnergy: energy, totalSamplesDuration: peer.energy}]));
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBeNull();
    energy = .25;
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBe(.5);
    expect(sent(fake, 'live_activity').at(-1)?.output).toMatchObject({audio_level: null});
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBe(0);
    peer.receiver.getStats = () => Promise.reject(new Error('missing receiver stats'));
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBeNull();
    // Heard a moment ago; without evidence he is not said to speak on.
    expect(phase()).toBe('speaking');
    await vi.advanceTimersByTimeAsync(3 * ACTIVITY_MS);
    expect(phase()).toBe('followup');
  });

  it('expires a stuck receiver sample and cannot revive it after stop', async () => {
    const fake = await liveListening();
    await vi.advanceTimersByTimeAsync(2 * ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBe(1);
    let finish!: (value: StatsLike) => void;
    fake.peer().receiver.getStats = () => new Promise(resolve => { finish = resolve; });
    await vi.advanceTimersByTimeAsync(4 * ACTIVITY_MS);
    expect(useWallOutputLevel.getState()).toBeNull();
    stopWallTalk();
    finish(stats([{type: 'inbound-rtp', kind: 'audio', id: 'in', timestamp: 3000,
      totalAudioEnergy: 3, totalSamplesDuration: 4, audioLevel: .9}]));
    await settle();
    expect(useWallOutputLevel.getState()).toBeNull();
  });

  it('exposes only the local measured level and clears it on a hold', async () => {
    const fake = await liveListening();
    expect(useWallMicLevel.getState()).toBeNull();
    const shell = vi.fn();
    const remove = useWallTalk.subscribe(shell);
    try {
      await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
      expect(useWallMicLevel.getState()).toBe(0.2);
      expect(shell).not.toHaveBeenCalled();
      fake.socket().server({type: 'live_hold', rotation_token: 'r1', ...identity});
      expect(useWallMicLevel.getState()).toBeNull();
    } finally { remove(); }
  });

  it('does not turn a speaking response into a listening prompt on a transient mute', async () => {
    const fake = await liveListening();
    fake.socket().server({type: 'state', state: 'AI_SPEAKING'});
    fake.track.muted = true;
    fake.track.onmute?.();
    fake.track.muted = false;
    fake.track.onunmute?.();
    expect(phase()).toBe('speaking');
    expect(fake.cue).toHaveBeenCalledOnce();
    fake.track.muted = true;
    fake.track.onmute?.();
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
    expect(useWallTalk.getState().failure).toBe(FAILURE.micUnavailable);
    expect(fake.track.stop).toHaveBeenCalledOnce();
  });

  it('can measure RMS from consecutive sender reports when WebRTC omits audioLevel', async () => {
    const fake = await liveListening();
    const sender = fake.peer().sender;
    if (!sender) throw new Error('missing sender');
    let sample = 0;
    sender.getStats = () => Promise.resolve(stats([{type: 'media-source', kind: 'audio', id: 'mic',
      timestamp: ++sample, totalAudioEnergy: sample / 16, totalSamplesDuration: sample}]));
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallMicLevel.getState()).toBeNull();
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    expect(useWallMicLevel.getState()).toBe(0.25);
    stopWallTalk();
    expect(useWallMicLevel.getState()).toBeNull();
  });

  it('does not let a state message or PCM request bypass Live readiness or cancel the start deadline', async () => {
    const fake = await offered();
    fake.socket().server({type: 'state', state: 'LISTENING'});
    fake.socket().server({type: 'mic', on: true});
    fake.socket().server({type: 'state', state: 'LOUNGE_WINDOW'});
    expect(phase()).toBe('starting');
    expect(fake.capture).not.toHaveBeenCalled();
    expect(fake.cue).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LIVE_START_TIMEOUT_MS);
    expect(phase()).toBe('failed');
    expect(fake.track.stop).toHaveBeenCalledOnce();
  });

  it('waits for the iOS track, handles temporary mute and never cues again during duplex', async () => {
    const fake = await offered();
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
    await settle();
    fake.track.muted = true;
    fake.socket().server({type: 'live_ready', ...identity});
    fake.socket().server({type: 'state', state: 'LISTENING'});
    expect(phase()).toBe('starting');
    expect(fake.cue).not.toHaveBeenCalled();
    fake.track.muted = false;
    fake.track.onunmute?.();
    expect(phase()).toBe('listening');
    fake.socket().server({type: 'state', state: 'AI_SPEAKING'});
    expect(fake.track.enabled).toBe(true);
    fake.socket().server({type: 'state', state: 'LISTENING'});
    fake.track.muted = true;
    fake.track.onmute?.();
    expect(phase()).toBe('starting');
    const late = fake.track.onunmute;
    stopWallTalk();
    fake.track.muted = false;
    late?.();
    expect(phase()).toBe('idle');
    expect(fake.cue).toHaveBeenCalledOnce();
  });

  it('an app switch detaches Live and no old audio or activity returns with the page', async () => {
    const remove = installWallTalkGuard(document);
    try {
      const fake = await liveListening();
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
      fake.socket().server({type: 'live_ready', ...identity});
      await vi.advanceTimersByTimeAsync(ACTIVITY_MS * 2);
      expect(fake.peer().closed).toBe(true);
      expect(fake.track.stop).toHaveBeenCalledTimes(1);
      expect(fake.speaker.srcObject).toBeNull();
      expect(sent(fake, 'live_activity')).toEqual([]);
      expect(fake.getUserMedia).toHaveBeenCalledTimes(1);
      expect(phase()).toBe('idle');
    } finally { remove(); }
  });

  it('offers its microphone silent, with the provider’s event channel, only once ICE has gathered', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
    await settle();
    fake.socket().server({type: 'live_offer_request', attempt_id: 'a1', rotation_token: null,
      connection_id: CONNECTION});
    await settle();
    const peer = fake.peer();
    expect(peer.tracks).toEqual([{track: fake.track, stream: fake.stream}]);
    expect(fake.track.enabled).toBe(false);
    expect(peer.channels.map(channel => channel.label)).toEqual(['oai-events']);
    expect(sent(fake, 'live_offer')).toEqual([]);
    peer.gathered();
    await settle();
    expect(sent(fake, 'live_offer')).toEqual([{type: 'live_offer', attempt_id: 'a1', sdp: 'v=0 offer with candidates',
      microphone: true}]);
    // No PCM path runs beside the peer.
    expect(fake.capture).not.toHaveBeenCalled();
  });

  it('stays »starting« while Live connects, then follows the engine; idle closes the peer and the microphone',
    async () => {
      const fake = await offered();
      expect(phase()).toBe('starting');
      fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
      await settle();
      expect(fake.peer().remote).toEqual({type: 'answer', sdp: 'v=0 answer'});
      fake.peer().channels[0]?.event({type: 'session.started', session: {id: 's1'}});
      expect(sent(fake, 'live_started')).toEqual([{type: 'live_started',
        event: {type: 'session.started', session: {id: 's1'}}, attempt_id: 'a1', provider_session_id: 's1',
        generation: 1}]);
      expect(fake.track.enabled).toBe(false);
      fake.socket().server({type: 'live_ready', ...identity});
      expect(fake.track.enabled).toBe(true);
      expect(phase()).toBe('listening');
      fake.socket().server({type: 'state', state: 'AI_SPEAKING', connection_id: CONNECTION});
      expect(phase()).toBe('speaking');
      fake.socket().server({type: 'state', state: 'IDLE', connection_id: CONNECTION});
      expect(phase()).toBe('idle');
      expect(fake.peer().closed).toBe(true);
      expect(fake.peer().channels[0]?.close).toHaveBeenCalled();
      expect(fake.track.stop).toHaveBeenCalled();
      expect(fake.socket().closedWith).toBe(1000);
    });

  it('plays the model’s voice in the element the long press made, and stops it at the end', async () => {
    const fake = await liveListening();
    expect(fake.speaker.srcObject).toEqual({id: 'remote'});
    // Once inside the long press (no source yet), once with the peer's voice.
    expect(fake.speaker.play).toHaveBeenCalledTimes(2);
    expect(fake.createMediaStreamSource).not.toHaveBeenCalled();
    stopWallTalk();
    expect(fake.speaker.pause).toHaveBeenCalled();
    expect(fake.speaker.srcObject).toBeNull();
    expect(fake.peer().closed).toBe(true);
    expect(fake.track.stop).toHaveBeenCalled();
    expect(fake.socket().json().at(-1)?.type).toBe('stop');
    expect(sent(fake, 'stop')[0]?.command_id).toMatch(/^stop-/);
  });

  it('an element that refuses to play routes the voice through the long press’s AudioContext', async () => {
    const fake = await liveListening({refusePlay: true});
    expect(fake.createMediaStreamSource).toHaveBeenCalledWith({id: 'remote'});
    expect(fake.routed.connect).toHaveBeenCalled();
    expect(fake.speaker.srcObject).toBeNull();
    stopWallTalk();
    expect(fake.routed.disconnect).toHaveBeenCalled();
  });

  it('reports what WebRTC measured while the conversation listens', async () => {
    const fake = await liveListening();
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
    const [first, second] = sent(fake, 'live_activity');
    expect(first).toMatchObject({observation_seq: 1, attempt_id: 'a1', provider_session_id: 's1', generation: 1,
      input: {status: 'observed', total_audio_energy: 1, audio_level: 0.2, source_generation: 1},
      output: {status: 'observed', source_generation: 1},
      render: {status: 'observed', current_time_s: 0.5, paused: false, muted: false, volume: 1, ready_state: 4}});
    expect(second).toMatchObject({observation_seq: 2, input: {status: 'observed', total_audio_energy: 2}});
  });

  it('a peer that fails before the conversation listens is a fault to the engine and said on the key', async () => {
    const fake = await offered();
    fake.peer().fail();
    expect(sent(fake, 'live_fault')).toEqual([{type: 'live_fault', attempt_id: 'a1', provider_session_id: null,
      generation: null}]);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.refused});
    expect(fake.peer().closed).toBe(true);
    expect(fake.track.stop).toHaveBeenCalled();
  });

  it('a peer lost mid-conversation says the link was lost', async () => {
    const fake = await liveListening();
    fake.peer().fail();
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.lost});
  });

  it('resumes only the existing Live session after a short WebRTC interruption', async () => {
    const fake = await liveListening();
    const peer = fake.peer();
    peer.connectionState = 'disconnected';
    peer.onconnectionstatechange?.();
    expect(phase()).toBe('starting');
    expect(fake.track.enabled).toBe(false);
    expect(fake.track.stop).not.toHaveBeenCalled();
    fake.socket().server({type: 'state', state: 'AI_SPEAKING'});
    peer.connectionState = 'connected';
    peer.onconnectionstatechange?.();
    expect(fake.track.enabled).toBe(true);
    expect(phase()).toBe('speaking');
    expect(fake.cue).toHaveBeenCalledOnce();
    expect(sent(fake, 'wake')).toHaveLength(1);
    expect(fake.getUserMedia).toHaveBeenCalledOnce();
    expect(sent(fake, 'live_fault')).toEqual([]);
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
    expect(phase()).toBe('speaking');
  });

  it('bounds a lost WebRTC connection and ignores reconnection after timeout', async () => {
    const fake = await liveListening();
    const peer = fake.peer();
    peer.connectionState = 'disconnected';
    const change = peer.onconnectionstatechange;
    change?.();
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS / 2);
    change?.();
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS / 2);
    expect(useWallTalk.getState().failure).toBe(FAILURE.lost);
    expect(fake.track.stop).toHaveBeenCalledOnce();
    peer.connectionState = 'connected';
    change?.();
    expect(fake.track.enabled).toBe(false);
  });

  it('cannot re-enable a disconnected peer after an app switch', async () => {
    const remove = installWallTalkGuard(document);
    try {
      const fake = await liveListening();
      const peer = fake.peer();
      peer.connectionState = 'disconnected';
      const change = peer.onconnectionstatechange;
      change?.();
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
      peer.connectionState = 'connected';
      change?.();
      await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
      expect(phase()).toBe('idle');
      expect(fake.track.enabled).toBe(false);
      expect(fake.track.stop).toHaveBeenCalledOnce();
      expect(fake.getUserMedia).toHaveBeenCalledOnce();
    } finally { remove(); }
  });

  it('reports an initially muted track as missing capture instead of a provider refusal', async () => {
    const fake = await offered();
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
    await settle();
    fake.track.muted = true;
    fake.socket().server({type: 'live_ready', ...identity});
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
    expect(useWallTalk.getState().failure).toBe(FAILURE.micUnavailable);
    expect(fake.track.stop).toHaveBeenCalledOnce();
    expect(fake.cue).not.toHaveBeenCalled();
  });

  it('overlaps 320 ms of local ICE with a 450 ms wall handshake without advancing the listening gate', async () => {
    const fake = setup();
    const started = Date.now();
    // Simulate ordinary full gathering, including a late candidate on a second interface.
    const create = fake.deps.createPeer.bind(fake.deps);
    fake.deps.createPeer = () => {
      const pc = create();
      if (!pc) throw new Error('test peer unavailable');
      const describe = pc.setLocalDescription.bind(pc);
      pc.setLocalDescription = async description => {
        await describe(description);
        setTimeout(() => { fake.peer().gathered(); }, 320);
      };
      return pc;
    };
    holdToTalk('kokken', fake.deps);
    await vi.advanceTimersByTimeAsync(350);
    fake.socket().open();
    expect(sent(fake, 'live_offer')).toHaveLength(0);
    fake.socket().server({type: 'hello'});
    await vi.advanceTimersByTimeAsync(100);
    expect(sent(fake, 'wake')).toHaveLength(1);
    expect(sent(fake, 'live_offer')).toHaveLength(0);
    fake.socket().server({type: 'live_offer_request', attempt_id: 'a1', connection_id: CONNECTION});
    await settle();
    while (!sent(fake, 'live_offer').length && Date.now() - started < 900) {
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(sent(fake, 'live_offer')).toHaveLength(1);
    const offeredAt = Date.now() - started;
    expect(fake.peers).toHaveLength(1);
    expect(fake.track.enabled).toBe(false);
    expect(phase()).toBe('starting');
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
    await vi.advanceTimersByTimeAsync(500);
    fake.peer().channels[0]?.event({type: 'session.started', session: {id: 's1'}});
    expect(fake.cue).not.toHaveBeenCalled();
    fake.socket().server({type: 'live_ready', ...identity});
    expect(phase()).toBe('listening');
    expect([offeredAt, Date.now() - started]).toEqual([450, 950]);
    expect(fake.cue).toHaveBeenCalledOnce();
  });

  it('closes unused local negotiation on stop, preserving a fresh retry', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    const pending = fake.peer();
    expect(pending.iceGatheringState).toBe('gathering');
    expect(fake.track.enabled).toBe(false);
    stopWallTalk();
    expect(pending.closed).toBe(true);
    expect(pending.channels[0]?.close).toHaveBeenCalledOnce();
    expect(fake.track.stop).toHaveBeenCalledOnce();
    const retry = await liveListening();
    pending.gathered();
    await vi.advanceTimersByTimeAsync(ICE_TIMEOUT_MS);
    expect(sent(fake, 'live_offer')).toHaveLength(0);
    expect(sent(fake, 'wake')).toHaveLength(0);
    expect(sent(retry, 'live_offer')).toHaveLength(1);
    // The retry is live: this peer measures a voice, so Chad is speaking.
    expect(phase()).toBe('speaking');
  });

  it('ignores a local offer promise resolved after the wall was hidden', async () => {
    const fake = setup();
    const pc = new FakePeer();
    let finishOffer: (() => void) | undefined;
    pc.createOffer = () => new Promise(resolve => {
      finishOffer = () => { resolve({type: 'offer', sdp: 'v=0 stale'}); };
    });
    fake.deps.createPeer = () => pc;
    const remove = installWallTalkGuard(document);
    try {
      holdToTalk('kokken', fake.deps);
      await settle();
      fake.socket().open();
      fake.socket().server({type: 'hello'});
      fake.socket().server({type: 'live_offer_request', attempt_id: 'a1', connection_id: CONNECTION});
      window.dispatchEvent(new Event('pagehide'));
      expect(finishOffer).toBeDefined();
      finishOffer?.();
      await settle();
      expect(pc.localDescription).toBeNull();
      expect(pc.closed).toBe(true);
      expect(sent(fake, 'live_offer')).toHaveLength(0);
      expect(fake.track.stop).toHaveBeenCalledOnce();
      expect(phase()).toBe('idle');
    } finally { remove(); }
  });

  it('counts only gathering after the local description towards the WebKit fallback', async () => {
    const fake = setup();
    const pc = new FakePeer();
    const describe = pc.setLocalDescription.bind(pc);
    pc.setLocalDescription = async description => {
      await new Promise(resolve => setTimeout(resolve, 120));
      await describe(description);
    };
    fake.deps.createPeer = () => pc;
    holdToTalk('kokken', fake.deps);
    await vi.advanceTimersByTimeAsync(120 + 750);
    const sdp = 'v=0\r\na=candidate:1 1 UDP 2113937151 192.0.2.1 5555 typ host\r\n';
    pc.localDescription = {sdp};
    fake.socket().open();
    fake.socket().server({type: 'hello'});
    fake.socket().server({type: 'live_offer_request', attempt_id: 'a1', connection_id: CONNECTION});
    await vi.advanceTimersByTimeAsync(ICE_TIMEOUT_MS - 750 - 1);
    expect(sent(fake, 'live_offer')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent(fake, 'live_offer')).toEqual([{type: 'live_offer', attempt_id: 'a1', sdp, microphone: true}]);
    expect(fake.track.enabled).toBe(false);
    expect(phase()).toBe('starting');
    pc.gathered();
    await vi.advanceTimersByTimeAsync(750);
    expect(sent(fake, 'live_offer')).toHaveLength(1);
  });

  it('preserves the full timeout after the offer request when WebKit has no usable candidate', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    await vi.advanceTimersByTimeAsync(750);
    fake.peer().localDescription = {sdp: 'v=0\r\na=candidate:1 1 TCP 2113937151 192.0.2.1 5555 typ host\r\n'};
    fake.socket().open();
    fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
    await settle();
    fake.socket().server({type: 'live_offer_request', attempt_id: 'a1', connection_id: CONNECTION});
    await vi.advanceTimersByTimeAsync(ICE_TIMEOUT_MS - 1);
    expect(sent(fake, 'live_fault')).toEqual([]);
    expect(phase()).toBe('starting');
    await vi.advanceTimersByTimeAsync(1);
    expect(sent(fake, 'live_offer')).toEqual([]);
    expect(sent(fake, 'live_fault')).toHaveLength(1);
    expect(phase()).toBe('failed');
    expect(useWallTalk.getState().failure).toBe(FAILURE.network);
  });

  it('sends one usable local offer when ICE has candidates but WebKit never reports complete', async () => {
    const fake = setup();
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello'});
    fake.socket().server({type: 'live_offer_request', attempt_id: 'a1', connection_id: CONNECTION});
    await settle();
    const sdp = 'v=0\r\na=candidate:1 1 UDP 2113937151 192.0.2.1 5555 typ host\r\n';
    fake.peer().localDescription = {sdp};
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent(fake, 'live_offer')).toHaveLength(1);
    fake.peer().gathered();
    await settle();
    expect(sent(fake, 'live_offer')).toEqual([{type: 'live_offer', attempt_id: 'a1', sdp, microphone: true}]);
    expect(fake.track.enabled).toBe(false);
    expect(phase()).toBe('starting');
  });

  it('a wall without WebRTC tells the engine at once and says the microphone cannot be used here', async () => {
    const fake = await offered({webrtc: false});
    expect(sent(fake, 'live_fault')).toEqual([{type: 'live_fault', attempt_id: 'a1', provider_session_id: null,
      generation: null}]);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.micUnavailable});
    expect(fake.track.stop).toHaveBeenCalled();
  });

  it('an answer or readiness for another attempt or socket is ignored', async () => {
    const fake = await offered();
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity, attempt_id: 'other'});
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity, connection_id: 'other'});
    await settle();
    expect(fake.peer().remote).toBeNull();
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
    await settle();
    fake.socket().server({type: 'live_ready', ...identity, generation: 2});
    expect(fake.track.enabled).toBe(false);
    expect(phase()).toBe('starting');
  });

  it('says »Tal nu« with one soft tone exactly when the microphone opens, not before', async () => {
    const fake = await offered();
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...identity});
    await settle();
    fake.peer().channels[0]?.event({type: 'session.started', session: {id: 's1'}});
    // Connecting: busy, silent, and no »speak now« yet.
    expect(talkPill(useWallTalk.getState())).toEqual({state: 'taenker', label: 'Et øjeblik…'});
    expect(fake.cue).not.toHaveBeenCalled();
    fake.socket().server({type: 'live_ready', ...identity});
    expect(fake.track.enabled).toBe(true);
    expect(talkPill(useWallTalk.getState())).toEqual({state: 'lytter', label: 'Tal nu'});
    expect(fake.cue).toHaveBeenCalledTimes(1);
    expect(fake.cue).toHaveBeenCalledWith(fake.context);
    // Later turns of the same talk listen without a tone.
    fake.socket().server({type: 'state', state: 'LISTENING', connection_id: CONNECTION});
    fake.socket().server({type: 'state', state: 'AI_SPEAKING', connection_id: CONNECTION});
    fake.socket().server({type: 'state', state: 'LISTENING', connection_id: CONNECTION});
    expect(fake.cue).toHaveBeenCalledTimes(1);
  });

  it('a tone that cannot play never stops the talk', async () => {
    const fake = setup();
    fake.cue.mockImplementation(() => {
      throw new Error('no audio');
    });
    holdToTalk('kokken', fake.deps);
    await settle();
    fake.socket().open();
    fake.socket().server({type: 'hello', protocol: 2, rate: 24000});
    await settle();
    fake.socket().server({type: 'mic', on: true});
    await settle();
    expect(phase()).toBe('listening');
    expect(fake.cue).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('a provider rotation resumes with the previous microphone setting (muted=%s)', async muted => {
    const fake = await liveListening();
    if (muted) toggleWallMicMute();
    fake.socket().server({type: 'live_hold', rotation_token: 'r1', ...identity});
    fake.socket().server({type: 'state', state: 'LISTENING'});
    expect(phase()).toBe('starting');
    expect(fake.track.enabled).toBe(false);
    expect(fake.track.stop).not.toHaveBeenCalled();
    expect(sent(fake, 'live_held')).toEqual([{type: 'live_held', rotation_token: 'r1', capture_held: true,
      attempt_id: 'a1', provider_session_id: 's1', generation: 1}]);
    // An offer request for a hold the wall never saw is not answered.
    fake.socket().server({type: 'live_offer_request', attempt_id: 'a2', rotation_token: 'r-unknown',
      connection_id: CONNECTION});
    await settle();
    expect(fake.peers).toHaveLength(1);
    fake.socket().server({type: 'live_offer_request', attempt_id: 'a2', rotation_token: 'r1',
      connection_id: CONNECTION});
    await settle();
    expect(fake.peer(0).closed).toBe(true);
    fake.peer(1).gathered();
    await settle();
    expect(sent(fake, 'live_offer').at(-1)).toMatchObject({attempt_id: 'a2', microphone: true});
    const next = {attempt_id: 'a2', connection_id: CONNECTION, provider_session_id: 's2', generation: 2};
    fake.socket().server({type: 'live_answer', sdp: 'v=0 answer', ...next});
    await settle();
    fake.socket().server({type: 'live_ready', ...next});
    expect(fake.track.enabled).toBe(!muted);
    expect(!!useWallTalk.getState().muted).toBe(muted);
    expect(sent(fake, 'live_resumed')).toEqual([{type: 'live_resumed', rotation_token: 'r1', capture_ready: true,
      attempt_id: 'a2', provider_session_id: 's2', generation: 2}]);
    expect(phase()).toBe('listening');
  });

  it('does not stay thinking indefinitely if IDLE is lost after the final stop', async () => {
    const fake = await liveListening();
    fake.socket().server({type: 'live_stop', ...identity});
    await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.lost});
    expect(sent(fake, 'live_stopped')).toHaveLength(1);
    expect(sent(fake, 'wake')).toHaveLength(1);
  });

  it('the engine’s live_stop closes the peer and the microphone and is answered exactly', async () => {
    const fake = await liveListening();
    fake.socket().server({type: 'live_stop', ...identity});
    expect(fake.peer().closed).toBe(true);
    expect(fake.track.stop).toHaveBeenCalled();
    expect(sent(fake, 'live_stopped')).toEqual([{type: 'live_stopped', attempt_id: 'a1', provider_session_id: 's1',
      generation: 1, rotation_token: null, tracks_stopped: true, peer_closed: true}]);
    fake.socket().server({type: 'state', state: 'IDLE', connection_id: CONNECTION});
    expect(phase()).toBe('idle');
  });

  it('a conversation the engine accepted and closed before it listened is said as not started', async () => {
    const fake = await offered();
    const wake = fake.socket().json().find(message => message.type === 'wake');
    fake.socket().server({type: 'command_result', command_id: wake?.command_id, status: 'accepted'});
    fake.socket().server({type: 'state', state: 'IDLE', connection_id: CONNECTION});
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.refused});
    expect(fake.peer().closed).toBe(true);
  });

  it('a Live start that never listens is given up after LIVE_START_TIMEOUT_MS', async () => {
    const fake = await offered();
    await vi.advanceTimersByTimeAsync(LIVE_START_TIMEOUT_MS);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: FAILURE.refused});
    expect(fake.peer().closed).toBe(true);
    expect(fake.track.stop).toHaveBeenCalled();
  });
});

describe('the Live stats the engine reads', () => {
  it('observes exactly one advancing row and says unknown otherwise', () => {
    const row = {type: 'media-source', kind: 'audio', id: 'x', timestamp: 10, totalAudioEnergy: 1,
      totalSamplesDuration: 2, audioLevel: 3};
    const first = liveAudioStats(stats([row]), 'media-source', null);
    expect(first.row).toEqual({status: 'observed', stats_timestamp_ms: 10, total_audio_energy: 1,
      total_samples_duration: 2, audio_level: null, source_generation: 1});
    expect(liveAudioStats(stats([row]), 'media-source', first.mark).row).toEqual({status: 'unknown',
      reason: 'nonadvancing_stats'});
    expect(liveAudioStats(stats([row, row]), 'media-source', null).row.status).toBe('unknown');
    expect(liveAudioStats(null, 'media-source', null).row.status).toBe('unknown');
    expect(liveAudioStats(stats([{...row, totalAudioEnergy: Number.NaN}]), 'media-source', null).row)
      .toEqual({status: 'unknown', reason: 'missing_stats_fields'});
    expect(liveAudioStats(stats([{...row, id: 'y', timestamp: 11}]), 'media-source', first.mark).row)
      .toMatchObject({status: 'observed', source_generation: 2});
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

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  browserDeps, FAILURE_SHOW_MS, holdToTalk, resetWallTalk, restFailure, START_TIMEOUT_MS, stopWallTalk, useWallTalk,
} from './wall-talk';
import type {SocketLike, TalkDeps} from './wall-talk';

const report = vi.hoisted(() => vi.fn());
vi.mock('../lib/diagnostics/faults', () => ({recordFault: report}));

// Simulated capture, clock and relay. No real devices, audio context, network or samples.
function fixture() {
  const socket: SocketLike = {
    binaryType: '', readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null,
    send: vi.fn(), close: vi.fn(),
  };
  const track = {readyState: 'live', enabled: true, getSettings: () => ({}), stop: vi.fn()};
  const stream = {getTracks: () => [track], getAudioTracks: () => [track]} as unknown as MediaStream;
  const deps: TalkDeps = {
    now: Date.now,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>); },
    signPath: () => Promise.resolve('/test?secret=redacted'),
    base: () => 'https://example.invalid/',
    openSocket: () => socket,
    getUserMedia: () => Promise.resolve(stream),
    createAudioContext: () => ({state: 'running', resume: () => Promise.resolve(),
      createBuffer: vi.fn(), createBufferSource: () => ({connect: vi.fn(), start: vi.fn()}),
    } as unknown as AudioContext),
    createPeer: () => null, createSpeaker: () => null,
    fetch: vi.fn(), capture: () => Promise.resolve(vi.fn()),
  };
  const send = (message: Record<string, unknown>) => { socket.onmessage?.({data: JSON.stringify(message)}); };
  const state = (name: string) => { send({type: 'state', state: name}); };
  const close = (code: number, reason = '') => { socket.onclose?.({code, reason}); };
  const start = async () => {
    holdToTalk('private-room', deps);
    await vi.advanceTimersByTimeAsync(0);
  };
  const listen = async () => {
    send({type: 'hello'});
    send({type: 'mic', on: true});
    state('LISTENING');
    await vi.advanceTimersByTimeAsync(0);
    expect(useWallTalk.getState().phase).toBe('listening');
  };
  return {deps, start, send, state, close, listen};
}

describe('Wall talk outcome reporting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    report.mockClear();
  });
  afterEach(() => {
    stopWallTalk();
    resetWallTalk();
    vi.useRealTimers();
  });

  it('blocks plain HTTP before requesting capture or a signed session, and rechecks on the next hold', () => {
    const page = {isSecureContext: false};
    const {deps} = fixture();
    const media = vi.spyOn(deps, 'getUserMedia');
    const sign = vi.spyOn(deps, 'signPath');
    const audio = vi.spyOn(deps, 'createAudioContext');
    const source = Object.assign(browserDeps(page as Window & typeof globalThis), deps);
    holdToTalk('private-room', source);
    expect(useWallTalk.getState().failure).toBe('Mikrofon kræver HTTPS');
    expect(report.mock.calls).toEqual([['talk', 'blocked', 0]]);
    for (const spy of [media, sign, audio]) expect(spy).not.toHaveBeenCalled();
    page.isSecureContext = true;
    holdToTalk('private-room', source);
    expect(media).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it('reports one established talk with time to listening, not the length of the conversation', async () => {
    const {start, send, state, close} = fixture();
    await start();
    send({type: 'hello'});
    send({type: 'command_result', command_id: 'wall-private', status: 'accepted'});
    state('THINKING');
    expect(report).not.toHaveBeenCalled();
    vi.advanceTimersByTime(137);
    send({type: 'mic', on: true});
    state('LISTENING');
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(550);
    state('AI_SPEAKING');
    state('LOUNGE_WINDOW');
    state('IDLE');
    close(1000);
    expect(report.mock.calls).toEqual([['talk', 'ok', 137]]);
  });

  it('ignores stop, second hold and takeover, including after listening', async () => {
    const {start, deps, close, listen} = fixture();
    await start();
    holdToTalk('private-room', deps);
    await start();
    await listen();
    stopWallTalk();
    await start();
    close(4409);
    vi.advanceTimersByTime(60_000);
    expect(report).not.toHaveBeenCalled();
  });

  it('times out just once even if a late close follows', async () => {
    const {start, close} = fixture();
    await start();
    vi.advanceTimersByTime(START_TIMEOUT_MS);
    close(4503);
    expect(report.mock.calls).toEqual([['talk', 'timeout', START_TIMEOUT_MS]]);
  });

  it('does not mistake acceptance followed by IDLE for an established talk', async () => {
    const {start, send, state} = fixture();
    await start();
    send({type: 'command_result', command_id: 'wall-private', status: 'accepted'});
    state('IDLE');
    expect(report.mock.calls).toEqual([['talk', 'rejected', 0]]);
  });

  it('reports no room, access denial and unavailable signing without room names or error strings', async () => {
    const {deps, start} = fixture();
    holdToTalk(null, deps);
    deps.getUserMedia = () => Promise.reject(new DOMException('private details', 'NotAllowedError'));
    await start();
    const other = fixture();
    other.deps.signPath = () => Promise.resolve(null);
    await other.start();
    expect(report.mock.calls).toEqual([['talk', 'not_sent', 0], ['talk', 'policy', 0], ['talk', 'unavailable', 0]]);
  });

  it.each([[4408, 'timeout'], [4503, 'unavailable'], [4404, 'rejected'], [1009, 'unreadable']] as const)(
    'keeps relay code %i private', async (code, result) => {
      const {start, close} = fixture();
      await start();
      close(code);
      expect(report.mock.calls).toEqual([['talk', result, 0]]);
    });

  it('says that a dropped link ended the conversation', async () => {
    const {start, listen, close} = fixture();
    await start();
    await listen();
    vi.advanceTimersByTime(180);
    close(1006);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: 'Forbindelsen blev afbrudt'});
    expect(report.mock.calls).toEqual([['talk', 'offline', 180]]);
  });

  it('ignores a late failure after stopping while an access prompt is open', async () => {
    const {deps} = fixture();
    deps.getUserMedia = () => Promise.reject(new Error('private details'));
    holdToTalk('private-room', deps);
    stopWallTalk();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(report).not.toHaveBeenCalled();
  });

  it('does not lose a reply failure when the relay closes normally', async () => {
    const {start, send, listen, close} = fixture();
    await start();
    await listen();
    send({type: 'play', url: '/unexpected-private-path', playback_id: 'private-id'});
    close(1000);
    expect(report.mock.calls).toEqual([['talk', 'error', 0]]);
  });

  it('does not report a clean end when the engine reported a failure after listening', async () => {
    const {start, send, state, listen} = fixture();
    await start();
    await listen();
    send({type: 'error', error: 'private server text', code: 'untrusted value'});
    state('IDLE');
    expect(report.mock.calls).toEqual([['talk', 'error', 0]]);
  });

  it.each([
    ['no_credit', 'Saldoen hos OpenAI er brugt.', true],
    ['missing_key', 'Nøglen til OpenAI mangler. Tilføj den i PodVoice.', true],
    ['invalid_key', 'Nøglen til OpenAI blev afvist. Ret den i PodVoice.', true],
    ['provider_down', 'Taletjenesten er nede lige nu. Prøv om lidt.', false],
    ['starting', 'PodVoice starter. Vent et øjeblik', false],
    ['private new code', 'Samtalen kunne ikke starte', false],
  ])('says why the talk cannot start: %s', async (code, failure, stands) => {
    const {deps, start, send, close} = fixture();
    await start();
    send({type: 'hello'});
    send({type: 'error', code, error: 'private server text'});
    send({type: 'command_result', command_id: 'wall-private', status: 'rejected'});
    close(1000);
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure});
    vi.advanceTimersByTime(FAILURE_SHOW_MS);
    expect(useWallTalk.getState().phase).toBe(stands ? 'failed' : 'idle');
    vi.advanceTimersByTime(3_600_000);
    expect(useWallTalk.getState().phase).toBe(stands ? 'failed' : 'idle');
    // The next press tries again at once.
    holdToTalk('private-room', deps);
    expect(useWallTalk.getState()).toEqual({phase: 'starting', failure: null});
  });

  it('lets a standing reason go when the user moves on, and only that', async () => {
    const {start, send} = fixture();
    await start();
    restFailure();
    expect(useWallTalk.getState().phase).toBe('starting');
    send({type: 'error', code: 'no_credit'});
    restFailure();
    expect(useWallTalk.getState()).toEqual({phase: 'idle', failure: null});
  });

  it.each([['starting', 'PodVoice starter. Vent et øjeblik'], ['', 'PodVoice svarer ikke']])(
    'tells a PodVoice on its way up from one that is gone (%s)', async (reason, failure) => {
      const {start, close} = fixture();
      await start();
      close(4503, reason);
      expect(useWallTalk.getState()).toEqual({phase: 'failed', failure});
    });

  it.each([
    ['no_credit', 'Saldoen hos OpenAI er brugt.'], ['provider_down', 'Taletjenesten er nede lige nu. Prøv om lidt.'],
    [undefined, 'Samtalen blev afbrudt'],
  ])('says so when a conversation breaks (%s), and the next press starts a new one', async (code, failure) => {
    const {deps, start, send, state, listen} = fixture();
    await start();
    await listen();
    send({type: 'mic', on: false});
    send({type: 'error', code, error: 'private server text'});
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure});
    state('CLOSING');
    state('THINKING');
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure});
    holdToTalk('private-room', deps);
    expect(useWallTalk.getState().phase).toBe('starting');
    expect(report.mock.calls).toEqual([['talk', 'error', 0]]);
  });

  it('keeps the reason through the engine\u2019s own close', async () => {
    const {start, send, state, listen} = fixture();
    await start();
    await listen();
    send({type: 'error'});
    expect(useWallTalk.getState().phase).toBe('listening');
    state('IDLE');
    expect(useWallTalk.getState()).toEqual({phase: 'failed', failure: 'Samtalen blev afbrudt'});
    vi.advanceTimersByTime(FAILURE_SHOW_MS);
    expect(useWallTalk.getState().phase).toBe('idle');
  });

  it('forgets a fault the conversation got over', async () => {
    const {start, send, state, listen} = fixture();
    await start();
    await listen();
    send({type: 'error'});
    state('LISTENING');
    state('IDLE');
    expect(useWallTalk.getState().phase).toBe('idle');
  });
});

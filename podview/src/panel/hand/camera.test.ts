import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {MockInstance} from 'vitest';
import {FIRST_MS, HandCamera, NO_HAND_MS, onPanelAway, OTHER_ENGINE_MS, STALLED_MS} from './camera';
import type {CameraParts, Frame} from './camera';
import type {SeenHand} from './engine';
import type {HandModel} from './model';

// A camera track that can be taken, muted and stopped as iPadOS does it.
class Track extends EventTarget {
  muted = false;
  readonly label = 'Front Ultra Wide Camera';
  readonly stop = vi.fn();
  readonly getSettings = () => ({width: 1920, height: 1440, deviceId: 'wide', facingMode: 'user'});
  readonly getCapabilities = () => ({});
}
const hand: SeenHand = {score: 0.9, points: []};

let track: Track;
let now: number;
let hands: SeenHand[];
let talking: boolean;
let frames: Frame[];
let picture: ((now: number, about: {captureTime?: number}) => void) | null;
/** How long after the camera took it a picture comes, by the browser's word; null: it says nothing. */
let late: number | null;
let play: MockInstance<HTMLMediaElement['play']>;
let getUserMedia: ReturnType<typeof vi.fn<MediaDevices['getUserMedia']>>;
let load: ReturnType<typeof vi.fn<CameraParts['load']>>;
let closed: string[];
let look: HandModel['look'];
/** How long a look holds the page up. */
let slow: number;

const model = (engine: HandModel['engine']): HandModel =>
  ({engine, pass: vi.fn(), close: () => { closed.push(engine); },
    look: (video, at) => {
      now += slow;
      return look(video, at);
    }});

function make(parts: Partial<CameraParts> = {}) {
  const camera = new HandCamera(frame => { frames.push(frame); },
    {media: {getUserMedia} as unknown as MediaDevices, secure: true, load,
      now: () => now, talking: () => talking, ...parts});
  const {video} = camera;
  play = vi.spyOn(video, 'play').mockResolvedValue();
  Object.defineProperty(video, 'srcObject', {value: null, writable: true});
  Object.defineProperty(video, 'videoWidth', {value: 640, configurable: true});
  Object.defineProperty(video, 'videoHeight', {value: 480});
  Object.assign(video, {requestVideoFrameCallback: (run: NonNullable<typeof picture>) => { picture = run; return 1; }});
  return camera;
}
/** The camera gives a picture every 33 ms. */
const pictures = (ms: number) => {
  for (let t = 0; t < ms; t += 33) {
    now += 33;
    vi.advanceTimersByTime(33);
    const run = picture;
    picture = null;
    run?.(now, late === null ? {} : {captureTime: now - late});
  }
};
const state = (camera: HandCamera) => camera.state.getState();

beforeEach(() => {
  vi.useFakeTimers();
  track = new Track();
  now = 1000;
  hands = [];
  talking = false;
  frames = [];
  picture = null;
  late = null;
  closed = [];
  look = () => hands;
  slow = 0;
  const stream = {getVideoTracks: () => [track], getTracks: () => [track]};
  getUserMedia = vi.fn<MediaDevices['getUserMedia']>().mockResolvedValue(stream as unknown as MediaStream);
  load = vi.fn<CameraParts['load']>(engine => Promise.resolve(model(engine)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('asks for the picture alone, never the microphone', async () => {
  await make().start();
  expect(getUserMedia.mock.calls[0]?.[0]).toMatchObject({audio: false, video: {facingMode: 'user'}});
});

describe('why it is off', () => {
  it.each([
    ['NotAllowedError', 'denied'], ['NotFoundError', 'missing'], ['NotReadableError', 'busy'], ['AbortError', 'busy'],
  ])('%s is %s', async (name, why) => {
    getUserMedia.mockRejectedValue(new DOMException('no', name));
    const camera = make();
    await camera.start();
    expect(state(camera)).toEqual({is: 'off', why});
  });

  it('no secure address, no camera at all, and Chad talking are each their own', async () => {
    const insecure = make({media: undefined, secure: false});
    await insecure.start();
    expect(state(insecure)).toEqual({is: 'off', why: 'https'});
    const none = make({media: undefined});
    await none.start();
    expect(state(none)).toEqual({is: 'off', why: 'missing'});
    talking = true;
    const chad = make();
    await chad.start();
    expect(state(chad)).toEqual({is: 'off', why: 'chad'});
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('a hand finder that does not load gives the camera back', async () => {
    load.mockRejectedValue(new Error('404'));
    const camera = make();
    await camera.start();
    expect(state(camera)).toEqual({is: 'off', why: 'model'});
    expect(track.stop).toHaveBeenCalledOnce();
    expect(load.mock.calls.map(([engine]) => engine)).toEqual(['GPU', 'CPU']);
  });
});

it('closed while iPadOS still asks, the camera that then comes is let go at once', async () => {
  const camera = make();
  const starting = camera.start();
  camera.close();
  await starting;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(state(camera)).toEqual({is: 'off', why: 'new'});
});

it('looks at every picture, and at fewer when nobody has shown a hand for a while', async () => {
  const camera = make();
  await camera.start();
  pictures(20_000);
  await vi.advanceTimersByTimeAsync(0);
  frames = [];
  pictures(1000);
  expect(frames.length).toBeGreaterThanOrEqual(14);
  expect(frames.length).toBeLessThanOrEqual(17);
  hands = [hand];
  pictures(200);
  frames = [];
  pictures(1000);
  expect(frames.length).toBeGreaterThanOrEqual(29);
  expect(camera.pace()).toMatchObject({perSecond: 30, engine: 'CPU'});
});

it('waits while iPadOS mutes it, and goes on by itself', async () => {
  const camera = make();
  await camera.start();
  hands = [hand];
  pictures(300);
  track.dispatchEvent(new Event('mute'));
  expect(state(camera)).toEqual({is: 'on', paused: true});
  // The page forgets the hand at once: nothing is held on to.
  expect(frames.at(-1)?.hands).toEqual([]);
  now += STALLED_MS * 3;
  vi.advanceTimersByTime(STALLED_MS * 3);
  expect(state(camera)).toEqual({is: 'on', paused: true});
  track.dispatchEvent(new Event('unmute'));
  expect(state(camera)).toEqual({is: 'on', paused: false});
});

it('says when a picture was taken only while the browser\'s word for it can be true', async () => {
  await make().start();
  late = 60;
  pictures(100);
  expect(frames.at(-1)).toMatchObject({now, taken: now - 60});
  // Another clock: minutes behind, or ahead.
  for (late of [900_000, -900_000]) {
    pictures(100);
    expect(frames.at(-1)).not.toHaveProperty('taken');
  }
  // One picture that waited behind a slow look does not spoil the next.
  late = 60;
  pictures(100);
  expect(frames.at(-1)).toMatchObject({taken: now - 60});
});

describe('a camera that says yes and then gives no picture', () => {
  const blind = (camera: HandCamera) => {
    Object.defineProperty(camera.video, 'videoWidth', {value: 0, configurable: true});
    // WebKit: play() never answers.
    play.mockReturnValue(new Promise(() => { /* never */ }));
  };

  it('stands in the page, where WebKit plays it, and says what it waits for', async () => {
    const camera = make();
    blind(camera);
    void camera.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(camera.video.isConnected).toBe(true);
    expect(state(camera)).toEqual({is: 'starting', step: 'picture'});
    camera.close();
    expect(camera.video.isConnected).toBe(false);
  });

  it('is asked for the small picture of the first version, and goes on with that', async () => {
    const camera = make();
    blind(camera);
    void camera.start();
    await vi.advanceTimersByTimeAsync(FIRST_MS - 100);
    expect(getUserMedia).toHaveBeenCalledOnce();
    play.mockResolvedValue();
    await vi.advanceTimersByTimeAsync(200);
    expect(getUserMedia.mock.calls.at(-1)?.[0]).toMatchObject({video: {width: {ideal: 640}}});
    expect(state(camera)).toEqual({is: 'on', paused: false});
  });

  it('says so when the small one stays dark too, and the green light goes out', async () => {
    const camera = make();
    blind(camera);
    void camera.start();
    await vi.advanceTimersByTimeAsync(2 * FIRST_MS + 100);
    expect(state(camera)).toEqual({is: 'off', why: 'blank'});
    expect(track.stop).toHaveBeenCalledTimes(2);
  });

  it('looks on every screen picture when the browser never says that a new one came', async () => {
    const screen: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => screen.push(run));
    const camera = make();
    let played = 0;
    Object.defineProperty(camera.video, 'currentTime', {get: () => played});
    await camera.start();
    hands = [hand];
    for (let i = 0; i < 4; i++) {
      played += 1;
      vi.advanceTimersByTime(1000);
    }
    screen.at(-1)?.(now);
    expect(frames.at(-1)?.hands).toEqual([hand]);
    vi.unstubAllGlobals();
  });
});

it('is taken when the track ends, or when no picture comes and nothing says why', async () => {
  const camera = make();
  await camera.start();
  track.dispatchEvent(new Event('ended'));
  expect(state(camera)).toEqual({is: 'off', why: 'taken'});
  await camera.start();
  now += STALLED_MS + 1000;
  vi.advanceTimersByTime(STALLED_MS + 1000);
  expect(state(camera)).toEqual({is: 'off', why: 'taken'});
});

it('stays on when the finder itself holds the page up: that is not a camera without pictures', async () => {
  const camera = make();
  await camera.start();
  // A look on a cold graphics chip: nothing else runs meanwhile, and the check is due right after.
  slow = STALLED_MS * 3;
  pictures(33);
  slow = 0;
  vi.advanceTimersByTime(1000);
  expect(state(camera)).toEqual({is: 'on', paused: false});
  hands = [hand];
  pictures(100);
  expect(frames.at(-1)?.hands).toEqual([hand]);
});

describe('a finder that breaks on the way', () => {
  const broken = () => { throw Error('context lost'); };

  it('is replaced by a new one without a word, and the hand is let go of meanwhile', async () => {
    const camera = make();
    await camera.start();
    hands = [hand];
    pictures(300);
    look = broken;
    pictures(33);
    look = () => hands;
    expect(frames.at(-1)?.hands).toEqual([]);
    expect(closed).toEqual(['GPU']);
    await vi.advanceTimersByTimeAsync(0);
    pictures(100);
    expect(load).toHaveBeenCalledTimes(2);
    expect(state(camera)).toEqual({is: 'on', paused: false});
    expect(frames.at(-1)?.hands).toEqual([hand]);
    expect(track.stop).not.toHaveBeenCalled();
  });

  it('says so when the new one breaks too, and »Prøv igen« begins with another', async () => {
    const camera = make();
    await camera.start();
    look = broken;
    pictures(33);
    await vi.advanceTimersByTimeAsync(0);
    pictures(33);
    expect(state(camera)).toEqual({is: 'off', why: 'broke'});
    expect(track.stop).toHaveBeenCalledOnce();
    look = () => hands;
    hands = [hand];
    await camera.start();
    pictures(100);
    expect(load).toHaveBeenCalledTimes(3);
    expect(frames.at(-1)?.hands).toEqual([hand]);
  });

  it('says the same when no new one will start: it was fetched, so the connection is not to blame', async () => {
    const camera = make();
    await camera.start();
    look = broken;
    load.mockRejectedValue(new Error('no graphics'));
    pictures(33);
    await vi.advanceTimersByTimeAsync(0);
    expect(state(camera)).toEqual({is: 'off', why: 'broke'});
  });
});

it('goes off after three minutes without a hand, not before', async () => {
  const camera = make();
  await camera.start();
  hands = [hand];
  pictures(500);
  hands = [];
  pictures(NO_HAND_MS - 5000);
  expect(state(camera).is).toBe('on');
  pictures(8000);
  expect(state(camera)).toEqual({is: 'off', why: 'nohand'});
  expect(track.stop).toHaveBeenCalledOnce();
});

it('tries the processor once when the graphics chip never finds a hand', async () => {
  const camera = make();
  await camera.start();
  pictures(OTHER_ENGINE_MS + 2000);
  await vi.advanceTimersByTimeAsync(0);
  expect(load.mock.calls.map(([engine]) => engine)).toEqual(['GPU', 'CPU']);
  expect(closed).toEqual(['GPU']);
  pictures(OTHER_ENGINE_MS + 2000);
  expect(load).toHaveBeenCalledTimes(2);
  expect(state(camera).is).toBe('on');
});

it('says that no hand was seen once both have looked, and never again after the first hand', async () => {
  const camera = make();
  await camera.start();
  pictures(OTHER_ENGINE_MS + 2000);
  await vi.advanceTimersByTimeAsync(0);
  pictures(OTHER_ENGINE_MS - 2000);
  expect(state(camera)).toEqual({is: 'on', paused: false});
  pictures(4000);
  expect(state(camera)).toEqual({is: 'on', paused: false, unseen: true});
  hands = [hand];
  pictures(100);
  expect(state(camera)).toEqual({is: 'on', paused: false});
  hands = [];
  pictures(OTHER_ENGINE_MS * 2);
  expect(state(camera)).toEqual({is: 'on', paused: false});
});

it('hears that the panel is left, from its own page and from Home Assistant\'s', () => {
  const page = Object.assign(new EventTarget(), {visibilityState: 'visible'});
  const host = Object.assign(new EventTarget(), {document: page});
  const own = Object.assign(new EventTarget(), {visibilityState: 'visible'});
  const win = Object.assign(new EventTarget(), {document: own, parent: host, frameElement: null});
  const away = vi.fn();
  const stop = onPanelAway(away, win as unknown as Window);
  page.dispatchEvent(new Event('visibilitychange'));
  expect(away).not.toHaveBeenCalled();
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  win.dispatchEvent(new Event('pagehide'));
  expect(away).toHaveBeenCalledTimes(2);
  stop();
  win.dispatchEvent(new Event('pagehide'));
  expect(away).toHaveBeenCalledTimes(2);
});

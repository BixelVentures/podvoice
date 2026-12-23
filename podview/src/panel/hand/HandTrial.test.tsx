import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {resetTapGuard} from '../../ui';
import {closeHandTrial, HAND_HOLD_MS, openHandTrial, useHandTrial} from '../hand-trial';
import {resetNav} from '../nav';
import {enterRest, useRest} from '../Rest';
import {Shell} from '../Shell';
import {useWallTalk} from '../wall-talk';
import {OTHER_ENGINE_MS} from './camera';
import type {SeenHand} from './engine';
import {drawnHand, movement} from './poses';
import type {HandAt, Key} from './poses';

// The hand finder is replaced by drawn hands; the camera by a track that only remembers being stopped.
const finder = vi.hoisted(() => ({hands: [] as unknown[], load: vi.fn(), pass: vi.fn(), closed: vi.fn(),
  broken: false}));
const measured = vi.hoisted(() => vi.fn());
vi.mock('./camera-measure', () => ({measure: measured}));
vi.mock('./model', () => ({
  loadModel: (engine: string) => {
    finder.load(engine);
    return Promise.resolve({engine, pass: finder.pass, close: finder.closed, look: () => {
      if (finder.broken) throw Error('context lost');
      return finder.hands;
    }});
  },
  forgetModelFiles: () => undefined,
}));

const track = Object.assign(new EventTarget(), {muted: false, stop: vi.fn(),
  label: 'Front Ultra Wide Camera', getCapabilities: () => ({}),
  getSettings: () => ({width: 1920, height: 1440, deviceId: 'wide', facingMode: 'user'})});
const getUserMedia = vi.fn();
let picture: (() => void) | null = null;
let clock = 0;
let fake: FakeHass;

const see = (hand: HandAt | null) => {
  finder.hands = hand ? [{side: 'right', score: 0.95, points: drawnHand(hand)} satisfies SeenHand] : [];
};
/** One picture from the camera, 33 ms after the last. */
const frame = () => {
  clock += 33;
  const run = picture;
  picture = null;
  run?.();
};
const frames = (ms: number) => { act(() => { for (let t = 0; t < ms; t += 33) frame(); }); };
const AT = {x: 0.66, y: 0.5, size: 0.16};
const play = (keys: readonly Key[]) => {
  const {at, end} = movement(keys);
  act(() => {
    for (let t = 0; t <= end; t += 33) {
      see(at(t));
      frame();
    }
  });
};
const wake = () => { play([{t: 0, ...AT}, {t: 1200, ...AT}]); };

function mount() {
  fake = createFakeHass({confirmMs: 20});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(<Providers><Shell /></Providers>);
}
const page = () => screen.findByRole('dialog', {name: 'Håndstyring'});
async function start() {
  mount();
  act(openHandTrial);
  const dialog = await page();
  fireEvent.click(await within(dialog).findByRole('button', {name: 'Tænd kamera'}));
  await within(dialog).findByText('Kamera');
  return dialog;
}

// The page is a chunk of its own: fetched before the first test, so none of them waits for the machine to read it.
beforeAll(async () => { await import('./HandTrial'); }, 90_000);

beforeEach(() => {
  resetNav();
  resetTapGuard();
  clock = 1000;
  see(null);
  finder.broken = false;
  track.stop.mockClear();
  getUserMedia.mockReset().mockResolvedValue({getVideoTracks: () => [track], getTracks: () => [track]});
  finder.load.mockClear();
  finder.pass.mockClear();
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'mediaDevices', {value: {getUserMedia}, configurable: true});
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  Object.assign(HTMLVideoElement.prototype,
    {requestVideoFrameCallback: (run: () => void) => { picture = run; return 1; }});
  const video = HTMLVideoElement.prototype;
  Object.defineProperty(video, 'srcObject', {value: null, writable: true, configurable: true});
  Object.defineProperty(video, 'videoWidth', {value: 640, configurable: true});
  Object.defineProperty(video, 'videoHeight', {value: 480, configurable: true});
});
afterEach(() => {
  act(() => {
    closeHandTrial();
    useWallTalk.setState({phase: 'idle', failure: null});
    useRest.setState({active: false, mounted: false});
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('is reached by holding the version line for a second; a tap or a scroll there does nothing', async () => {
  const user = userEvent.setup();
  mount();
  await user.click(screen.getByRole('button', {name: /Skærm og enhed$/}));
  const sheet = await screen.findByRole('dialog', {name: 'Skærm og enhed'});
  await user.click(within(sheet).getByRole('button', {name: 'Om skærmen'}));
  const line = await within(sheet).findByText('Version');
  vi.useFakeTimers();
  try {
    fireEvent.pointerDown(line, {clientX: 10, clientY: 10});
    vi.advanceTimersByTime(HAND_HOLD_MS - 100);
    fireEvent.pointerUp(line);
    vi.advanceTimersByTime(2000);
    fireEvent.pointerDown(line, {clientX: 10, clientY: 10});
    fireEvent.pointerMove(line, {clientX: 10, clientY: 60});
    vi.advanceTimersByTime(2000);
    expect(useHandTrial.getState().open).toBe(false);
    fireEvent.pointerDown(line, {clientX: 10, clientY: 10});
    act(() => { vi.advanceTimersByTime(HAND_HOLD_MS); });
    expect(useHandTrial.getState().open).toBe(true);
    fireEvent.pointerUp(document.body);
  } finally {
    vi.useRealTimers();
  }
  await page();
  await waitFor(() => { expect(screen.queryByRole('dialog', {name: 'Skærm og enhed'})).toBeNull(); });
  // Opening it is not turning the camera on.
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(finder.load).not.toHaveBeenCalled();
});

describe('the camera', () => {
  it('goes on with one key and off the moment the page closes', async () => {
    const dialog = await start();
    expect(getUserMedia).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole('button', {name: 'Luk'}));
    expect(track.stop).toHaveBeenCalledOnce();
    await waitFor(() => { expect(screen.queryByRole('dialog', {name: 'Håndstyring'})).toBeNull(); });
    expect(finder.closed).toHaveBeenCalled();
  });

  it('gives way to Chad, and says so', async () => {
    const dialog = await start();
    act(() => { useWallTalk.setState({phase: 'listening'}); });
    expect(track.stop).toHaveBeenCalledOnce();
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/^Chad bruger mikrofonen/);
  });

  it('is off, and the page closed, when the screen goes to Ro', async () => {
    await start();
    act(() => { enterRest(); });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(useHandTrial.getState().open).toBe(false);
  });

  it('is off when PodView is left, and a tap turns it on again', async () => {
    const dialog = await start();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(await within(dialog).findByText('Det slukkede, da du forlod PodView.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', {name: 'Tænd kamera'}));
    await within(dialog).findByText('Kamera');
  });

  it('says when the finder broke for good, and a tap begins with a new one', async () => {
    const dialog = await start();
    finder.broken = true;
    frames(33);
    await act(async () => { await Promise.resolve(); });
    frames(33);
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('Den kunne ikke komme i gang igen af sig selv.');
    expect(within(dialog).getByRole('heading', {name: 'Håndstyringen gik i stå'})).toBeTruthy();
    finder.broken = false;
    fireEvent.click(within(dialog).getByRole('button', {name: 'Prøv igen'}));
    await within(dialog).findByText('Kamera');
  });

  it('says that it has seen no hand yet once both ways have looked, until it sees one', async () => {
    vi.useFakeTimers({toFake: ['setInterval', 'clearInterval']});
    try {
      const dialog = await start();
      const wait = async (seconds: number) => {
        for (let i = 0; i < seconds; i++) {
          frames(1000);
          await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
        }
      };
      const line = 'Har ikke set en hånd endnu. Kom lidt tættere på.';
      await wait(OTHER_ENGINE_MS / 1000 + 5);
      expect(within(dialog).queryByText(line)).toBeNull();
      await wait(OTHER_ENGINE_MS / 1000);
      expect(within(dialog).getByText(line)).toBeTruthy();
      wake();
      expect(await within(dialog).findByText('Knib for pause, løft for lyd')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refused, it says where to allow it and offers to try again', async () => {
    getUserMedia.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    mount();
    act(openHandTrial);
    const dialog = await page();
    fireEvent.click(await within(dialog).findByRole('button', {name: 'Tænd kamera'}));
    expect(await within(dialog).findByRole('heading', {name: 'Kameraet er ikke tilladt'})).toBeTruthy();
    expect(within(dialog).getByRole('button', {name: 'Prøv igen'})).toBeTruthy();
  });

  it('says that it waits while something else mutes it', async () => {
    const dialog = await start();
    act(() => { track.dispatchEvent(new Event('mute')); });
    expect(await within(dialog).findByText('Kamera på pause')).toBeTruthy();
    act(() => { track.dispatchEvent(new Event('unmute')); });
    expect(await within(dialog).findByText('Kamera')).toBeTruthy();
    expect(track.stop).not.toHaveBeenCalled();
  });
});

describe('practising', () => {
  const player = (dialog: HTMLElement, name: string) =>
    within(dialog).findByRole('button', {name, hidden: true});

  it('says what to do, in one short line', async () => {
    const dialog = await start();
    expect(within(dialog).getByRole('status').textContent).toBe('Hold en åben hånd op');
    wake();
    expect(await within(dialog).findByText('Knib for pause, løft for lyd')).toBeTruthy();
  });

  it('a pinch stops the music there and nothing in the house', async () => {
    const dialog = await start();
    const calls = fake.calls.length;
    wake();
    await player(dialog, 'Pause');
    play([{t: 0, ...AT}, {t: 110, ...AT, pose: 'pinch'}, {t: 400, ...AT, pose: 'pinch'}, {t: 510, ...AT},
      {t: 1500, ...AT}]);
    expect(await player(dialog, 'Afspil')).toBeTruthy();
    expect(fake.calls).toHaveLength(calls);
  });

  it('is only for hands: a finger or the keyboard reaches none of it', async () => {
    const dialog = await start();
    expect((await player(dialog, 'Pause')).closest('[inert]')).toBeTruthy();
  });

  it('asks a hand that was lost far away to come closer', async () => {
    const dialog = await start();
    play([{t: 0, ...AT, size: 0.05}, {t: 400, ...AT, size: 0.05}]);
    see(null);
    frames(800);
    expect(await within(dialog).findByText('Kom lidt tættere på')).toBeTruthy();
  });

  it('lets one choose how far a nudge must go, and remembers it while the page is open', async () => {
    const dialog = await start();
    const large = () => within(dialog).findByRole('radio', {name: 'Store'});
    fireEvent.click(await large());
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    fireEvent.click(await within(dialog).findByRole('button', {name: 'Tænd kamera'}));
    expect((await large()).getAttribute('aria-checked')).toBe('true');
  });
});

it('a hand that only hangs there is left alone, so the raised one can be found', async () => {
  await start();
  play([{t: 0, ...AT, pose: 'fist'}, {t: 1500, ...AT, pose: 'fist'}]);
  expect(finder.pass).not.toHaveBeenCalled();
  play([{t: 0, ...AT, pose: 'fist'}, {t: 1000, ...AT, pose: 'fist'}]);
  expect(finder.pass).toHaveBeenCalledOnce();
});

describe('»Mål kameraet«', () => {
  const LINES = [{name: 'Center Stage', value: 'fra (zoom 2 gav 50 %)'}, {name: 'iPad', value: '1180×820'}];
  const press = async () => {
    mount();
    act(openHandTrial);
    const dialog = await page();
    fireEvent.click(await within(dialog).findByRole('button', {name: 'Mål kameraet'}));
    return dialog;
  };

  it('is one tap: it says what to do, and ends with one list to take a picture of', async () => {
    let done: (lines: typeof LINES) => void = () => undefined;
    measured.mockImplementation(({say}: {say: (now: object) => void}) => {
      say({title: 'Stå stille et øjeblik', text: '', part: 0.1});
      return new Promise<typeof LINES>(resolve => { done = resolve; });
    });
    const dialog = await press();
    await within(dialog).findByText('Stå stille et øjeblik');
    await act(async () => { done(LINES); await Promise.resolve(); });
    await within(dialog).findByText('fra (zoom 2 gav 50 %)');
    fireEvent.click(within(dialog).getByRole('button', {name: 'Færdig'}));
    await within(dialog).findByRole('button', {name: 'Tænd kamera'});
  });

  it('ends at once when the page closes, and says so when the camera is refused', async () => {
    let signal: AbortSignal | undefined;
    measured.mockImplementation((parts: {signal: AbortSignal}) => {
      signal = parts.signal;
      return new Promise(() => undefined);
    });
    await press();
    await waitFor(() => { expect(signal).toBeDefined(); });
    act(closeHandTrial);
    expect(signal?.aborted).toBe(true);
    await waitFor(() => { expect(screen.queryByRole('dialog', {name: 'Håndstyring'})).toBeNull(); });
    measured.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
    act(openHandTrial);
    const dialog = await page();
    fireEvent.click(await within(dialog).findByRole('button', {name: 'Mål kameraet'}));
    await within(dialog).findByText('Kameraet er ikke tilladt');
  });
});

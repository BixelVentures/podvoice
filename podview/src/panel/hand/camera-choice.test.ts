import {beforeEach, expect, it, vi} from 'vitest';
import {openFront} from './camera-choice';

// An iPad with one lens in front, which iPadOS offers as two cameras: the whole picture and a crop of it.
interface Asked {facingMode?: string; deviceId?: {exact: string}; width?: {ideal: number}; height?: {ideal: number}}
const NAMES: Record<string, string> = {crop: 'Kamera foran', wide: 'Ultravidvinkelkamera foran', back: 'Kamera bagpå'};
let first: string;
let refused: string[];
let largest: number;
let zoom: number;
let asked: string[];
let running: number;

const open = (id: string, wish: Asked) => {
  running += 1;
  let height = Math.min(wish.height?.ideal ?? 480, largest);
  // Above what the lens can do in 4:3, iPadOS answers with its nearest: 16:9.
  let width = (wish.height?.ideal ?? 480) > largest ? largest * 16 / 9 : height * 4 / 3;
  const track = {
    label: NAMES[id], stop: () => { running -= 1; },
    getSettings: () => ({width, height, deviceId: id, zoom, facingMode: id === 'back' ? 'environment' : 'user'}),
    getCapabilities: () => ({zoom: {min: 1, max: 4}}),
    applyConstraints: (next: Asked & {advanced?: {zoom: number}[]}) => {
      zoom = next.advanced?.[0]?.zoom ?? zoom;
      if ((next.height?.ideal ?? 0) <= largest) {
        height = next.height?.ideal ?? height;
        width = height * 4 / 3;
      }
      return Promise.resolve();
    },
  };
  return {getTracks: () => [track], getVideoTracks: () => [track]} as unknown as MediaStream;
};
const media = {
  enumerateDevices: () => Promise.resolve(Object.keys(NAMES).map(id => ({kind: 'videoinput', deviceId: id,
    label: NAMES[id], getCapabilities: () => ({facingMode: [id === 'back' ? 'environment' : 'user']})}))),
  getUserMedia: ({video}: {video: Asked}) => {
    const id = video.deviceId?.exact ?? first;
    asked.push(video.deviceId ? id : 'user');
    return refused.includes(id) ? Promise.reject(new DOMException('no', 'OverconstrainedError'))
      : Promise.resolve(open(id, video));
  },
} as unknown as MediaDevices;

beforeEach(() => {
  localStorage.clear();
  [first, refused, largest, zoom, asked, running] = ['crop', [], 1440, 1, [], 0];
});

it('takes the whole lens when iPadOS gives the crop first, one camera at a time, and remembers it', async () => {
  const pick = await openFront(media);
  expect([pick.wide, pick.label, running]).toEqual([true, NAMES.wide, 1]);
  expect(asked).toEqual(['user', 'wide']);
  expect(pick.track.getSettings()).toMatchObject({width: 1920, height: 1440});
  asked = [];
  await openFront(media);
  expect(asked).toEqual(['wide']);
});

it('is never without a picture because of the wide one', async () => {
  refused = ['wide'];
  const pick = await openFront(media);
  expect([pick.wide, pick.label, running]).toEqual([false, NAMES.crop, 1]);
});

it('does not wait for ever for the wide one, and gives it back when it comes too late', async () => {
  vi.useFakeTimers();
  let give: (stream: MediaStream) => void = () => { /* below */ };
  const slow = {enumerateDevices: () => media.enumerateDevices(),
    getUserMedia: (wish: {video: Asked}) => wish.video.deviceId
      ? new Promise<MediaStream>(ok => { give = ok; }) : media.getUserMedia(wish)} as unknown as MediaDevices;
  const picked = openFront(slow);
  await vi.advanceTimersByTimeAsync(5100);
  expect((await picked).label).toBe(NAMES.crop);
  give(open('wide', {height: {ideal: 1440}}));
  await vi.advanceTimersByTimeAsync(0);
  expect(running).toBe(1);
  vi.useRealTimers();
});

it('a remembered camera that is gone is asked for anew', async () => {
  localStorage.setItem('podview-hand-camera', 'gone');
  refused = ['gone'];
  expect((await openFront(media)).wide).toBe(true);
});

it('keeps the whole height of the picture when the largest size is not there, and takes a zoom off', async () => {
  first = 'wide';
  largest = 960;
  zoom = 2;
  const {track} = await openFront(media);
  expect(track.getSettings()).toMatchObject({width: 1280, height: 960, zoom: 1});
});

// Which camera, and how: the widest front lens, its whole 4:3 picture, sharp and quick. No finder and no DOM here.
//
// Read in WebKit (AVCaptureDeviceManager.mm, AVVideoCaptureSource.mm): a page sees »Front Ultra Wide Camera« and
// »Front Camera« (Apple: the same lens, cropped to a conventional view) as two cameras, with names in the iPad's
// language. A page cannot see or switch off Center Stage; camera-measure.ts can tell that it is on.

export interface Pick {stream: MediaStream; track: MediaStreamTrack; label: string; wide: boolean; tried: string[]}

/** 4:3 keeps the sensor's whole height; 16:9 gives a quarter of it away. */
export const SIZES = [{width: 1920, height: 1440}, {width: 1280, height: 960}, {width: 640, height: 480}] as const;
export const FAST = 60;

/** The small picture of the first version: what is left when the large one never comes. */
export const PLAIN: MediaStreamConstraints = {audio: false,
  video: {facingMode: 'user', width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 30}}};
/** The iPad may leave a question without an answer. Only the first one waits for the user, who may be asked then. */
const ANSWER_MS = 5000;
const SET_MS = 2000;

const KEY = 'podview-hand-camera';
const ULTRA = /ultra/i;                                  // the English name; »ultra« is expected in the Danish one too
// Only for a browser that cannot say which way a camera faces (WebKit can, since Safari 17).
const NOT_FRONT = /\b(back|rear|bag\S*)\b|desk ?view|skrivebord/i;

const wanted = (size: {width: number; height: number}, rate: number): MediaTrackConstraints =>
  ({width: {ideal: size.width}, height: {ideal: size.height}, frameRate: {ideal: rate}});
const release = (stream: MediaStream) => { for (const track of stream.getTracks()) track.stop(); };
/** The answer, or an error after `ms`. A camera that comes too late is given back. */
export function within<T>(answer: Promise<T>, ms = ANSWER_MS): Promise<T> {
  return new Promise((ok, no) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      no(new DOMException('no answer', 'TimeoutError'));
    }, ms);
    answer.then(value => {
      clearTimeout(timer);
      if (late && value && typeof value === 'object' && 'getTracks' in value) release(value as unknown as MediaStream);
      ok(value);
    }, (error: unknown) => {
      clearTimeout(timer);
      no(error instanceof Error ? error : Error(String(error)));
    });
  });
}
const first = (stream: MediaStream) => {
  const track = stream.getVideoTracks()[0];
  if (!track) throw new DOMException('no picture', 'NotFoundError');
  return track;
};

/** The front cameras, the widest first. Names are empty until the camera has been allowed once. */
export async function fronts(media: MediaDevices): Promise<MediaDeviceInfo[]> {
  const all = (await media.enumerateDevices()).filter(device => device.kind === 'videoinput' && device.deviceId);
  const faces = (device: MediaDeviceInfo) => {
    const able = (device as Partial<InputDeviceInfo>).getCapabilities?.bind(device);
    try { return able?.().facingMode; } catch { return undefined; }
  };
  return all.filter(device => {
    const modes = faces(device);
    return modes?.length ? modes.includes('user') : !NOT_FRONT.test(device.label);
  }).sort((a, b) => Number(ULTRA.test(b.label)) - Number(ULTRA.test(a.label)));
}

const remembered = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const remember = (id: string) => { try { localStorage.setItem(KEY, id); } catch { /* asked again next time */ } };

/**
 * 1. The camera found last time, by its id: one question, one green light.
 * 2. Otherwise facingMode 'user' (this also asks for permission), and then the wide one by id if it was not that.
 * 3. Never without a picture because of the wide one: the ordinary front camera is the way back.
 */
export async function openFront(media: MediaDevices, rate = FAST): Promise<Pick> {
  const tried: string[] = [];
  const size = SIZES[0];
  const ask = (which: MediaTrackConstraints) =>
    media.getUserMedia({audio: false, video: {...which, ...wanted(size, rate)}});
  const done = (stream: MediaStream): Pick => {
    const track = first(stream);
    return {stream, track, label: track.label, wide: ULTRA.test(track.label), tried};
  };
  const id = remembered();
  if (id) {
    try {
      const pick = done(await ask({deviceId: {exact: id}}));
      await settle(pick.track, rate);
      return pick;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotAllowedError') throw error;
      tried.push('remembered: gone');
    }
  }
  let pick = done(await ask({facingMode: 'user'}));
  tried.push(`user: ${pick.label}`);
  const wide = pick.wide ? undefined : (await within(fronts(media)).catch(() => [])).find(device => ULTRA.test(device.label));
  if (wide) {
    // One at a time: the iPad gives a page one front camera.
    release(pick.stream);
    try {
      pick = done(await within(ask({deviceId: {exact: wide.deviceId}})));
      tried.push(`id: ${pick.label}`);
      if (pick.track.getSettings().facingMode === 'environment') {
        release(pick.stream);
        throw new DOMException('the lens at the back', 'NotFoundError');
      }
    } catch {
      pick = done(await within(ask({facingMode: 'user'})));
      tried.push('wide refused');
    }
  }
  const used = pick.track.getSettings().deviceId;
  if (used && pick.wide) remember(used);
  await settle(pick.track, rate);
  return pick;
}

/** The size is a wish in getUserMedia. If the picture came out as anything but 4:3, ask down the list. */
export async function settle(track: MediaStreamTrack, rate = FAST) {
  const good = () => {
    const {width = 0, height = 0} = track.getSettings();
    // Portrait counts too: WebKit may name the sides before it has turned the picture.
    const ratio = Math.max(width, height) / (Math.min(width, height) || 1);
    return Math.abs(ratio - 4 / 3) < 0.02;
  };
  for (const size of SIZES) {
    if (good()) break;
    try { await within(track.applyConstraints(wanted(size, rate)), SET_MS); } catch { /* the next size */ }
  }
  // Any zoom left from another page or a moment ago is taken off: 1 is the widest.
  const zoom = (track.getCapabilities() as {zoom?: {min: number}}).zoom;
  if (zoom && ((track.getSettings() as {zoom?: number}).zoom ?? 1) > zoom.min) {
    const advanced = [{zoom: zoom.min} as MediaTrackConstraintSet];
    try { await within(track.applyConstraints({...wanted(SIZES[0], rate), advanced}), SET_MS); } catch { /* as it is */ }
  }
}

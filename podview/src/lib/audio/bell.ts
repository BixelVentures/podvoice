// The wall's own timer bell (the old wall's timer-notice.js and assets/audio/timer-bell.wav, a 0.85-s synthesized
// bell). It plays through Web Audio at a fixed, modest gain: iPadOS ignores an audio element's volume, a gain node is
// honoured. WebKit lets a page's AudioContext run once the page has been touched, so the first touch on the wall
// resumes it (installBellUnlock); a bell that cannot play says so (the caller shows it), it is never retried in a loop.
export const BELL_URL = 'assets/audio/timer-bell.wav';
// A quiet kitchen bell: well under full scale, under the household's own speaker volume.
export const BELL_GAIN = 0.35;

let context: AudioContext | null = null;
let bytes: Promise<ArrayBuffer | null> | null = null;
let sound: Promise<AudioBuffer | null> | null = null;

function audioContext(): AudioContext | null {
  if (context) return context;
  const Context = globalThis.AudioContext as typeof AudioContext | undefined
    ?? (globalThis as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
  if (!Context) return null;
  try {
    context = new Context();
  } catch {
    context = null;
  }
  return context;
}

// The first touch on the wall lets its bell play later (WebKit's rule for sound without a tap).
export function installBellUnlock(): () => void {
  const unlock = () => {
    const ctx = audioContext();
    if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
  };
  globalThis.addEventListener('pointerdown', unlock, {capture: true, passive: true});
  return () => {
    globalThis.removeEventListener('pointerdown', unlock, {capture: true});
  };
}

/** Fetches the bell while Home Assistant is there: a timer may end when it is not (TimerAlarm.tsx). */
export function prepareBell(): Promise<ArrayBuffer | null> {
  bytes ??= fetch(BELL_URL)
    .then(response => (response.ok ? response.arrayBuffer() : Promise.reject(new Error('bell'))))
    .catch(() => {
      bytes = null;
      return null;
    });
  return bytes;
}

function bellSound(ctx: AudioContext): Promise<AudioBuffer | null> {
  sound ??= prepareBell()
    // Decoding takes the bytes over: it gets its own copy.
    .then(data => (data ? ctx.decodeAudioData(data.slice(0)) : Promise.reject(new Error('bell'))))
    .catch(() => {
      sound = null;
      return null;
    });
  return sound;
}

const settle = (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise.catch(() => undefined), new Promise(resolve => setTimeout(resolve, ms))]);

/** Rings the bell once; the playing sound (to stop at once), or null when it cannot play. */
export async function ringBell(gain = BELL_GAIN): Promise<AudioBufferSourceNode | null> {
  const ctx = audioContext();
  if (!ctx) return null;
  if (ctx.state !== 'running') await settle(ctx.resume(), 500);
  if (ctx.state !== 'running') return null;
  const buffer = await bellSound(ctx);
  if (!buffer) return null;
  try {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const level = ctx.createGain();
    level.gain.value = gain;
    source.connect(level).connect(ctx.destination);
    source.start();
    return source;
  } catch {
    return null;
  }
}

/** Tests only: forget the context and the decoded sound. */
export function resetBell() {
  context = null;
  bytes = null;
  sound = null;
}

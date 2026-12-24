// The hand finder itself: Google's MediaPipe hand model, served by Home Assistant with the panel's other files
// (assets/haand/, SOURCE.txt) and run on the iPad. It is fetched when the camera is turned on, never before, and
// nothing is asked of any other server.
import type {SeenHand} from './engine';
import {HandWindow} from './hand-window';
import type {Point} from './poses';

export type Engine = 'GPU' | 'CPU';

export interface HandModel {
  engine: Engine;
  /** The hand in the picture now (none or one: hand-window.ts), mirrored (as the user sees himself), in picture heights. */
  look: (video: HTMLVideoElement, now: number) => SeenHand[];
  /** This hand hangs down or never opens: look for another. */
  pass: (now: number) => void;
  close: () => void;
}
export type LoadModel = (engine: Engine, signal: AbortSignal) => Promise<HandModel>;

interface Landmarker {
  detectForVideo: (picture: HTMLCanvasElement, now: number) => {
    landmarks: Point[][]; handedness: {score: number; categoryName: string}[][];
  };
  close: () => void;
}
interface Vision {
  HandLandmarker: {createFromOptions: (files: {wasmLoaderPath: string; wasmBinaryPath: string}, options: object)
    => Promise<Landmarker>};
}

const FOLDER = 'assets/haand/';
const url = (name: string) => new URL(FOLDER + name, document.baseURI).href;

// The two large files are gzip (14 and 8 MB become 4 and 6), unpacked here.
async function unpack(name: string, type: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url(name), {signal});
  if (!response.ok || !response.body) throw Error(`${name}: ${String(response.status)}`);
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream, {headers: {'Content-Type': type}}).blob();
}

let kept: Promise<{wasm: Blob; model: Uint8Array}> | null = null;
function files(signal: AbortSignal) {
  kept ??= Promise.all([unpack('vision.wasm.bin', 'application/wasm', signal),
    unpack('hand.task.bin', 'application/octet-stream', signal).then(blob => blob.arrayBuffer())])
    .then(([wasm, model]) => ({wasm, model: new Uint8Array(model)}), (error: unknown) => {
      kept = null;
      throw error;
    });
  return kept;
}
/** Let go of the unpacked files (22 MB) when the page closes. */
export const forgetModelFiles = () => { kept = null; };

export const loadModel: LoadModel = async (engine, signal) => {
  const [{HandLandmarker}, {wasm, model}] = await Promise.all([
    import(/* @vite-ignore */ url('vision.js')) as Promise<Vision>, files(signal)]);
  signal.throwIfAborted();
  const wasmUrl = URL.createObjectURL(wasm);
  const canvas = document.createElement('canvas');
  // iPadOS may take the graphics chip from a page. The finder does not notice: it answers »no hand« from then on.
  let lost = false;
  canvas.addEventListener('webglcontextlost', () => { lost = true; });
  try {
    const finder = await HandLandmarker.createFromOptions(
      {wasmLoaderPath: url('vision-wasm.js'), wasmBinaryPath: wasmUrl},
      {baseOptions: {modelAssetBuffer: model.slice(), delegate: engine}, canvas,
        runningMode: 'VIDEO', numHands: 1, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5});
    // The first look builds the finder's programs, which takes seconds on a cold chip and holds the page still. It is
    // spent here, on an empty picture, while the page still says that it starts.
    const empty = document.createElement('canvas');
    empty.getContext('2d')?.fillRect(0, 0, empty.width, empty.height);
    try {
      finder.detectForVideo(empty, 1);
    } catch {
      // Only a warm-up: the camera's own pictures say whether the finder works.
    }
    const eye = new HandWindow(finder);
    return {
      engine,
      look: (video, now) => {
        if (lost) throw Error('The graphics chip was taken');
        const hand = eye.look(video, now);
        return hand ? [hand] : [];
      },
      pass: now => { eye.pass(now); },
      close: () => { finder.close(); },
    };
  } finally {
    URL.revokeObjectURL(wasmUrl);
  }
};

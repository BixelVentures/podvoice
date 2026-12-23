// The hand finder itself: Google's MediaPipe hand model, served by Home Assistant with the panel's other files
// (assets/haand/, SOURCE.txt) and run on the iPad. It is fetched when the camera is turned on, never before, and
// nothing is asked of any other server.
import type {SeenHand} from './engine';
import type {Point} from './poses';

export type Engine = 'GPU' | 'CPU';

export interface HandModel {
  engine: Engine;
  /** The hands in the picture now, mirrored (as the user sees himself), in picture heights. */
  look: (video: HTMLVideoElement, now: number) => SeenHand[];
  close: () => void;
}
export type LoadModel = (engine: Engine, signal: AbortSignal) => Promise<HandModel>;

interface Landmarker {
  detectForVideo: (picture: HTMLVideoElement | HTMLCanvasElement, now: number) => {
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

/**
 * The finder picks single points of a large picture and loses the hand in the grain: of 20 hands 25 cm away it found
 * 7 in a picture 1920 wide and 18 in one 640 wide (measured 23 December 2026). So it is given a smoothly shrunk one.
 */
export const FINDER_WIDE = 640;
export function shrunk(video: HTMLVideoElement, onto: HTMLCanvasElement): HTMLVideoElement | HTMLCanvasElement {
  if (video.videoWidth <= FINDER_WIDE) return video;
  const height = Math.round(FINDER_WIDE * video.videoHeight / video.videoWidth);
  if (onto.width !== FINDER_WIDE || onto.height !== height) Object.assign(onto, {width: FINDER_WIDE, height});
  const pen = onto.getContext('2d');
  if (!pen) return video;
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(video, 0, 0, FINDER_WIDE, height);
  return onto;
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

/** The points mirrored and in picture heights, so a palm is as long across the picture as up it. */
export const mirrored = (points: readonly Point[], aspect: number): Point[] =>
  points.map(point => ({x: (1 - point.x) * aspect, y: point.y}));

export const loadModel: LoadModel = async (engine, signal) => {
  const [{HandLandmarker}, {wasm, model}] = await Promise.all([
    import(/* @vite-ignore */ url('vision.js')) as Promise<Vision>, files(signal)]);
  signal.throwIfAborted();
  const wasmUrl = URL.createObjectURL(wasm);
  try {
    const finder = await HandLandmarker.createFromOptions(
      {wasmLoaderPath: url('vision-wasm.js'), wasmBinaryPath: wasmUrl},
      {baseOptions: {modelAssetBuffer: model.slice(), delegate: engine}, canvas: document.createElement('canvas'),
        runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5});
    const small = document.createElement('canvas');
    return {
      engine,
      look: (video, now) => {
        const found = finder.detectForVideo(shrunk(video, small), now);
        const aspect = video.videoWidth / video.videoHeight;
        return found.landmarks.map((points, index) => {
          const side = found.handedness[index]?.[0];
          return {points: mirrored(points, aspect), score: side?.score ?? 0,
            side: side?.categoryName === 'Right' ? 'right' as const : 'left' as const};
        });
      },
      close: () => { finder.close(); },
    };
  } finally {
    URL.revokeObjectURL(wasmUrl);
  }
};

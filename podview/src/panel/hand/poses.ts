// A drawn hand: the 21 points the hand finder gives, built from a palm and four fingers that bend. The tests play whole
// movements with it. The user's right hand as in a mirror.
/** z, where the finder tells it: away from the camera, in the same unit. */
export interface Point {x: number; y: number; z?: number}

export interface Pose {
  /** How far each finger is bent (0 straight, 1 in the fist), index finger first. */
  curl: readonly [number, number, number, number];
  /** The thumb's way in over the palm, and how far thumb and index finger are pinched (0–1). */
  thumb: number;
  pinch: number;
}
export type PoseName = 'open' | 'pinch' | 'fist' | 'point' | 'relaxed' | 'cup';

const ROOTS = [5, 9, 13, 17] as const;
const BASE = [[-0.36, -0.95], [-0.1, -1], [0.15, -0.94], [0.38, -0.8]] as const;
const LENGTH = [0.88, 0.98, 0.9, 0.7] as const;
const FAN = [-0.2, -0.04, 0.1, 0.28] as const;
const THUMB_OPEN = [[-0.28, -0.2], [-0.58, -0.44], [-0.8, -0.68], [-0.98, -0.86]] as const;
const THUMB_IN = [[-0.24, -0.22], [-0.42, -0.5], [-0.3, -0.72], [-0.08, -0.78]] as const;

export const POSES: Record<PoseName, Pose> = {
  open: {curl: [0, 0, 0, 0], thumb: 0, pinch: 0},
  pinch: {curl: [0.42, 0.1, 0.08, 0.05], thumb: 0, pinch: 1},
  fist: {curl: [1, 1, 1, 1], thumb: 1, pinch: 0},
  point: {curl: [0, 1, 1, 1], thumb: 1, pinch: 0},
  relaxed: {curl: [0.4, 0.46, 0.5, 0.52], thumb: 0.4, pinch: 0},
  cup: {curl: [0.5, 0.52, 0.54, 0.56], thumb: 0.1, pinch: 0},
};

const between = (a: number, b: number, k: number) => a + (b - a) * k;

export function mixPose(a: Pose, b: Pose, k: number): Pose {
  return {
    curl: [between(a.curl[0], b.curl[0], k), between(a.curl[1], b.curl[1], k), between(a.curl[2], b.curl[2], k),
      between(a.curl[3], b.curl[3], k)],
    thumb: between(a.thumb, b.thumb, k), pinch: between(a.pinch, b.pinch, k),
  };
}

export interface HandAt {
  /** The middle of the palm and the palm's length, in picture heights. */
  x: number;
  y: number;
  size: number;
  /** Degrees. */
  roll?: number;
  /** 0–1: turned away from the camera. */
  yaw?: number;
  pose?: Pose;
  /** The other hand (or the back of this one). */
  flip?: boolean;
}

export function drawnHand({x, y, size, roll = 0, yaw = 0, pose = POSES.open, flip = false}: HandAt): Point[] {
  const p: [number, number][] = Array.from({length: 21}, () => [0, 0]);
  ROOTS.forEach((root, finger) => {
    const curl = pose.curl[finger] ?? 0;
    let [px, py] = BASE[finger] ?? [0, 0];
    p[root] = [px, py];
    const angle = (FAN[finger] ?? 0) * (1 - curl);
    [0.45, 0.3, 0.25].forEach((part, joint) => {
      // Bent towards the camera the finger gets shorter and folds back over the palm.
      const fold = curl * ([1.25, 2.75, 3.1][joint] ?? 0);
      const length = (LENGTH[finger] ?? 0) * part;
      px += Math.sin(angle) * length * Math.max(0.25, Math.abs(Math.cos(fold)));
      py -= Math.cos(angle) * length * Math.cos(fold);
      p[root + joint + 1] = [px, py];
    });
  });
  THUMB_OPEN.forEach((open, i) => {
    const inside = THUMB_IN[i] ?? open;
    p[i + 1] = [between(open[0], inside[0], pose.thumb), between(open[1], inside[1], pose.thumb)];
  });
  if (pose.pinch > 0) {
    const thumb = p[4] ?? [0, 0];
    const index = p[8] ?? [0, 0];
    const meet = [(thumb[0] + index[0]) / 2 - 0.12, (thumb[1] + index[1]) / 2 - 0.05] as const;
    for (const [i, share] of [[4, 1], [3, 0.6], [2, 0.2], [8, 1], [7, 0.75], [6, 0.25]] as const) {
      const at = p[i] ?? [0, 0];
      const k = pose.pinch * share * 0.97;
      p[i] = [between(at[0], meet[0], k), between(at[1], meet[1], k)];
    }
  }
  const a = roll * Math.PI / 180;
  const across = Math.cos(yaw * Math.PI / 2) * (flip ? -1 : 1);
  return p.map(([hx, hy]) => {
    const sx = hx * across;
    const sy = hy + 0.55;
    return {x: x + size * (sx * Math.cos(a) - sy * Math.sin(a)), y: y + size * (sx * Math.sin(a) + sy * Math.cos(a))};
  });
}

export interface Key extends Omit<HandAt, 'pose' | 'flip'> {
  /** Milliseconds from the movement's start. */
  t: number;
  pose?: PoseName;
}
const ease = (k: number) => {
  const c = Math.max(0, Math.min(1, k));
  return c * c * (3 - 2 * c);
};

/** A movement through its keys, as the hand at a time (null before it and after it). */
export function movement(keys: readonly Key[]) {
  const end = keys.at(-1)?.t ?? 0;
  const at = (t: number): HandAt | null => {
    const next = keys.findIndex(key => key.t > t);
    const b = next < 0 ? keys.at(-1) : keys[next];
    const a = next < 0 ? b : keys[next - 1];
    if (!a || !b || t > end) return null;
    const k = ease((t - a.t) / (b.t - a.t || 1));
    return {
      x: between(a.x, b.x, k), y: between(a.y, b.y, k), size: between(a.size, b.size, k),
      roll: between(a.roll ?? 0, b.roll ?? 0, k), yaw: between(a.yaw ?? 0, b.yaw ?? 0, k),
      pose: mixPose(POSES[a.pose ?? 'open'], POSES[b.pose ?? 'open'], k),
    };
  };
  return {at, end};
}

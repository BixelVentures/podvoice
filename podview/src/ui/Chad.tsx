import {cancelFrame, frame, MotionGlobalConfig, useReducedMotion} from 'motion/react';
import {useEffectEvent, useLayoutEffect, useRef} from 'react';
import {useIdleHomeOnBattery} from '../lib/motion/idle-home';
import {useShown} from '../lib/motion/shown';
import {still as wall} from '../lib/motion/still';
import {DUR, SPRING, springParams} from '../lib/motion/tokens';
import {cx} from './tv';

export type ChadPhase = 'ready' | 'starting' | 'listening' | 'thinking' | 'speaking' | 'error' | 'interrupted' | 'followup';

interface ChadProps {
  phase: ChadPhase;
  size: number;
  /** Measured voice level in the current direction. No sample means silence. */
  level?: number;
  className?: string;
}

type Pen = CanvasRenderingContext2D;
const {sin, cos, max, min, abs, exp, round} = Math;
const turn = 2 * Math.PI;
const ink = '#30241f';
const accent = '#fa8751';
const clamp = (x: number) => min(1, max(0, x));
const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const pulse = (x: number, width: number) => exp(-((x / width) ** 2));

// One shared warm palette. The second axis is the blush that moves with the face.
const palette = Array.from({length: 36}, (_, i) => {
  const mix = (a: number[], b: number[], f: number) => a.map((v, j) => round(v + ((b[j] ?? v) - v) * f));
  const base = i < 20 ? mix([255, 220, 170], [255, 172, 111], i / 20)
    : mix([255, 172, 111], [239, 129, 81], (i - 20) / 15);
  return Array.from({length: 12}, (_, b) => 'rgb(' + mix(base, [255, 108, 90], b / 11).join(',') + ')');
});

// Project a grid onto the dome. Each dot narrows along the normal at the rim.
function cloud(step: number) {
  const dots = [];
  for (let j = -16; j <= 15; j++) {
    const v = (j * step - .3) / 15;
    for (let i = -18; i <= 18; i++) {
      const u = 10.6 * i * step / (186 * (1 + .14 * v));
      const d = abs(u) ** 2.3 + abs(v) ** 2.48;
      const edge = clamp((1.06 - d) * 3.1);
      if (!edge) continue;
      const depth = clamp(1 - d);
      const z = Math.sqrt(depth);
      const scale = 1 + .13 * depth;
      const radius = step * (4.86 + 1.18 * z) * edge ** .69;
      dots.push({
        x: 10.6 * i * scale * step, y: 10.1 * j * scale * step - 7 * depth,
        u, v, d, depth, radius, width: radius * (.73 + .27 * z), normal: Math.atan2(v, u),
        light: .5 + .19 * u + .35 * v - .26 * z + .28 * d,
      });
    }
  }
  return dots;
}

const portrait = cloud(1);
const compact = cloud(2.1);

function dot(c: Pen, x: number, y: number, rx: number, ry: number, color: string | CanvasGradient, rotation = 0) {
  c.fillStyle = color;
  c.beginPath();
  c.ellipse(x, y, rx, ry, rotation, 0, turn);
  c.fill();
}

function body(c: Pen, t: number, p: Pose, small: boolean) {
  const energy = max(p.input, p.output);
  for (const point of small ? compact : portrait) {
    const {x, y, depth, u, v, d, width, radius, normal, light} = point;
    const px = x + depth * p.x * .4 + (energy ? energy * d * 3 * sin(4 * v + t * 3) : 0);
    const py = y + depth * p.y * .32 + (energy ? energy * d * 4 * cos(6 * u + t * 4) : 0);
    const dx = (abs(px - p.x) - 87) / 32;
    const dy = (py - p.y - 28) / 17;
    const blush = abs(dx) < 2 && abs(dy) < 2 ? exp(-dx * dx - dy * dy) : 0;
    const tone = clamp(light - .001 * (p.x * u + p.y * v));
    dot(c, px, py, width, radius, palette[round(tone * 35)]?.[round(blush * 11)] ?? accent, normal);
  }
}

function shadow(c: Pen, p: Pose) {
  c.save();
  c.translate(250, 420);
  c.scale(148 * p.width, 21 - p.height);
  const shade = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  shade.addColorStop(0, 'rgba(123,63,29,.168)');
  shade.addColorStop(.57, 'rgba(156,88,44,.08)');
  shade.addColorStop(1, 'rgba(159,96,55,0)');
  c.fillStyle = shade;
  c.fillRect(-1, -1, 2, 2);
  c.restore();
}

// At rest the eyes lead, the head follows and then the feet settle. Reverse direction every other cycle.
function atEase(age: number) {
  const period = 10 * DUR.ambient / 1000;
  const t = age % period;
  const wave = t * turn / period;
  const sign = Math.floor(age / period) % 2 ? -1 : 1;
  const hold = (from: number, to: number, rise: number, fall: number) =>
    smooth((t - from) / rise) * smooth((to - t) / fall);
  const blink = (at: number) => hold(at - .09, at + .15, .079, .13);
  const glance = hold(.57, 1.81, .20, .31);
  const curious = hold(.70, 2.52, .47, .63);
  const grin = hold(1.47, 2.94, .39, .69);
  const float = .066 * pulse(t - 2.03, .36) - .034 * pulse(t - 1.68, .16) - .012 * pulse(t - 2.49, .18);
  const down = hold(4.96, 6.43, .30, .34);
  const listenBack = hold(5.17, 6.87, .42, .49);
  const up = hold(8.81, 10.32, .37, .45);
  const tilt = hold(9.03, 11.02, .52, .56);
  const delight = hold(9.96, 11.78, .41, .67);
  const breathe = sin(4 * wave + .15 * sin(wave));
  const height = 1 + float + .016 * breathe - .021 * listenBack + .023 * tilt + .026 * pulse(t - 10.72, .38);
  return {
    x: 2 + sign * (19 * glance - 21 * down + 11 * up) + 1.55 * sin(2 * wave),
    y: -4 - 6 * glance - 4 * grin + 13 * down - 15 * up - 3 * delight + 1.6 * sin(3 * wave),
    height, width: 1 - .26 * (height - 1) - .006 * breathe, lift: (1 - height) * 149 - 1.6 * breathe,
    lean: .013 * sin(2 * wave) + sign * (.103 * curious - .087 * listenBack + .074 * tilt),
    eye: 19 + 2.6 * glance - 2 * grin - .9 * down + 2 * up - 1.6 * delight, happy: grin + .84 * delight,
    blink: max(blink(1.5), blink(4.55), blink(7.11), blink(7.46), hold(10.41, 10.81, .116, .16), blink(12.81)),
  };
}

function pose(phase: ChadPhase, t: number, level: number, small: boolean) {
  const input = phase === 'listening' || phase === 'followup' || phase === 'interrupted' ? level : 0;
  const output = phase === 'speaking' ? level : 0;
  const breathe = sin(t * 1.67 + .12 * sin(t * .71));
  let x = 4, y = -5, lean = .021, height = 1, eye = 19, smile = 1;
  switch (phase) {
    case 'starting':
      x = -9; y = -19; lean = -.08; height = .99 - .024 * pulse(t - .15, .16); eye = 15;
      x += 16 * sin(t * 3);
      break;
    case 'followup':
      x = -10 - 13 * input; y = -6 - 7 * input; lean = -.06 - .05 * input;
      height = 1 + .044 * input; eye = 20 + 4 * input;
      break;
    case 'listening':
      x = -30 - 14 * input; y = -7 - 8 * input; lean = -.14 - .073 * input;
      height = 1.016 + .015 * pulse(t - .22, .14) + .067 * input; eye = 21 + 5 * input;
      break;
    case 'thinking':
      x = 39 + 5 * sin(t * 2); y = -31; lean = .18 + .019 * sin(t * 2); height = .97; smile = 0;
      break;
    case 'speaking':
      height = 1 + .059 * output;
      break;
    case 'interrupted': {
      const duck = pulse(t - .07, .105) - .11 * pulse(t - .30, .14);
      x = -24 - 17 * input; y = -9 + 25 * duck; lean = -.13 + .15 * duck;
      height = 1.02 - .16 * duck + .06 * input; eye = 22; smile = .93 - .58 * duck;
      break;
    }
    case 'error':
      x = 9; y = 14; height = .86; lean = .08;
      break;
    case 'ready':
      break;
  }
  const time = t % 15.6;
  let blink = 0;
  for (const beat of [3.15, 7.92, 8.24, 13.07]) {
    blink = max(blink, smooth(1 - abs(time - beat) / (time < beat ? .078 : .128)));
  }
  const face = phase === 'ready' && !small ? atEase(t) : {
    x: x + sin(1.48 * t) * 1.6, y: y + 1.3 * cos(t * 1.6), lean: lean + .011 * sin(1.4 * t),
    width: (phase === 'thinking' ? .95 : 1 - .23 * (height - 1)) - .008 * breathe,
    height: height + .014 * breathe, lift: (1 - height) * 147 - 2.2 * breathe, eye, happy: 0, blink,
  };
  return {...face, input, output, smile, error: Number(phase === 'error'), start: Number(phase === 'starting'),
    listen: Number(phase === 'listening' || phase === 'interrupted' || phase === 'followup'),
    think: Number(phase === 'thinking'), speak: Number(phase === 'speaking')};
}

type Pose = ReturnType<typeof pose>;
const quick = springParams(SPRING.quick).omega;
const smoothMove = springParams(SPRING.smooth).omega;

// Carry the current expression and its velocity through a change of voice state, even halfway through a nod.
function expressions() {
  let previous: Pose | undefined;
  const velocity: Partial<Pose> = {};
  return (target: Pose, elapsed: number) => {
    if (previous && elapsed < .6) {
      for (const key of Object.keys(target) as (keyof Pose)[]) {
        if (key === 'blink') continue;
        const speed = key === 'x' || key === 'y' || key === 'eye' ? quick : smoothMove;
        const offset = previous[key] - target[key];
        const v = velocity[key] ?? 0;
        const travel = v + speed * offset;
        const damping = exp(-speed * elapsed);
        velocity[key] = (v - travel * speed * elapsed) * damping;
        target[key] += (offset + travel * elapsed) * damping;
      }
    }
    previous = target;
    return target;
  };
}

function face(c: Pen, p: Pose, small: boolean) {
  const {x, y, eye, error, happy, smile, start, output} = p;
  const closed = max(p.blink, error);
  const k = small ? 1.46 : 1;
  c.translate(x * 1.04, y * 1.05);
  for (const side of [-1, 1]) {
    const near = 1 - side * x * .0019;
    const dx = side * (small ? 56 : 48) * near;
    const dy = -side * x * y * .0018;
    const h = max(3.6, (eye + (small ? 5 : 0)) * (1 - closed) * near);
    if (closed < .89) {
      const tint = c.createLinearGradient(dx, dy - h, dx, dy + h);
      tint.addColorStop(0, '#554037');
      tint.addColorStop(.55, ink);
      tint.addColorStop(1, '#291d19');
      dot(c, dx, dy, 10.2 * near * k, h, tint, .025 * side - .001 * x);
    }
    if (closed > .55) {
      c.globalAlpha = clamp((closed - .55) * 3);
      c.strokeStyle = ink;
      c.lineWidth = 7 * k;
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(dx - 11 * k, dy - side * 6 * error);
      c.quadraticCurveTo(dx, dy - 9 * happy, dx + 11 * k, dy + side * 6 * error);
      c.stroke();
      c.globalAlpha = 1;
    }
  }
  if (smile <= .01 && output <= .01) return;
  const w = k * (13 + 5 * output + 4 * happy - 7 * start);
  const lip = (small ? 29 : 21) + 8 * error;
  const bend = k * (12 - 20 * error + 5 * happy - 10 * start) * (1 - output);
  c.globalAlpha = max(smile, output);
  c.beginPath();
  c.moveTo(-w, lip);
  c.quadraticCurveTo(0, lip + bend, w, lip);
  c.quadraticCurveTo(0, lip + bend + 36 * output + 10 * start, -w, lip);
  c.lineJoin = 'round';
  c.strokeStyle = ink;
  c.lineWidth = k * (5.6 - 2 * output);
  c.fillStyle = ink;
  c.fill();
  c.stroke();
}

function draw(c: Pen, t: number, p: Pose, small: boolean) {
  c.save();
  const scale = c.canvas.width / 500;
  c.setTransform(scale, 0, 0, scale, 0, 0);
  c.clearRect(0, 0, 500, 500);
  if (!small) shadow(c, p);
  c.save();
  c.translate(250, 254 + p.lift);
  c.rotate(p.lean);
  c.scale(p.width, p.height);
  body(c, t, p, small);
  c.scale(1 / p.width, 1 / p.height);
  face(c, p, small);
  c.restore();
  const k = small ? 1.44 : 1;
  for (let i = 0; i < 3; i++) {
    if (p.start > .01) {
      const beat = .5 + .5 * cos(t * 4 - i * 1.6);
      const r = (4 + 5 * beat) * k * p.start;
      dot(c, 222 + 28 * i, 69 - 6 * beat, r, r, accent);
    }
    if (p.listen > .01) {
      const r = (4.5 + 6 * p.input) * k * p.listen;
      dot(c, 27 + i * 27 + p.input * 4, 96 + 17 * i + p.input * 3, r, r, accent);
    }
    if (p.think > .01) {
      const rise = .5 + .5 * sin(t * 5 - i * 1.2);
      const r = (6 + i * 2 + 3 * rise) * k * p.think;
      dot(c, 377 + 32 * i, 117 - 25 * i - 8 * rise, r, r, accent);
    }
    if (p.speak > .01) {
      const r = 5 * k * p.speak;
      dot(c, 418 + 26 * i, 128 - 9 * i, r, r + 18 * p.output * p.speak, accent, -.47);
    }
  }
  c.restore();
}

/** The surrounding control owns the accessible name, status and all interaction. */
export function Chad({phase, size, className, level = 0}: ChadProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const lastPhase = useRef(phase);
  const shown = useShown();
  const idleOnBattery = useIdleHomeOnBattery();
  const reduced = useReducedMotion() === true || MotionGlobalConfig.skipAnimations === true;
  const sample = useEffectEvent(() => Number.isFinite(level) ? clamp(level) : 0);
  const small = size <= 80;
  const pixels = min(644, round(size * 2));
  const interpolate = useRef<ReturnType<typeof expressions> | null>(null);
  // Ro and the screen stack cover the same canvas. Suspend it like an app switch,
  // so uncovering the panel does not draw the initial pose again during the transition.
  const visible = useRef(false);
  const resting = useRef(false);
  const syncShown = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    visible.current = shown;
    resting.current = idleOnBattery;
    syncShown.current?.();
  }, [shown, idleOnBattery]);
  useLayoutEffect(() => {
    const c = canvas.current?.getContext('2d');
    if (!c) {
      interpolate.current = null;
      return;
    }
    // A direct hand-off to listening gets a single nod. The normal follow-up stays still.
    const handoff = phase === 'listening' && lastPhase.current === 'speaking';
    lastPhase.current = phase;
    let running = false;
    let quiet = false;
    let delay: number | undefined;
    let since = 0;
    let last: number | null = null;
    const still = reduced || (small && phase === 'ready');
    const paint = (now: number) => {
      const t = (now - since) / 1000;
      const gesture = handoff && !reduced && t < SPRING.smooth.duration ? 'interrupted' : phase;
      const target = pose(gesture, t, reduced ? 0 : Math.sqrt(sample()), small);
      const current = interpolate.current?.(target, last === null ? .016 : (now - last) / 1000) ?? target;
      draw(c, t, current, small);
      last = now;
    };
    // On an unattended battery-powered wall let Motion sleep between drawings. Keep the same dots
    // and expression, advancing one normal idle step per drawing instead of skipping through a blink.
    const schedule = () => {
      if (!quiet) {
        frame.update(update, true);
        return;
      }
      delay = window.setTimeout(() => {
        delay = undefined;
        frame.update(update);
      }, DUR.quick / 2);
    };
    const update = ({timestamp}: {timestamp: number}) => {
      // Motion may still finish a callback in the current frame after cancelFrame.
      if (!running || last === null || delay !== undefined) return;
      // While a screen moves, the resting face keeps its pose: the frame is the move's. It goes on from there.
      if (phase === 'ready' && wall.getState().moves > 0) {
        since += timestamp - last;
        last = timestamp;
        if (quiet) schedule();
        return;
      }
      if (quiet) {
        since += max(0, timestamp - last - 32);
        paint(timestamp);
        schedule();
        return;
      }
      if (phase === 'error' && timestamp - since > 600) {
        cancelFrame(update);
        return;
      }
      // Settle at full cadence before returning to the quieter idle budget.
      const settled = phase === 'ready' && timestamp - since > SPRING.smooth.duration * 1000;
      if (timestamp - last >= (settled ? 32 : 15)) paint(timestamp);
    };
    const pause = () => {
      window.clearTimeout(delay);
      delay = undefined;
      if (running && !still) cancelFrame(update);
      running = false;
    };
    const resume = () => {
      if (!visible.current || document.hidden) {
        // A new phase while away starts in its own pose, not the suspended conversation's.
        if (last === null) interpolate.current = null;
        pause();
        return;
      }
      const rest = !still && phase === 'ready' && resting.current;
      if (running && rest === quiet) return;
      if (running) pause();
      quiet = rest;
      running = true;
      const now = performance.now();
      if (last === null) {
        since = now;
        if (!still) interpolate.current ??= expressions();
        else interpolate.current = null;
        paint(now);
      } else {
        // Keep the displayed frame and its spring velocity. Time away is not part of this gesture.
        since += now - last;
        last = now;
      }
      if (!still) schedule();
    };
    syncShown.current = resume;
    resume();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', resume);
    return () => {
      syncShown.current = null;
      pause();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', resume);
    };
  }, [phase, reduced, size, small]);

  return <canvas aria-hidden="true" ref={canvas} width={pixels} height={pixels}
    className={cx('pointer-events-none block shrink-0', className)} style={{width: size, height: size}} />;
}

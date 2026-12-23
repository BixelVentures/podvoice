// The widgets' dot-matrix materials (K-Widget on the design canvas): a cloud for Vejr, arcs for Robot and Timer, a
// bulb for Lys and the dot car for Tesla. Each is computed from the canvas's own algorithm on a 9-px (car: 30-unit)
// grid, so the same inputs always draw the same dots; the grids are computed once per variant. Static states never
// move; a running state's dots breathe (animate-pv-*), and reduced motion stills them.
import {motion, useReducedMotion} from 'motion/react';
import {memo} from 'react';
import {useShown} from '../lib/motion/shown';
import {TRANSITION} from '../lib/motion/tokens';
import {roundedCellPath} from './cell-path';
import {cx} from './tv';

interface Square {
  x: number;
  y: number;
  w: number;
  delay: number;
}

const one = (value: number) => Math.round(value * 10) / 10;

function cloudDots(): Square[] {
  const dots: Square[] = [];
  const blobs = [[150, 140, 42], [198, 108, 56], [246, 146, 38]] as const;
  for (let y = 4.5; y < 290; y += 9) {
    for (let x = 4.5; x < 270; x += 9) {
      let d = 999;
      for (const [bx, by, br] of blobs) d = Math.min(d, Math.hypot(x - bx, y - by) - br);
      if (x > 112 && x < 284 && y > 136 && y < 184) d = Math.min(d, -1);
      if (d < 4) continue;
      const w = Math.max(0, 6.4 - d * 0.045) * Math.min(1, (290 - y) / 100);
      if (w > 0.8) dots.push({x: one(x - w / 2), y: one(y - w / 2), w: one(w), delay: 0});
    }
  }
  return dots;
}

function arcDots(broken: boolean): Square[] {
  const dots: Square[] = [];
  for (let y = 4.5; y < 221; y += 9) {
    for (let x = 4.5; x < 250; x += 9) {
      const r = Math.hypot(x - 262, y - 236);
      if (r < 26 || r > 300) continue;
      const phase = (r % 22) / 22;
      if (phase > 0.55) continue;
      if (broken && Math.sin(Math.atan2(y - 236, x - 262) * 7 + r * 0.05) > 0.45) continue;
      const w = (6.6 - r * 0.015) * Math.min(1, (y + 30) / 60) * (1 - Math.abs(phase - 0.27) * 1.4);
      if (w > 0.9) dots.push({x: one(x - w / 2), y: one(y - w / 2), w: one(w), delay: Math.round(-(r / 300) * 2400)});
    }
  }
  return dots;
}

function bulbDots(): Square[] {
  const dots: Square[] = [];
  for (let y = 4.5; y < 110; y += 9) {
    for (let x = 4.5; x < 150; x += 9) {
      const d = Math.hypot(x - 100, y - 50) - 26;
      if (d < 4 || (x > 90 && x < 110 && y > 66 && y < 100)) continue;
      const w = Math.max(0, 6 - d * 0.045) * Math.min(1, x / 60);
      if (w > 0.8) dots.push({x: one(x - w / 2), y: one(y - w / 2), w: one(w), delay: 0});
    }
  }
  return dots;
}

// A-Lys's hero glow: a ring of dots around an empty bulb-sized centre, 380 wide in the hero's top right.
function glowDots(height: number): Square[] {
  const dots: Square[] = [];
  for (let y = 4.5; y < height; y += 9) {
    for (let x = 4.5; x < 380; x += 9) {
      const d = Math.hypot(x - 260, y - 120) - 44;
      if (d < 4) continue;
      const w = Math.max(0, 6.6 - d * 0.03);
      if (w > 0.8) dots.push({x: one(x - w / 2), y: one(y - w / 2), w: one(w), delay: 0});
    }
  }
  return dots;
}

const CLOUD = cloudDots();
const ARCS = arcDots(false);
const ARCS_BROKEN = arcDots(true);
const BULB = bulbDots();

// Each dot is painted as the canvas painted its boxes: snapped to whole pixels (a 2.6-px dot at x 3.2 covers 3–6),
// with its corners still rounded.
function snap(x: number, y: number, w: number, h = w) {
  const left = Math.round(x);
  const top = Math.round(y);
  return {x: left, y: top, w: Math.round(x + w) - left, h: Math.round(y + h) - top};
}

// A breathing dot scales about its own centre.
const DOT = 'origin-center [transform-box:fill-box]';

const Squares = memo(function Squares({dots, width, height, animate}: {
  dots: Square[]; width: number; height: number; animate?: string;
}) {
  return (
    <svg width={width} height={height} viewBox={`0 0 ${String(width)} ${String(height)}`} className="block"
      aria-hidden="true">
      {!animate ? <path d={dots.map(dotPath).join('')} /> : dots.map(dot => {
        const box = snap(dot.x, dot.y, dot.w);
        if (box.w <= 0 || box.h <= 0) return null;
        return (
          <rect key={`${String(dot.x)}-${String(dot.y)}`} x={box.x} y={box.y} width={box.w} height={box.h}
            rx={Math.min(1, box.w / 2)}
            className={animate ? cx(DOT, animate, 'motion-reduce:animate-none') : undefined}
            style={animate ? {animationDelay: `${String(dot.delay)}ms`} : undefined} />
        );
      })}
    </svg>
  );
});

// A widget's dots never lie behind its words: they fade in from `clear` (where the words end, from the card's left
// edge) or from the material's own edge, and out again above the foot's text.
function clearMask(width: number, card: number, clear: number, foot?: readonly [number, number], ease = 110) {
  const start = Math.round(Math.min(width - 24, Math.max(0, clear - (card - width) - 12)));
  const across = `linear-gradient(90deg,transparent ${String(start)}px,#000 ${String(Math.min(width, start + ease))}px)`;
  const mask = foot ? `${across},linear-gradient(180deg,#000 ${String(foot[0])}px,transparent ${String(foot[1])}px)`
    : across;
  return {maskImage: mask, WebkitMaskImage: mask, ...(foot
    ? {maskComposite: 'intersect', WebkitMaskComposite: 'source-in'} : {})};
}

/** Vejr's cloud: 270×290 in the widget's top right, fading in from the left over 110 px and out above the
 *  condition. */
export function CloudMaterial({className, clear = 0}: {className?: string; clear?: number}) {
  return (
    <div className={cx('pointer-events-none absolute top-0 right-0 h-[290px] w-[270px]', className)}
      style={clearMask(270, 360, clear, [196, 246], 70)} aria-hidden="true">
      <Squares dots={CLOUD} width={270} height={290} />
    </div>
  );
}

/** Robot's and Timer's arcs: 250×221 in the top right; `broken` leaves gaps (a robot fault); `lifted` stands the
 *  whole pattern above the small card's answer. */
export function ArcsMaterial({broken = false, animate, className, lifted = false, clear = 0}: {broken?: boolean;
  animate?: string; className?: string; lifted?: boolean; clear?: number}) {
  const shown = useShown();
  const reduced = useReducedMotion();
  return (
    <div className={cx('pointer-events-none absolute right-0 h-[221px] w-[250px]', lifted ? '-top-[104px]' : 'top-0',
      !lifted && !clear && '[mask-image:linear-gradient(90deg,transparent_0,#000_110px)]', className)}
      style={lifted ? clearMask(250, 172, clear, [190, 221]) : clear ? clearMask(250, 360, clear) : undefined}
      aria-hidden="true">
      {animate === 'animate-pv-inward' && !broken
        ? <HeroBands bands={WIDGET_BANDS} width={250} height={221} running={shown && !reduced} />
        : <Squares dots={broken ? ARCS_BROKEN : ARCS} width={250} height={221} {...(animate ? {animate} : {})} />}
    </div>
  );
}

/** Lys's bulb: 150×110 scaled to .53 at right 14 / top 60, above the answer, fading in from the top over 50 px. */
export function BulbMaterial({className}: {className?: string}) {
  return (
    <div className={cx('pointer-events-none absolute top-[60px] right-3.5 h-[110px] w-[150px] origin-top-right',
      'scale-[.53] [mask-image:linear-gradient(180deg,transparent_0,#000_50px)]', className)} aria-hidden="true">
      <Squares dots={BULB} width={150} height={110} />
    </div>
  );
}

const GLOW = new Map<number, Square[]>();

/** A-Lys's hero glow (»Ikke forbundet«): 380 wide × the hero's height in its top right, fading in from the left over
 * 120 px, at 40 %. Its colour is the text colour (fill-current): the caller's tone. */
export function GlowMaterial({height = 221, className}: {height?: number; className?: string}) {
  let dots = GLOW.get(height);
  if (!dots) {
    dots = glowDots(height);
    GLOW.set(height, dots);
  }
  return (
    <div className={cx('pointer-events-none absolute top-0 right-0 w-[380px] opacity-40 fill-current',
      '[mask-image:linear-gradient(90deg,transparent_0,#000_120px)]', className)} style={{height}}
      aria-hidden="true">
      <Squares dots={dots} width={380} height={height} />
    </div>
  );
}

// The car: a body outline and two wheels on a 30-unit grid (the canvas's 1000-unit drawing), each dot 4.4 px.
const BODY = [[30, 300], [44, 236], [128, 208], [300, 124], [430, 92], [612, 90], [738, 122], [878, 190], [958, 212],
  [988, 258], [982, 300]] as const;
const WHEELS = [[236, 300], [804, 300]] as const;

function inPolygon(x: number, y: number, polygon: readonly (readonly [number, number])[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i] ?? [0, 0];
    const [xj, yj] = polygon[j] ?? [0, 0];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

interface CarDot {
  x: number;
  y: number;
  part: 'tire' | 'body' | 'cabin';
  gx: number;
}

const CAR: CarDot[] = (() => {
  const dots: CarDot[] = [];
  const k = 0.155;
  for (let y = 84; y < 362; y += 30) {
    for (let x = 24; x < 1000; x += 30) {
      const tire = WHEELS.some(([a, b]) => {
        const r = Math.hypot(x - a, y - b);
        return r > 34 && r < 62;
      });
      const near = WHEELS.some(([a, b]) => Math.hypot(x - a, y - b) < 70);
      const body = inPolygon(x, y, BODY) && !near;
      if (!tire && !body) continue;
      dots.push({x: one((x - 24) * k - 2.2), y: one((y - 84) * k * 1.2 - 2.2), gx: x,
        part: tire ? 'tire' : y < 200 && x > 280 && x < 820 ? 'cabin' : 'body'});
    }
  }
  return dots;
})();

/** The car's colour: parked, charging, the climate on, unknown; low and critical are the Tesla hero's battery
 *  (under 20 and 10 %; the Hjem widget never passes them). */
export type CarTone = 'parked' | 'charging' | 'climate' | 'unknown' | 'low' | 'critical';

const CAR_FILL: Record<CarTone, string> = {
  parked: 'fill-pv-car-parked',
  charging: 'fill-pv-ok',
  climate: 'fill-pv-ok',
  unknown: 'fill-pv-car-unknown',
  low: 'fill-pv-alert',
  critical: 'fill-pv-danger',
};

/**
 * Tesla's dot car at right 16 / top 72 (151×52 at .7), above the answer: tires in ink, the body filled to the battery level in the
 * tone's colour over a faint empty body; charging makes the charge flow, the climate warms the cabin.
 */
export const CarMaterial = memo(function CarMaterial({level, tone, className}: {
  level: number; tone: CarTone; className?: string;
}) {
  const fill = Math.max(0, Math.min(1, level));
  // The same snapped ellipses, grouped by ink. Only dots with their own animation delay
  // need a separate DOM element and their own transform origin.
  const groups = new Map<string, string[]>();
  const moving = [];
  for (const dot of CAR) {
    const on = (dot.gx - 30) / 958 <= fill;
    const warm = tone === 'climate' && dot.part === 'cabin';
    const flow = tone === 'charging' && on && !warm && dot.part !== 'tire';
    const color = dot.part === 'tire' ? 'fill-pv-ink' : warm ? 'fill-pv-timer-accent' : on ? CAR_FILL[tone]
      : 'fill-pv-ink/10';
    const {x, y, w, h} = snap(dot.x, dot.y, 4.4);
    if (warm || flow) {
      moving.push(
        <ellipse key={`${String(x)}-${String(y)}`} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2}
          className={cx(color, DOT, warm ? 'animate-pv-warm' : 'animate-pv-flow', 'motion-reduce:animate-none')}
          style={{animationDelay: `${String(Math.round(dot.gx * (warm ? 3 : 2)))}ms`}} />
      );
    } else {
      const paths = groups.get(color) ?? [];
      const arc = `a${String(w / 2)} ${String(h / 2)} 0 1 1 `;
      paths.push(`M${String(x)} ${String(y + h / 2)}${arc}${String(w)} 0${arc}${String(-w)} 0z`);
      groups.set(color, paths);
    }
  }
  return (
    <div className={cx('pointer-events-none absolute top-[72px] right-4 h-[52px] w-[151px] origin-top-right scale-[.7]',
      className)} aria-hidden="true">
      <svg width={151} height={52} viewBox="0 0 151 52" className="block overflow-visible">
        {[...groups].map(([color, paths]) => <path key={color} className={color} d={paths.join('')} />)}
        {moving}
      </svg>
    </div>
  );
});

// ---- The domain pages' heroes (A-Robot, A-Tesla) --------------------------------------------------------------

// A-Robot's hero: the widget's corner arcs at the hero's size, 420 wide at its right, radiating from below its
// bottom right corner; broken on a fault, still at rest, breathing inward while the robot works.
function heroArcDots(height: number, broken: boolean): Square[] {
  const dots: Square[] = [];
  for (let y = 4.5; y < Math.min(height, 300); y += 9) {
    for (let x = 4.5; x < 420; x += 9) {
      const r = Math.hypot(x - 440, y - 330);
      if (r < 30 || r > 420) continue;
      const phase = (r % 24) / 24;
      if (phase > 0.55) continue;
      if (broken && Math.sin(Math.atan2(y - 262, x - 400) * 7 + r * 0.05) > 0.45) continue;
      const w = (7 - r * 0.012) * Math.min(1, x / 150) * Math.min(1, (y + 30) / 60) * (1 - Math.abs(phase - 0.27) * 1.4);
      if (w > 0.9) dots.push({x: one(x - w / 2), y: one(y - w / 2), w: one(w), delay: Math.round(-(r / 420) * 2400)});
    }
  }
  return dots;
}
const HERO_ARCS = new Map<string, Square[]>();

// A dot as one subpath: the rect it was (snapped, its corners rounded as a <rect rx> rounds them, ry clamped to the
// height), so a path of them paints the same pixels as the rects.
function dotPath(dot: Square) {
  const {x, y, w, h} = snap(dot.x, dot.y, dot.w);
  return roundedCellPath(x, y, w, h, 1);
}

// The hero's ~600 cells as a few paths: the cells grouped by where they are in the inward wave (BANDS steps of its
// 2.4 s cycle). At rest every band is drawn still (the same pixels as the cells were); while the robot works each
// band breathes in opacity at its own phase (one composited layer each, instead of 600 animated nodes), and the
// bands stand still while the screen is not shown or with reduced motion.
const BANDS = 16;
const WAVE_S = 2.4;
interface Band {d: string; delay: number}
const HERO_BANDS = new Map<string, Band[]>();
function heroBands(dots: Square[]): Band[] {
  const groups = new Map<number, string[]>();
  for (const dot of dots) {
    const phase = ((-dot.delay / 1000) % WAVE_S) / WAVE_S;
    const band = Math.min(BANDS - 1, Math.floor(phase * BANDS));
    const path = dotPath(dot);
    if (path) groups.set(band, [...(groups.get(band) ?? []), path]);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b)
    .map(([band, paths]) => ({d: paths.join(''), delay: -((band + 0.5) / BANDS) * WAVE_S}));
}

// Use the same wave on the tile. Cloning one running animation per dot on opening
// otherwise blocks WebKit while it synchronises the original and the moving copy.
const WIDGET_BANDS = heroBands(ARCS);
const HeroBands = memo(function HeroBands({bands, width = 420, height, running}: {
  bands: Band[]; width?: number; height: number; running: boolean;
}) {
  return (
    <svg width={width} height={height} viewBox={`0 0 ${String(width)} ${String(height)}`}
      className="block" aria-hidden="true" data-breathing={running}>
      {/* Preserve the prewarmed geometry when a hidden, running robot slides into view. */}
      {bands.map(band => (
        <motion.path key={band.delay} d={band.d} initial={{opacity: running ? 0.3 : 1}}
          animate={{opacity: running ? [0.3, 1, 0.3] : 1}}
          transition={running ? {duration: WAVE_S, ease: 'easeInOut', repeat: Infinity,
            delay: ((band.delay % WAVE_S) + WAVE_S) % WAVE_S} : {duration: 0}} />
      ))}
    </svg>
  );
});

/** A-Robot's hero arcs: 420 wide × the hero's height at its right, fading in from the left over 160 px. */
// `clearFoot`: the hero's keys and progress stand in its bottom 80 px; the cells fade out above them, so no dot
// paints under »Mere« or »38 %« (both masks apply: the fade from the left and the one at the foot).
const FOOT_MASK = 'linear-gradient(90deg,transparent 0,#000 160px),' +
  'linear-gradient(180deg,#000 0,#000 calc(100% - 112px),transparent calc(100% - 80px))';

export function HeroArcs({height = 221, broken = false, running = false, clearFoot = false, className}: {
  height?: number; broken?: boolean; running?: boolean; clearFoot?: boolean; className?: string;
}) {
  const reduced = useReducedMotion() ?? false;
  const shown = useShown();
  const breathes = running && shown && !reduced;
  const key = `${String(height)}:${String(broken)}`;
  let dots = HERO_ARCS.get(key);
  if (!dots) {
    dots = heroArcDots(height, broken);
    HERO_ARCS.set(key, dots);
  }
  let bands = HERO_BANDS.get(key);
  if (!bands) {
    bands = heroBands(dots);
    HERO_BANDS.set(key, bands);
  }
  return (
    <div className={cx('pointer-events-none absolute top-0 right-0 w-[420px]',
      '[mask-image:linear-gradient(90deg,transparent_0,#000_160px)]', className)}
      style={clearFoot ? {height, maskImage: FOOT_MASK, WebkitMaskImage: FOOT_MASK, maskComposite: 'intersect',
        WebkitMaskComposite: 'source-in'} : {height}}
      aria-hidden="true">
      <HeroBands bands={bands} height={height} running={breathes} />
    </div>
  );
}

const HERO_BODY = [[30, 300], [44, 236], [128, 208], [300, 124], [430, 92], [612, 90], [738, 122], [878, 190],
  [958, 212], [988, 258], [982, 300]] as const;
const HERO_CABIN = [[330, 136], [440, 108], [600, 106], [702, 134], [740, 186], [318, 186]] as const;

interface HeroCarDot {
  x: number;
  y: number;
  gx: number;
  gy: number;
  part: 'tire' | 'body' | 'cabin';
}

// A-Tesla's car: the canvas's 1000-unit drawing on its 15-unit grid at .54 (540×168).
const HERO_CAR: HeroCarDot[] = (() => {
  const dots: HeroCarDot[] = [];
  const k = 0.54;
  for (let y = 80; y < 362; y += 15) {
    for (let x = 20; x < 1000; x += 15) {
      const near = WHEELS.some(([a, b]) => Math.hypot(x - a, y - b) < 70);
      const tire = WHEELS.some(([a, b]) => {
        const r = Math.hypot(x - a, y - b);
        return r > 40 && r < 62;
      });
      const cabin = inPolygon(x, y, HERO_CABIN);
      const body = inPolygon(x, y, HERO_BODY) && !near;
      if (!tire && !cabin && !body) continue;
      dots.push({x: (x - 20) * k, y: (y - 80) * k * 1.1, gx: x, gy: y,
        part: tire ? 'tire' : cabin ? 'cabin' : 'body'});
    }
  }
  return dots;
})();

const HERO_FILL: Record<CarTone, string> = {
  parked: 'fill-pv-car-parked',
  charging: 'fill-pv-ok',
  climate: 'fill-pv-ok',
  unknown: 'fill-pv-car-unknown',
  low: 'fill-pv-alert',
  critical: 'fill-pv-danger',
};

// The level that fills the body's first two columns: a battery above 0 never reads as empty (silhouette).
const HERO_MIN_FILL = (() => {
  const columns = [...new Set(HERO_CAR.filter(dot => dot.part === 'body').map(dot => dot.gx))].sort((a, b) => a - b);
  return ((columns[1] ?? columns[0] ?? 30) - 30) / 958;
})();

// What moves on it (the owner's hold, 23 Dec): the lights' dots, and the lid's, hinged where the roof ends. Open, the
// lid is one neat board: its dots stand in three rows out from the hinge and its last nine turn down as its edge.
const LID_AT = 738;
const lidEdge = (x: number) => (x - LID_AT) * 0.42 + 122;
const isLight = ({part, gx, gy}: HeroCarDot) => part === 'body' && gy >= 215 && gy <= 245 && (gx <= 80 || gx >= 935);
const isLid = ({part, gx, gy}: HeroCarDot) => part === 'body' && gx >= 740 && gy < lidEdge(gx) + 50 &&
  !(gx < 920 && gy > lidEdge(gx) + 44);
const dotKey = ({gx, gy}: HeroCarDot) => `${String(gx)}-${String(gy)}`;
const LIGHT_DOTS = HERO_CAR.filter(isLight);

// Where each of the lid's dots goes when it opens.
const LID_MOVES: ReadonlyMap<string, {x: number; y: number}> = (() => {
  const at = (x: number, y: number) => ({x: (x - 20) * 0.54, y: (y - 80) * 0.54 * 1.1});
  const hinge = at(LID_AT, 112);
  const far = at(958, 212);
  const pitch = 8.1;
  const edge = 9;
  const dots = HERO_CAR.filter(isLid).sort((a, b) =>
    Math.hypot(a.x - hinge.x, a.y - hinge.y) - Math.hypot(b.x - hinge.x, b.y - hinge.y));
  const board = dots.length - edge;
  const columns = Math.ceil(board / 3);
  // It lies along the car's back and swings up from there.
  const angle = Math.atan2(far.y - hinge.y, far.x - hinge.x) - 0.86;
  return new Map(dots.map((dot, index) => {
    const row = Math.floor((index - board) / 3) + 1;
    const [along, down] = index < board ? [4 + Math.floor(index / 3) * pitch, (index % 3) * pitch]
      : [4 + (columns - 3 + ((index - board) % 3)) * pitch + row * 2.4, (2 + row) * pitch];
    return [dotKey(dot), {
      x: hinge.x + along * Math.cos(angle) - down * Math.sin(angle) - dot.x,
      y: hinge.y + along * Math.sin(angle) + down * Math.cos(angle) - dot.y,
    }];
  }));
})();
const BLINK_S = 0.84;

/**
 * A-Tesla's hero car (540×168, scaled from its bottom right): the body is the battery, filled from the left to the
 * level; charging, the filled dots flow (and only then); while the climate heats, the cabin glows orange and pulses.
 * `lidOpen` swings the boot lid up; `blinks` flashes the lights that many times (when it changes from 0).
 */
export const HeroCar = memo(function HeroCar({level, tone, warm = false, scale = 1, clearFoot = false,
  silhouette = false, lidOpen = false, blinks = 0, className}: {
  level: number; tone: CarTone; warm?: boolean; scale?: number;
  /** The hero's foot holds its keys (HeroFooter, 56 high): the car rides above them, so no key sits on a wheel. */
  clearFoot?: boolean;
  /** The whole car reads at any level (the Tesla hero, v4): the empty body in full-size dots at ink 20 %, and a
   *  level above 0 fills at least the body's first two columns. */
  silhouette?: boolean;
  lidOpen?: boolean;
  blinks?: 0 | 1 | 2;
  className?: string;
}) {
  const reduced = useReducedMotion() ?? false;
  const clamped = Math.max(0, Math.min(1, level));
  const fill = silhouette && clamped > 0 ? Math.max(clamped, HERO_MIN_FILL) : clamped;
  const empty = silhouette ? 'fill-pv-ink/20' : tone === 'unknown' ? 'fill-pv-ink/8' : tone === 'parked'
    ? 'fill-pv-ink/10' : 'fill-pv-ink/12';
  return (
    <div className={cx('pointer-events-none absolute right-5 h-[168px] w-[540px] origin-bottom-right',
      clearFoot ? 'bottom-24' : 'bottom-4', className)} style={scale === 1 ? undefined : {scale: String(scale)}}
      data-lid={lidOpen ? 'open' : 'closed'} aria-hidden="true">
      <svg width={540} height={168} viewBox="0 0 540 168" className="block overflow-visible">
        {HERO_CAR.map(dot => {
          const on = (dot.gx - 30) / 958 <= fill;
          const glow = warm && dot.part === 'cabin';
          const w = dot.part === 'tire' ? 6.5 : dot.part === 'cabin' ? (glow ? 6 : 3.5) : on || silhouette ? 7 : 5.5;
          const color = dot.part === 'tire' ? 'fill-pv-ink' : dot.part === 'cabin'
            ? (glow ? 'fill-pv-timer-accent' : 'fill-pv-ink/16') : on ? HERO_FILL[tone] : empty;
          const flow = tone === 'charging' && on && dot.part === 'body';
          const animate = glow ? 'animate-pv-warm' : flow ? 'animate-pv-flow' : '';
          const delay = glow ? Math.round(-((dot.gx + dot.gy) % 300) * 8) : Math.round(dot.gx * 2.2);
          const shape = {cx: one(dot.x), cy: one(dot.y), r: w / 2,
            ...(animate ? {style: {animationDelay: `${String(delay)}ms`}} : {})};
          const looks = cx(animate && cx(DOT, animate, 'motion-reduce:animate-none'));
          const move = LID_MOVES.get(dotKey(dot));
          return move ? (
            <motion.circle key={dotKey(dot)} {...shape} className={cx(lidOpen && !on ? 'fill-pv-ink/70' : color, looks)}
              initial={false} animate={lidOpen ? move : {x: 0, y: 0}}
              transition={reduced ? {duration: 0} : TRANSITION.smooth} data-lid-dot="" />
          ) : <circle key={dotKey(dot)} {...shape} className={cx(color, looks)} />;
        })}
        {blinks ? (
          <motion.g initial={{opacity: 0}} animate={{opacity: [0, 1, 1, 0, 0]}} data-car-blinks={blinks}
            transition={{duration: BLINK_S, times: [0, 0.12, 0.38, 0.5, 1], repeat: blinks - 1}}>
            {LIGHT_DOTS.map(dot => (
              <circle key={dotKey(dot)} cx={one(dot.x)} cy={one(dot.y)} r={4.1} className="fill-pv-car-light" />
            ))}
          </motion.g>
        ) : null}
      </svg>
    </div>
  );
});

export const DOT_COUNTS = {cloud: CLOUD.length, arcs: ARCS.length, arcsBroken: ARCS_BROKEN.length, bulb: BULB.length,
  car: CAR.length};

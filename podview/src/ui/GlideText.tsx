// One line of text that shows its end by itself when it does not fit (owner, 22 Dec): it rests at its beginning, glides
// calmly until the end is seen, rests there, glides back and rests, in a loop. A text that fits is a plain line: it
// never moves and costs nothing. In a GlideGroup (a player's title and artist, a list, a grid) only one line glides
// at a time, in reading order, on one clock. The markup holds the text once, so a screen reader reads it once.
//
// One move is one compositor animation of `transform`; between moves there is one timer and no layer. Overflow is
// measured by one shared ResizeObserver and written straight to the DOM, before paint and without a React render.
import {animate, useIsPresent, useReducedMotion} from 'motion/react';
import {createContext, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {useDocumentVisible} from '../lib/hooks/clock';
import {useIdleHomeOnBattery} from '../lib/motion/idle-home';
import {useShown} from '../lib/motion/shown';
import {still, watchFinger} from '../lib/motion/still';
import {cx} from './tv';

export const GLIDE = {
  /** Rest at the beginning before the first glide, at the end, between two lines of a group, and after a round. */
  startMs: 3000,
  endMs: 2000,
  turnMs: 2000,
  restMs: 8000,
  /** The calm constant speed, and how long it takes to reach it and to stop. */
  pxPerSecond: 30,
  rampMs: 600,
  /** The soft edge on the right. The end glides clear of it; the left edge lies outside the line's own box. */
  fade: 24,
} as const;

// Quadratic in and out: their speed at the joint is exactly the constant speed between them.
const SPEED_UP: [number, number, number, number] = [1 / 3, 0, 2 / 3, 1 / 3];
const SLOW_DOWN: [number, number, number, number] = [1 / 3, 2 / 3, 2 / 3, 1];

/** One glide there and back over `distance` px, as keyframes on one clock. */
export function glidePath(distance: number) {
  const cruise = (distance / GLIDE.pxPerSecond) * 1000;
  const ramp = Math.min(GLIDE.rampMs, cruise);
  const way = cruise + ramp;
  const total = 2 * way + GLIDE.endMs;
  const lead = (GLIDE.pxPerSecond * ramp) / 2000;
  const x = [0, lead, distance - lead, distance, distance, distance - lead, lead, 0];
  const at = [0, ramp, way - ramp, way, way + GLIDE.endMs, way + GLIDE.endMs + ramp, total - ramp, total];
  return {
    total,
    transform: x.map(value => `translateX(${String(-Math.round(value * 100) / 100)}px)`),
    times: at.map(value => value / total),
    ease: [SPEED_UP, 'linear', SLOW_DOWN, 'linear', SPEED_UP, 'linear', SLOW_DOWN] as const,
  };
}

interface Line {
  node: HTMLElement;
  // How far it must glide for its end to be seen; 0: it fits.
  distance: number;
  // Scrolled out of its list.
  offscreen: boolean;
  order: number;
}

// Lower `order` first, then as they are read.
const later = (a: Line, b: Line) => a.order === b.order
  ? !!(a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING) : b.order > a.order;

// The turns of one group. `held`: frozen where it is (a screen moves, a finger is down). `away`: not seen; it freezes,
// and starts over when it is back. `resting`: the glide under way finishes, and none starts.
class Turns {
  #lines = new Set<Line>();
  #last: Line | null = null;
  #moving: {line: Line; run: ReturnType<typeof animate>} | null = null;
  #timer = 0;
  #then: (() => void) | null = null;
  #due = 0;
  #left = 0;
  #held = false;
  #away = false;
  #resting = false;

  add(line: Line) {
    this.#lines.add(line);
  }

  remove(line: Line) {
    this.#lines.delete(line);
    this.changed(line);
  }

  /** A line has a new text, a new width, or went out of or into its list. The others keep their time: a status that
   *  changes under a title never sends the title back. */
  changed(line: Line) {
    if (this.#moving?.line === line) this.#restart();
    else if (!this.#moving && (!this.#then || !this.#waiting().length)) this.#wait(GLIDE.startMs, this.#next);
  }

  #restart() {
    this.#moving?.run.cancel();
    if (this.#moving) this.#moving.line.node.style.transform = '';
    this.#moving = null;
    this.#last = null;
    this.#wait(GLIDE.startMs, this.#next);
  }

  hold(held: boolean) {
    this.#held = held;
    this.#sync();
  }

  away(away: boolean) {
    if (this.#away === away) return;
    this.#away = away;
    this.#sync();
    if (!away) this.#restart();
  }

  rest(resting: boolean) {
    if (this.#resting === resting) return;
    this.#resting = resting;
    if (!this.#moving) this.#wait(GLIDE.startMs, this.#next);
  }

  stop() {
    this.#clear();
    this.#moving?.run.cancel();
    this.#moving = null;
  }

  #waiting() {
    return [...this.#lines].filter(line => line.distance > 0 && !line.offscreen)
      .sort((a, b) => later(a, b) ? -1 : 1);
  }

  #next = () => {
    const lines = this.#waiting();
    const last = this.#last;
    const line = last ? lines.find(item => later(last, item)) : lines[0];
    if (!line) {
      // The round is over (or the line it stopped at was the last one left).
      this.#last = null;
      if (lines.length) this.#wait(GLIDE.restMs, this.#next);
      return;
    }
    const {total, transform, times, ease} = glidePath(line.distance);
    const run = animate(line.node, {transform}, {duration: total / 1000, times, ease: [...ease]});
    this.#moving = {line, run};
    this.#wait(total, () => {
      run.cancel();
      line.node.style.transform = '';
      this.#moving = null;
      this.#last = line;
      const more = this.#waiting().some(item => later(line, item));
      if (!more) this.#last = null;
      this.#wait(more ? GLIDE.turnMs : GLIDE.restMs, this.#next);
    });
  };

  #clear() {
    window.clearTimeout(this.#timer);
    this.#timer = 0;
    this.#then = null;
  }

  // The one timer. Nothing waits when no line overflows, and none starts a glide while the group rests.
  #wait(ms: number, then: () => void) {
    this.#clear();
    if (!this.#moving && (this.#resting || !this.#waiting().length)) return;
    this.#then = then;
    this.#left = ms;
    if (!this.#frozen()) this.#start();
  }

  #frozen() {
    return this.#held || this.#away;
  }

  #start() {
    this.#due = performance.now() + this.#left;
    this.#timer = window.setTimeout(() => {
      const then = this.#then;
      this.#clear();
      then?.();
    }, this.#left);
  }

  #sync() {
    const frozen = this.#frozen();
    if (frozen && this.#timer) {
      window.clearTimeout(this.#timer);
      this.#timer = 0;
      this.#left = Math.max(0, this.#due - performance.now());
      this.#moving?.run.pause();
    } else if (!frozen && !this.#timer && this.#then) {
      this.#moving?.run.play();
      this.#start();
    }
  }
}

const Group = createContext<Turns | null>(null);

// One observer for every line: all widths are read first, then written, so a grid of lines lays out once.
const measured = new WeakMap<Element, (width: number) => (() => void) | undefined>();
let sizes: ResizeObserver | null = null;
function observeWidth(box: Element, measure: (width: number) => (() => void) | undefined) {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  sizes ??= new ResizeObserver(entries => {
    const writes = entries.map(entry => measured.get(entry.target)?.(entry.contentRect.width));
    for (const write of writes) write?.();
  });
  const observer = sizes;
  measured.set(box, measure);
  observer.observe(box);
  return () => {
    observer.unobserve(box);
    measured.delete(box);
  };
}

/** Lines that take turns: only one of them glides at a time. `resting`: the glide under way finishes and the lines
 *  stay at their beginning (the music is paused). A new song is a new group (`key`): everything starts over. */
export function GlideGroup({resting = false, children}: {resting?: boolean; children: ReactNode}) {
  const [turns] = useState(() => new Turns());
  const shown = useShown();
  const visible = useDocumentVisible();
  const present = useIsPresent();
  const unattended = useIdleHomeOnBattery();
  const away = !shown || !visible || !present || unattended;
  useLayoutEffect(() => {
    turns.away(away);
  }, [turns, away]);
  useEffect(() => {
    turns.rest(resting);
  }, [turns, resting]);
  useEffect(() => {
    const sync = () => {
      const {moves, finger} = still.getState();
      turns.hold(moves > 0 || finger);
    };
    sync();
    const off = still.subscribe(sync);
    return () => {
      off();
      turns.stop();
    };
  }, [turns]);
  return <Group value={turns}>{children}</Group>;
}

interface GlideTextProps {
  children: string;
  /** The line's own type, as on the plain truncated line it replaces. */
  className?: string;
  hidden?: boolean;
  /** In a GlideGroup: a lower one takes its turn first (today's column in the week); 0 unless told. */
  order?: number;
}

function GlideLine({turns, children: text, className, hidden, order = 0}: GlideTextProps & {turns: Turns}) {
  const reduced = useReducedMotion() ?? false;
  const box = useRef<HTMLSpanElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const frame = box.current;
    const node = line.current;
    if (!frame || !node || reduced) return;
    const entry: Line = {node, distance: 0, offscreen: false, order};
    turns.add(entry);
    let seen: IntersectionObserver | null = null;
    const measure = (width: number) => {
      const over = node.offsetWidth - width;
      const distance = width > 0 && over > 1 ? Math.ceil(over) + GLIDE.fade : 0;
      if (distance === entry.distance) return undefined;
      return () => {
        entry.distance = distance;
        frame.toggleAttribute('data-glide', distance > 0);
        if (distance > 0) {
          watchFinger();
          if (!seen && typeof IntersectionObserver !== 'undefined') {
            seen = new IntersectionObserver(([at]) => {
              const offscreen = at ? !at.isIntersecting : false;
              if (offscreen === entry.offscreen) return;
              entry.offscreen = offscreen;
              turns.changed(entry);
            });
            seen.observe(frame);
          }
        }
        turns.changed(entry);
      };
    };
    let off = observeWidth(frame, measure);
    // Another font has another width: measured again once the page's own has arrived.
    let live = true;
    const fonts = document.fonts as FontFaceSet | undefined;
    if (fonts?.status === 'loading') void fonts.ready.then(() => {
      if (!live) return;
      off();
      off = observeWidth(frame, measure);
    });
    return () => {
      live = false;
      off();
      seen?.disconnect();
      frame.removeAttribute('data-glide');
      node.style.transform = '';
      turns.remove(entry);
    };
  }, [turns, text, reduced, order]);
  return (
    <span ref={box} hidden={hidden} className={cx('group/glide block min-w-0 truncate', GLIDING, className)}>
      <span ref={line} className="group-data-[glide]/glide:inline-block">{text}</span>
    </span>
  );
}

// While it can glide: a soft edge instead of the dots. The left edge lies in 8 px outside the line's own box, so the
// beginning is whole at rest and dissolves as it leaves; the mask itself never changes.
const GLIDING = 'data-[glide]:-ml-2 data-[glide]:pl-2 data-[glide]:text-clip ' +
  'data-[glide]:[mask-image:linear-gradient(90deg,#0000,#000_8px,#000_calc(100%-24px),#0000)]';

function GlideAlone(props: GlideTextProps) {
  const turns = useContext(Group);
  return turns ? <GlideLine turns={turns} {...props} /> : null;
}

/** A line on its own, or one of its GlideGroup's. */
export function GlideText(props: GlideTextProps) {
  const turns = useContext(Group);
  if (turns) return <GlideLine turns={turns} {...props} />;
  return <GlideGroup><GlideAlone {...props} /></GlideGroup>;
}

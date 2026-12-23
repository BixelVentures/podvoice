// Where Kø stands (owner, 23 Dec: »'nu spiller' skal ligesom stå øverst og så kan man så scrolle modsat og se
// afspilte«).
// - On opening the song that plays is the first row in view; the lower edge of the last song heard fades out above it,
//   which is the only sign that there is more that way.
// - When the next song begins, the list glides one row up. After a tap far down it glides when the chosen song plays;
//   the songs that were skipped glide up with it and leave the list when nobody can see them.
// - It never moves under a finger or while somebody reads further up or down. Then the rows stay as they are, and the
//   list goes home after a quiet while, as an answer does (svar-present.tsx AUTO_RETURN_MS), or when Kø opens again.
// The page stands in its new place at once and only its picture glides there (one transform, one scroll): a tap in the
// middle of a glide is a tap, not a finger that stops a moving list (ui/tap.ts).
import {animate, useMotionValue, useReducedMotion} from 'motion/react';
import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {useShown} from '../../lib/motion/shown';
import {TRANSITION} from '../../lib/motion/tokens';
import {QUEUE_ROW} from '../../ui';
import {glideAlong, keepStill} from './queue-rows';
import type {Row} from './queue-rows';

/** How long nobody touches the list before it goes home. */
export const QUIET_MS = 20_000;
/** How much of the last song heard shows above the one that plays (px). */
const PEEK = 26;
/** A nudge this small is not reading: the list goes back to its place (px). */
const NUDGE = 24;
/** The list has come to rest this long after its last scroll or the finger's lift. */
const REST_MS = 150;
/** The card's own padding above its first row, and the page's under the card (px). */
const CARD = 8, FOOT = 24;

interface Geometry {
  /** Where the first row and the queue begin in the page, how much of its top the search covers, and its height. */
  first: number;
  begins: number;
  covered: number;
  height: number;
}

interface Drawn {
  rows: readonly Row[];
  /** `held`: the rows stand still for a reader. `gliding`: they are on their way home. */
  state: 'home' | 'held' | 'gliding';
}

function offsetIn(node: HTMLElement, port: HTMLElement) {
  let top = 0;
  for (let at: Element | null = node; at instanceof HTMLElement && at !== port; at = at.offsetParent) {
    top += at.offsetTop;
  }
  return top;
}
/** The page's scroll when the row `at` stands where the song that plays belongs: under the search and a glimpse of the
 * song before it, or where the card begins when none was heard. */
const homeOf = ({first, covered}: Geometry, at: number, heard: boolean) =>
  Math.max(0, at) * QUEUE_ROW + (heard ? first - covered - PEEK : 0);
const signed = (rows: readonly Row[]) => rows.map(row => `${row.key} ${row.part} ${row.item.id}`).join('|');

/** The rows to draw (`fresh` is what is known now), and their place. `unsure`: what follows is not known yet, so
 * nothing moves. `press` is told when a row is chosen: the list goes home when it plays. */
export function usePlace(fresh: readonly Row[], unsure: boolean) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  // A finger is on the list or it still rolls after one; somebody reads away from the song that plays; a row was
  // pressed out there, while this song played.
  const [touched, setTouched] = useState(false);
  const [away, setAway] = useState(false);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [drawn, setDrawn] = useState<Drawn>({rows: fresh, state: 'home'});
  const shown = useShown();
  if (!shown && (away || waiting)) {
    setAway(false);
    setWaiting(null);
  }
  const reduced = useReducedMotion() ?? false;
  const glide = useMotionValue(0);

  // What is drawn: still under a reader; else the way home; else what is known.
  const now = fresh.find(row => row.part === 'now')?.key ?? null;
  // The pressed row plays: the song it waited under may come again.
  if (waiting !== null && waiting !== now) setWaiting(null);
  const last = drawn.rows.find(row => row.part === 'now')?.key ?? null;
  const held = touched || away || unsure || waiting !== null;
  const kept = held ? keepStill(drawn.rows, fresh) : null;
  const along = !held && (drawn.state !== 'home' || last !== now) ? glideAlong(drawn.rows, fresh) : null;
  const rows = kept ?? along ?? fresh;
  const state = kept ? 'held' : along ? 'gliding' : 'home';
  if (state !== drawn.state || signed(rows) !== signed(drawn.rows)) setDrawn({rows, state});

  // Where the page stands and where home is; and whether somebody scrolled it since it last came to rest.
  const seen = useRef(0), home = useRef(0), moved = useRef(false);
  const quiet = useRef<ReturnType<typeof setTimeout>>(undefined);
  const gliding = useRef<ReturnType<typeof animate> | null>(null);
  const rest = useCallback(() => {
    clearTimeout(quiet.current);
    quiet.current = setTimeout(() => {
      setAway(false);
      setWaiting(null);
    }, QUIET_MS);
  }, []);
  useLayoutEffect(() => {
    const port = root?.closest<HTMLElement>('[data-screen="find"]');
    if (!root || !port) return;
    const bar = root.previousElementSibling;
    const list = root.querySelector<HTMLElement>('#queue');
    const measure = () => {
      const next = {first: (list ? offsetIn(list, port) : 0) + CARD, begins: offsetIn(root, port),
        covered: bar instanceof HTMLElement ? bar.offsetHeight : 0, height: port.clientHeight};
      setGeometry(was => was && (Object.keys(next) as (keyof Geometry)[]).every(key => was[key] === next[key])
        ? was : next);
    };
    measure();
    seen.current = port.scrollTop;
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    // The line in the heading comes and goes, and moves the card.
    for (const node of [port, bar, list, root.querySelector('#queue-meta')]) if (node) sizes?.observe(node);
    let finger = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const settled = () => {
      if (finger) return;
      setTouched(false);
      gliding.current?.play();
      if (moved.current) {
        setAway(Math.abs(port.scrollTop - home.current) > NUDGE);
        setWaiting(null);
      }
      moved.current = false;
      rest();
    };
    const later = () => {
      clearTimeout(settle);
      settle = setTimeout(settled, REST_MS);
    };
    const down = () => {
      finger = true;
      clearTimeout(settle);
      clearTimeout(quiet.current);
      gliding.current?.pause();
      setTouched(true);
    };
    const up = (event: Event) => {
      finger = 'touches' in event && (event as TouchEvent).touches.length > 0;
      later();
    };
    const scroll = () => {
      // The list's own move to its place is no reader.
      if (Math.abs(port.scrollTop - seen.current) < 1) return;
      seen.current = port.scrollTop;
      moved.current = true;
      clearTimeout(quiet.current);
      setTouched(true);
      later();
    };
    const lost = () => {
      if (document.hidden) up(new Event('lost'));
    };
    const passive = {passive: true};
    port.addEventListener('touchstart', down, passive);
    port.addEventListener('touchend', up, passive);
    port.addEventListener('touchcancel', up, passive);
    port.addEventListener('scroll', scroll, passive);
    document.addEventListener('visibilitychange', lost);
    return () => {
      sizes?.disconnect();
      clearTimeout(settle);
      clearTimeout(quiet.current);
      port.removeEventListener('touchstart', down);
      port.removeEventListener('touchend', up);
      port.removeEventListener('touchcancel', up);
      port.removeEventListener('scroll', scroll);
      document.removeEventListener('visibilitychange', lost);
    };
  }, [root, rest]);

  // The song that plays goes to the top whenever the rows may move.
  const at = rows.findIndex(row => row.part === 'now');
  const heard = fresh.some(row => row.part === 'heard');
  const order = rows.map(row => row.key).join('|');
  const stood = useRef<{order: string[]; now: string | null} | null>(null);
  useLayoutEffect(() => {
    const port = root?.closest<HTMLElement>('[data-screen="find"]');
    if (!port || !geometry) return;
    const before = stood.current;
    stood.current = {order: order.split('|'), now};
    const target = homeOf(geometry, at, heard);
    home.current = target;
    if (state === 'held') return;
    const from = now === null || !before ? -1 : before.order.indexOf(now);
    const seenAt = from * QUEUE_ROW - seen.current + glide.get();
    if (port.scrollTop !== target) port.scrollTop = target;
    seen.current = port.scrollTop;
    // Kø just opened, or what was heard is read a moment later: the song that plays is simply there.
    const opens = from < 0 || (state === 'home' && before?.now === now);
    const shift = opens ? 0 : seenAt - (at * QUEUE_ROW - seen.current);
    const arrived = () => { setDrawn(was => (was.state === 'gliding' ? {...was, state: 'home'} : was)); };
    // Already on its way there.
    if (Math.abs(shift - glide.get()) < 0.5 && gliding.current) return;
    gliding.current?.stop();
    glide.jump(shift);
    if (state === 'home' && !shift) {
      gliding.current = null;
      return;
    }
    const move = animate(glide, 0, reduced ? {duration: 0} : TRANSITION.smooth);
    gliding.current = move;
    void move.then(() => {
      if (gliding.current !== move) return;
      gliding.current = null;
      arrived();
    });
  }, [root, geometry, glide, order, now, at, heard, state, reduced]);
  useEffect(() => () => { gliding.current?.stop(); }, []);
  // Room under a short queue, so that the song that plays can stand at the top.
  const room = at > 0 && geometry ? geometry.height + homeOf(geometry, at, heard) - geometry.begins - FOOT : undefined;
  const press = () => {
    if (Math.abs(seen.current - home.current) <= NUDGE) return;
    moved.current = false;
    setAway(false);
    setWaiting(now);
    rest();
  };
  return {setRoot, rows, glide, room, press};
}

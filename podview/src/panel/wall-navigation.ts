// Chad can only request a view on the screen that started this conversation. No synthetic
// clicks, commands, URLs or player actions. The stack (including its nested back rules) owns the move.
import {modalOpen} from './health';
import {currentScreen, useNav} from './nav';
import type {Destination, NavState} from './nav';

const destinations = ['home', 'back', 'find', 'music', 'radio', 'lights', 'weather', 'timers',
  'robot', 'vehicle', 'answers', 'tasks', 'recipes'] as const satisfies readonly (Destination | 'back')[];
type View = typeof destinations[number];
const known = (value: unknown): value is View =>
  typeof value === 'string' && (destinations as readonly string[]).includes(value);

function available() {
  if (typeof document === 'undefined' || document.visibilityState === 'hidden' || modalOpen()) return false;
  try {
    const host = window.parent.document;
    if (host !== document && (host.visibilityState === 'hidden' || modalOpen(host))) return false;
  } catch { return false; }
  const main = document.querySelector('main[aria-label="PodView"]');
  return !!main && !main.closest('[data-covered], [inert], [hidden], [aria-hidden=true]');
}

function mounted(nav: NavState) {
  const page = currentScreen(nav);
  const layer = document.querySelector<HTMLElement>(
    `main[aria-label="PodView"] [data-screen="${page}"][data-place="center"]`,
  );
  const view = layer?.querySelector<HTMLElement>(`#${page === 'lights' ? 'light' : page}-view`);
  if (!layer || !view || view.closest('[inert], [hidden], [aria-hidden=true]')) return false;
  // A prewarmed, still invisible layer or a Suspense/error placeholder is not a visible destination.
  const style = getComputedStyle(layer);
  if (style.pointerEvents === 'none' || style.visibility === 'hidden' ||
      (style.opacity && Number(style.opacity) < 0.5) || !view.getClientRects().length) return false;
  if (page === 'find') return !!view.querySelector('#queue') === (nav.findPages.at(-1)?.kind === 'queue');
  return true;
}

function move(destination: View, nav: NavState) {
  if (destination === 'home') nav.home();
  else if (destination === 'back') nav.back();
  else if (destination === 'answers' && currentScreen(nav) === 'answers') nav.openAnswer(null);
  else nav.push(destination);
}

/** One bounded set of receipts per live socket. Replaying a back after another tap must never pop twice. */
export class WallNavigation {
  readonly #seen = new Set<string>();
  #pending: number | null = null;
  readonly #connection: string;
  #seq: number;

  constructor(connection: string, seq: number) {
    this.#connection = connection;
    this.#seq = seq;
  }

  // TalkConnection serialises all server messages. A stale frame can never move the current view.
  receive(message: Record<string, unknown>) {
    const {seq} = message;
    if (message.v !== 2 || message.connection_id !== this.#connection || typeof seq !== 'number' ||
        !Number.isSafeInteger(seq) || seq <= this.#seq) return false;
    this.#seq = seq;
    return true;
  }

  request(message: Record<string, unknown>, active: () => boolean, revealBoard: () => void,
    send: (result: Record<string, unknown>) => void) {
    const {request_id, destination} = message;
    if (typeof request_id !== 'string' || !/^[a-f0-9]{32}$/.test(request_id) || this.#seen.has(request_id)) return;
    const reply = (status: 'opened' | 'rejected') => {
      send({type: 'navigate_result', request_id, destination: known(destination) ? destination : null, status});
    };
    if (this.#seen.size >= 128) {
      reply('rejected');
      return;
    }
    this.#seen.add(request_id);
    const before = useNav.getState();
    if (!known(destination) || this.#pending !== null || !active() || !available() ||
        (destination === 'back' && before.stack.length === 1)) {
      reply('rejected');
      return;
    }
    const start = performance.now();
    move(destination, before);
    const nav = useNav.getState();
    // Fixed-width boards park behind Chad when speech starts. An explicit request for one
    // moves the ongoing conversation to the existing topbar control instead.
    if (currentScreen(nav) === 'recipes' || currentScreen(nav) === 'tasks') revealBoard();
    const check = () => {
      this.#pending = null;
      const now = useNav.getState();
      if (!active() || !available() || now.stack !== nav.stack || now.findPages !== nav.findPages ||
          performance.now() - start > 3000) reply('rejected');
      else if (mounted(nav)) reply('opened');
      else this.#pending = window.setTimeout(check, 50);
    };
    // Never acknowledge the old render before React has committed a same-screen destination.
    this.#pending = window.setTimeout(check, 32);
  }

  close() {
    if (this.#pending !== null) window.clearTimeout(this.#pending);
    this.#pending = null;
  }
}

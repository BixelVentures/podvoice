// Chad can only request a view on the screen that started this conversation. No synthetic
// clicks, commands, URLs or player actions. The stack (including its nested back rules) owns the move.
import {modalOpen} from './health';
import {currentScreen, useNav} from './nav';
import type {Destination, NavState} from './nav';
import {goToStep, useRecipeSession} from '../screens/recipe/session';
import type {StepWish} from '../screens/recipe/session';
import {useLightSession} from './screens/light-session';
import {openDay} from './screens/tasks-tile';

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

// One specific thing on the page: a recipe (its source URL) or a step of one, a chores day, a light room, an answer.
interface Wish {
  item?: string;
  step?: StepWish;
}
// What the page shows of it, as the add-on reads it (podvoice/gatekeeper/talk.py receive_navigation).
interface Shown {
  item?: string;
  step?: number;
  state?: 'finished' | 'other_recipe';
}

function wishOf(destination: View, {item, step}: Record<string, unknown>): Wish | null {
  const wish: Wish = {};
  if (item !== undefined) {
    if (typeof item !== 'string' || !item || item.length > 2048 ||
        !['recipes', 'tasks', 'lights', 'answers'].includes(destination)) return null;
    wish.item = item;
  }
  if (step !== undefined) {
    if (destination !== 'recipes' || (step !== 'next' && step !== 'previous' &&
        !(typeof step === 'number' && Number.isInteger(step) && step >= 1 && step <= 200))) return null;
    // Without a name it is the recipe in progress, else the one last opened.
    const {session, open} = useRecipeSession.getState();
    const id = wish.item ?? session?.id ?? open;
    if (!id) return null;
    wish.item = id;
    wish.step = step;
  }
  return wish;
}

function moveTo(destination: View, nav: NavState, {item}: Wish) {
  if (!item) {
    move(destination, nav);
    return;
  }
  if (destination === 'recipes') {
    useRecipeSession.getState().show(item);
    useRecipeSession.getState().setPane('steps');
    nav.push('recipe');
  } else if (destination === 'answers') {
    nav.push('answers');
    nav.openAnswer(item);
  } else {
    if (destination === 'tasks') openDay(item);
    else useLightSession.setState({selected: item});
    move(destination, nav);
  }
}

// null = the page has not drawn it (yet).
function shownOf(page: string, {item, step}: Wish): Shown | null {
  if (!item) return {};
  const view = document.querySelector<HTMLElement>(
    `main[aria-label="PodView"] [data-screen="${page}"] #${page === 'lights' ? 'light' : page}-view`);
  if (!view) return null;
  if (page === 'tasks') return view.dataset.day === item ? {item} : null;
  if (page === 'lights') return view.querySelector(`[data-room-id="${CSS.escape(item)}"]`) ? {item} : null;
  if (page === 'answers') return {item};
  if (!view.querySelector('#recipe-hero-title') || useRecipeSession.getState().open !== item) return null;
  if (!step) return {item};
  const now = goToStep(item, step, view.querySelectorAll('[data-step]').length);
  if (typeof now !== 'number') return {item, state: now ?? 'other_recipe'};
  // Only the page's own scroll area moves: scrollIntoView would also shift the clipped layers around it.
  const row = view.querySelector(`[data-step="${String(now)}"]`)?.getBoundingClientRect();
  const port = view.closest<HTMLElement>('[data-screen]');
  if (row && port) port.scrollTop += row.top - port.getBoundingClientRect().top - port.clientHeight / 3;
  return {item, step: now};
}

// The same screens and the same answer: Svar notes its context in its route on its own.
const place = (nav: NavState) => nav.stack.map(route => `${route.screen}:${route.answer?.id ?? ''}`).join('|');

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
    const reply = (status: 'opened' | 'rejected', shown: Shown = {}) => {
      send({type: 'navigate_result', request_id, destination: known(destination) ? destination : null, status, ...shown});
    };
    if (this.#seen.size >= 128) {
      reply('rejected');
      return;
    }
    this.#seen.add(request_id);
    const before = useNav.getState();
    const wish = known(destination) ? wishOf(destination, message) : null;
    if (!known(destination) || !wish || this.#pending !== null || !active() || !available() ||
        (destination === 'back' && before.stack.length === 1)) {
      reply('rejected');
      return;
    }
    const start = performance.now();
    moveTo(destination, before, wish);
    const nav = useNav.getState();
    // Fixed-width boards park behind Chad when speech starts. An explicit request for one
    // moves the ongoing conversation to the existing topbar control instead.
    if (currentScreen(nav) === 'recipes' || currentScreen(nav) === 'tasks') revealBoard();
    const check = () => {
      this.#pending = null;
      const now = useNav.getState();
      if (!active() || !available() || place(now) !== place(nav) || now.findPages !== nav.findPages ||
          performance.now() - start > 3000) reply('rejected');
      else if (mounted(nav)) {
        const shown = shownOf(currentScreen(nav), wish);
        // The page is there but not the thing: a day or a room it does not have is never said to be shown.
        if (shown) reply('opened', shown);
        else if (performance.now() - start > 2000) reply('opened');
        else this.#pending = window.setTimeout(check, 50);
      } else this.#pending = window.setTimeout(check, 50);
    };
    // Never acknowledge the old render before React has committed a same-screen destination.
    this.#pending = window.setTimeout(check, 32);
  }

  close() {
    if (this.#pending !== null) window.clearTimeout(this.#pending);
    this.#pending = null;
  }
}

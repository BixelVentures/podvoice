// Navigation for the HA panel, in one Zustand store: the screen stack (level = depth), the direction of the last
// move (the transition reads it), the screens kept mounted, and the room the page is about. Any tap wins at once, also
// mid-transition: the stack changes immediately and motion/react retargets from wherever the screens are.
//
// Bounded mounting (designed for ~10 screens): Hjem, the current screen and the previous one stay mounted and warm,
// so going back and forth never builds a screen. A screen is built on its first visit, or a moment earlier when the
// finger lands on its tile (prewarm); the previous screen is let go after a while without a visit (forget).
//
// The room: a tap on a room chip wins for the session; else the room in the panel's URL (/podview/<area_id>, so each
// wall tablet's kiosk URL fixes its room); else the integration's default area; else the main room (room.ts).
import type {AnswerContext} from './wall-talk';
import {create} from 'zustand';
import type {FindItem} from '../lib/ha/find-music';

export type FindPage =
  | {kind: 'collection'; title: string}
  | {kind: 'mix'; title: string; item: FindItem}
  | {kind: 'search'; title: 'Søg'}
  | {kind: 'queue'; title: 'Kø'; direct?: true};

// A cover tap inside Find musik is the same destination as the queue tab. Revisiting the same
// page unwinds to it, so there is never more than one page of each kind and the stack cannot grow indefinitely.
// What is opened from Kø lies on top of it, also when a page of its kind lies under Kø: Tilbage always leads to Kø.
function openPage(pages: FindPage[], page: FindPage) {
  const at = pages.findIndex(entry => entry.kind === page.kind);
  if (page.kind === 'queue' && at >= 0) return pages.slice(0, at + 1);
  if (at >= 0 && at < queueAt(pages)) return [...pages.filter((_, index) => index !== at), page];
  return at < 0 ? [...pages, page] : [...pages.slice(0, at), page];
}

export type ScreenId =
  | 'home'
  | 'find'
  | 'radio'
  | 'lights'
  | 'weather'
  | 'timers'
  | 'robot'
  | 'vehicle'
  | 'answers'
  | 'tasks'
  | 'recipes'
  | 'recipe'
  | 'house';

// The player's 'music' shortcut opens Kø in Find musik. It has no screen or stack layer of its own.
export type Destination = ScreenId | 'music';
export const directQueue = (page?: FindPage) => page?.kind === 'queue' && page.direct === true;
export const queueAt = (pages: readonly FindPage[]) => pages.findIndex(page => page.kind === 'queue');

export interface Route {
  screen: ScreenId;
  // A full-width interruption (e.g. Svar) can open Kø itself. Resume the original Find page on Back.
  resumeFind?: FindPage[];
  answer?: {id: string; presented: boolean; expanded?: string; context?: AnswerContext;
    /** Shown as a picture with Chad in it (screens/SvarDetail.tsx), not as a card beside him. */
    board?: boolean};

}

export interface NavState {
  stack: Route[];
  findPages: FindPage[];
  openAnswer: (id: string | null, presented?: boolean, context?: AnswerContext, board?: boolean) => void;
  expandAnswer: (id: string | null) => void;
  openFind: (page: FindPage) => void;
  // 1 = forward (push), -1 = back.
  direction: 1 | -1;
  // The last change happened out of sight (under Ro): the stack shows it at once, with no move of its own.
  instant: boolean;
  // The screen shown before the current one (kept mounted until forgotten).
  previous: ScreenId | null;
  // A screen built ahead of its visit (the finger is on its tile).
  warm: ScreenId | null;
  // The room chosen by a tap this session; null = the URL's room.
  room: string | null;
  // The area id in the panel's URL (/podview/<area_id>), or null.
  routeRoom: string | null;
  push: (screen: Destination) => void;
  back: () => void;
  home: () => void;
  // Ro's card opens its screen: Hjem and that screen on top, set at once under Ro (only Ro's dissolve is seen).
  jump: (screen: ScreenId) => void;
  prewarm: (screen: ScreenId) => void;
  forget: (screen: ScreenId) => void;
  // No one touched the wall for a while: Hjem, in the URL's room.
  idle: () => void;
  setRoom: (room: string) => void;
  setRouteRoom: (room: string | null) => void;
}

const HOME: Route = {screen: 'home'};
const top = (stack: Route[]): ScreenId => stack.at(-1)?.screen ?? 'home';

export const useNav = create<NavState>(set => ({
  stack: [HOME],
  findPages: [],
  openAnswer: (id, presented = false, context, asBoard) => {
    set(state => {
      const current = state.stack.at(-1);
      if (current?.screen !== 'answers') return state;
      const next = {...current};
      // Not said: as the open one, until Svar has the answer itself (Answers.tsx).
      const board = asBoard ?? current.answer?.board;
      if (id) next.answer = {id, presented, ...(context ? {context} : {}), ...(board ? {board} : {})};
      else delete next.answer;
      return {stack: [...state.stack.slice(0, -1), next]};
    });
  },
  expandAnswer: id => {
    set(state => {
      const current = state.stack.at(-1);
      if (current?.screen !== 'answers' || !current.answer) return state;
      const answer = {...current.answer};
      if (id) answer.expanded = id;
      else delete answer.expanded;
      return {stack: [...state.stack.slice(0, -1), {...current, answer}]};
    });
  },
  openFind: page => {
    set(state => ({findPages: openPage(state.findPages, page)}));
  },
  direction: 1,
  instant: false,
  previous: null,
  warm: null,
  room: null,
  routeRoom: null,
  push: destination => {
    set(state => {
      const previous = top(state.stack);
      const queue = destination === 'music';
      const screen = queue ? 'find' : destination;
      if (previous === screen) {
        if (queue) return {findPages: openPage(state.findPages, {kind: 'queue', title: 'Kø'})};
        // »Lyt nu«: away from Kø and from what was opened there.
        const at = queueAt(state.findPages);
        return screen === 'find' && at >= 0 ? {findPages: state.findPages.slice(0, at)} : state;
      }
      const route: Route = previous === 'find' ? {screen, resumeFind: state.findPages} : {screen};
      let findPages = state.findPages;
      if (screen === 'find') {
        const interrupted = state.stack.some(entry => entry.screen === 'find');
        const prior = interrupted ? findPages.filter(page => page.kind !== 'queue') : [];
        findPages = queue ? [...prior, {kind: 'queue', title: 'Kø', direct: true}] : [];
      }
      return {findPages, stack: [...state.stack, route], direction: 1, instant: false, previous, warm: null};
    });
  },
  back: () => {
    set(state => {
      const previous = top(state.stack);
      const route = state.stack.at(-1);
      if (route?.screen === 'answers' && route.answer && (route.answer.expanded || !route.answer.presented)) {
        const next = {...route};
        if (route.answer.expanded) {
          next.answer = {...route.answer};
          delete next.answer.expanded;
        } else delete next.answer;
        return {stack: [...state.stack.slice(0, -1), next]};
      }
      if (previous === 'find' && state.findPages.length && !directQueue(state.findPages.at(-1))) {
        return {findPages: state.findPages.slice(0, -1)};
      }
      if (state.stack.length <= 1) return state;
      const findPages = state.stack.at(-1)?.resumeFind ?? state.findPages;
      return {stack: state.stack.slice(0, -1), findPages, direction: -1, instant: false, previous};
    });
  },
  home: () => {
    set(state => (state.stack.length > 1
      // Keep the outgoing view intact while it fades. A new visit starts at its own destination.
      ? {stack: [HOME], direction: -1, instant: false, previous: top(state.stack)} : state));
  },
  jump: screen => {
    set(state => {
      if (screen === 'home') {
        return state.stack.length > 1 ? {stack: [HOME], findPages: [], direction: -1, instant: true, previous: top(state.stack)}
          : state;
      }
      if (state.stack.length === 2 && top(state.stack) === screen) return state;
      return {stack: [HOME, {screen}], findPages: [], direction: 1, instant: true, previous: top(state.stack), warm: null};
    });
  },
  prewarm: screen => {
    set(state => (state.warm === screen || top(state.stack) === screen ? state : {warm: screen}));
  },
  forget: screen => {
    set(state => {
      if (state.previous !== screen && state.warm !== screen) return state;
      return {
        previous: state.previous === screen ? null : state.previous,
        warm: state.warm === screen ? null : state.warm,
      };
    });
  },
  idle: () => {
    set(state => {
      if (state.stack.length === 1 && state.room === null) return state;
      const left = state.stack.length > 1 ? top(state.stack) : state.previous;
      return {stack: [HOME], findPages: [], direction: -1, instant: false, previous: left, room: null};
    });
  },
  setRoom: room => {
    set({room});
  },
  setRouteRoom: routeRoom => {
    set(state => (state.routeRoom === routeRoom ? state : {routeRoom, room: null}));
  },
}));

export const currentScreen = (state: NavState): ScreenId => top(state.stack);
export const level = (state: NavState) => state.stack.length - 1;

// The screens that are mounted now: Hjem, the current, the previous and a prewarmed one, in a stable order.
export function mountedScreens(state: NavState, order: readonly ScreenId[]): ScreenId[] {
  const keep = new Set<ScreenId>(['home', top(state.stack)]);
  // A cooking detour can cross several screens and outlast the previous-screen timer.
  // Retain the recipe's compact pane and its exact scroll positions until leaving its stack.
  if (state.stack.some(route => route.screen === 'recipe')) keep.add('recipe');
  if (state.previous) keep.add(state.previous);
  if (state.warm) keep.add(state.warm);
  return order.filter(id => keep.has(id));
}

// The area id in HA's panel route ({prefix: '/podview', path: '/<area_id>'}), or null.
export function routeArea(route: unknown): string | null {
  const path = (route as {path?: unknown} | null)?.path;
  if (typeof path !== 'string') return null;
  const first = path.split('/').find(Boolean) ?? '';
  let area: string;
  try {
    area = decodeURIComponent(first);
  } catch {
    return null;
  }
  return /^[A-Za-z0-9_-]{1,128}$/.test(area) ? area : null;
}

export function resetNav() {
  useNav.setState({stack: [HOME], findPages: [], direction: 1, instant: false, previous: null, warm: null, room: null,
    routeRoom: null});
}

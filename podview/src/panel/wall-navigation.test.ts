import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {currentScreen, mountedScreens, resetNav, useNav} from './nav';
import {useRecipeSession} from '../screens/recipe/session';
import {useLightSession} from './screens/light-session';
import {WallNavigation} from './wall-navigation';

let wall: WallNavigation;
let counter = 0;
const send = vi.fn<(result: Record<string, unknown>) => void>();
const board = vi.fn();
const nav = useNav.getState;
const open = (destination: string, active = true, wish: Record<string, unknown> = {}) => {
  const message = {type: 'navigate', destination, ...wish, request_id: (++counter).toString(16).padStart(32, '0')};
  wall.request(message, () => active, board, send);
};

function mount(id: string) {
  const root = document.querySelector('main');
  if (!root) throw Error('missing main');
  root.innerHTML = `<div data-screen="${id}" data-place="center"><section id="${id === 'lights' ? 'light' : id}-view"></section></div>`;
  const view = root.querySelector('section');
  if (!view) throw Error('missing view');
  vi.spyOn(view, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 80, 60)] as unknown as DOMRectList);
  return view;
}

beforeEach(() => {
  resetNav();
  vi.useFakeTimers();
  document.body.innerHTML = '<main aria-label="PodView"></main>';
  wall = new WallNavigation('c'.repeat(32), 1);
  send.mockClear();
  board.mockClear();
});

afterEach(() => {
  wall.close();
  resetNav();
  document.body.replaceChildren();
  vi.useRealTimers();
});

it('declines unrecognised, out-of-session, covered, modal, hidden and impossible back requests', () => {
  open('https://invalid.example');
  open('back');
  open('tasks', false);
  document.body.setAttribute('data-covered', '');
  open('weather');
  document.body.removeAttribute('data-covered');
  document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>');
  open('home');
  document.querySelector('[role=dialog]')?.remove();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  open('recipes');
  expect(send).toHaveBeenCalledTimes(6);
  expect(send.mock.calls.every(([msg]) => msg.status === 'rejected')).toBe(true);
  expect(currentScreen(nav())).toBe('home');
  expect(board).not.toHaveBeenCalled();
});

it.each(['recipes', 'tasks', 'find', 'answers', 'robot', 'vehicle', 'lights', 'weather', 'radio', 'timers'])(
  'waits until %s is usable, then returns to the original cooking screen', destination => {
    nav().push('recipes');
    nav().push('recipe');
    const recipe = nav().stack.at(-1);
    open(destination);
    expect(currentScreen(nav())).toBe(destination);
    const view = mount(destination);
    view.setAttribute('inert', '');
    vi.advanceTimersByTime(200);
    expect(send).not.toHaveBeenCalled();
    view.removeAttribute('inert');
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({destination, status: 'opened'}));
    expect(board).toHaveBeenCalledTimes(['tasks', 'recipes'].includes(destination) ? 1 : 0);
    nav().forget('recipe');
    expect(mountedScreens(nav(), ['recipe'])).toEqual(['recipe']);
    open('back');
    expect(nav().stack.at(-1)).toBe(recipe);
    mount('recipe');
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({destination: 'back', status: 'opened'}));
  });

it('opens the actual Find queue and lets a touch override pending navigation', () => {
  open('music');
  expect(currentScreen(nav())).toBe('find');
  const view = mount('find');
  vi.advanceTimersByTime(150);
  expect(send).not.toHaveBeenCalled();
  view.innerHTML = '<div id="queue"></div>';
  vi.advanceTimersByTime(100);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({destination: 'music', status: 'opened'}));
  open('find');
  expect(nav().findPages).toEqual([]);
  nav().push('lights');
  vi.advanceTimersByTime(100);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({destination: 'find', status: 'rejected'}));
  expect(currentScreen(nav())).toBe('lights');
});

it('does not act twice, queue a conflicting request or confirm an unmounted destination', () => {
  wall.request({destination: 'find', request_id: 'bad'}, () => true, board, send);
  expect(currentScreen(nav())).toBe('home');
  open('recipes');
  open('lights');
  expect(send).toHaveBeenCalledWith(expect.objectContaining({destination: 'lights', status: 'rejected'}));
  expect(currentScreen(nav())).toBe('recipes');
  vi.advanceTimersByTime(3200);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({destination: 'recipes', status: 'rejected'}));
});

const RECIPE = 'https://example.test/boller';
const STEPS = '<h1 id="recipe-hero-title"></h1><ol><li data-step="1"></li><li data-step="2"></li><li data-step="3"></li></ol>';
const cook = (steps: number[] | null, id = RECIPE) => {
  useRecipeSession.setState({open: id, session: steps && {id, steps, ingredients: [], startedAt: Date.now()}});
};
const ask = (wish: Record<string, unknown>, html = STEPS) => {
  open('recipes', true, wish);
  mount('recipe').innerHTML = html;
  vi.advanceTimersByTime(100);
  return send.mock.lastCall?.[0];
};

it('opens one recipe and waits until it is drawn', () => {
  cook(null, 'https://example.test/other');
  open('recipes', true, {item: RECIPE});
  expect(currentScreen(nav())).toBe('recipe');
  expect(useRecipeSession.getState().open).toBe(RECIPE);
  const view = mount('recipe');
  vi.advanceTimersByTime(200);
  expect(send).not.toHaveBeenCalled();
  view.innerHTML = STEPS;
  vi.advanceTimersByTime(100);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({destination: 'recipes', status: 'opened', item: RECIPE}));
  expect(useRecipeSession.getState().session).toBeNull();
});

it('goes to a step, the next and the previous one of the recipe being cooked, once per request', () => {
  cook(null);
  expect(ask({step: 2})).toMatchObject({status: 'opened', item: RECIPE, step: 2});
  expect(useRecipeSession.getState().session?.steps).toEqual([0]);
  expect(ask({step: 'next'})).toMatchObject({step: 3});
  vi.advanceTimersByTime(3000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(ask({step: 'previous'})).toMatchObject({step: 2});
  expect(ask({step: 9})).toMatchObject({step: 3});
  expect(ask({step: 'next'})).toMatchObject({item: RECIPE, state: 'finished'});
});

it('never ends another recipe in progress and refuses a step without any recipe', () => {
  cook([0], 'https://example.test/other');
  expect(ask({item: RECIPE, step: 2})).toMatchObject({status: 'opened', state: 'other_recipe'});
  expect(useRecipeSession.getState().session).toMatchObject({id: 'https://example.test/other', steps: [0]});
  useRecipeSession.setState({open: null, session: null});
  expect(ask({step: 'next'})).toMatchObject({status: 'rejected'});
  expect(ask({step: 0})).toMatchObject({status: 'rejected'});
});

it('opens a chores day, a light room and an answer, and says so only when they are there', () => {
  open('tasks', true, {item: '2026-12-24'});
  mount('tasks').dataset.day = '2026-12-24';
  vi.advanceTimersByTime(100);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status: 'opened', item: '2026-12-24'}));
  open('lights', true, {item: 'stue'});
  mount('lights').innerHTML = '<div data-room-id="stue"></div>';
  vi.advanceTimersByTime(100);
  expect(useLightSession.getState().selected).toBe('stue');
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status: 'opened', item: 'stue'}));
  open('answers', true, {item: 'a1'});
  expect(nav().stack.at(-1)?.answer?.id).toBe('a1');
  mount('answers');
  nav().openAnswer('a1', false, {receipt_id: 'a1'} as never);
  vi.advanceTimersByTime(100);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({status: 'opened', item: 'a1'}));
  open('lights', true, {item: 'kælder'});
  mount('lights');
  vi.advanceTimersByTime(2500);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({destination: 'lights', status: 'opened'}));
  expect(send.mock.lastCall?.[0]).not.toHaveProperty('item');
});

it('refuses an item on a page that has none', () => {
  open('weather', true, {item: 'x'});
  open('recipes', true, {item: 3});
  expect(send.mock.calls.map(([msg]) => msg.status)).toEqual(['rejected', 'rejected']);
  expect(currentScreen(nav())).toBe('home');
});

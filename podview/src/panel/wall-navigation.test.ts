import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {currentScreen, mountedScreens, resetNav, useNav} from './nav';
import {WallNavigation} from './wall-navigation';

let wall: WallNavigation;
let counter = 0;
const send = vi.fn<(result: Record<string, unknown>) => void>();
const board = vi.fn();
const nav = useNav.getState;
const open = (destination: string, active = true) => {
  const message = {type: 'navigate', destination, request_id: (++counter).toString(16).padStart(32, '0')};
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

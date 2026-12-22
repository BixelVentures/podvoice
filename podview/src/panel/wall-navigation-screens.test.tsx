// Chad's »vis mig …« on the real screens: the page he asks for is the page people see, and the answer is what it shows.
import {act, render, waitFor} from '@testing-library/react';
import {beforeEach, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {useRecipeSession} from '../screens/recipe/session';
import {currentScreen, resetNav, useNav} from './nav';
import {Shell} from './Shell';
import {WallNavigation} from './wall-navigation';

const BURGER = 'https://meyers.dk/opskrifter/burgerboller';
const text = (selector: string) => document.querySelector(selector)?.textContent ?? '';
let counter = 0;

async function ask(destination: string, wish: Record<string, unknown>) {
  const send = vi.fn<(result: Record<string, unknown>) => void>();
  const wall = new WallNavigation('c'.repeat(32), 1);
  act(() => {
    wall.request({destination, ...wish, request_id: (++counter).toString(16).padStart(32, '0')}, () => true, vi.fn(), send);
  });
  await waitFor(() => { expect(send).toHaveBeenCalledTimes(1); }, {timeout: 5000});
  return send.mock.calls[0]?.[0];
}

beforeEach(async () => {
  resetNav();
  localStorage.clear();
  useRecipeSession.setState({open: null, session: null});
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 80, 60)] as unknown as DOMRectList);
  const own: {fake: FakeHass | null} = {fake: null};
  own.fake = createFakeHass({confirmMs: 30, onChange: hass => { act(() => { transport.setHass(hass); }); }});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(own.fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  await waitFor(() => { expect(text('#home-view')).not.toBe(''); });
});

it('opens Burgerboller, goes to a step and on to the next one, and the page stands there', async () => {
  expect(await ask('recipes', {item: BURGER})).toMatchObject({status: 'opened', item: BURGER});
  expect(currentScreen(useNav.getState())).toBe('recipe');
  expect(text('#recipe-hero-title')).toBe('Burgerboller');
  expect(await ask('recipes', {step: 2})).toMatchObject({status: 'opened', item: BURGER, step: 2});
  await waitFor(() => { expect(document.querySelector('[data-step="2"]')).toHaveProperty('dataset.current', 'true'); });
  expect(document.querySelector('[data-step="1"]')).toHaveProperty('dataset.done', 'true');
  expect(await ask('recipes', {step: 'next'})).toMatchObject({step: 3});
  await waitFor(() => { expect(document.querySelector('[data-step="3"]')).toHaveProperty('dataset.current', 'true'); });
});

it('opens a day in Pligter and a room in Lys as the screens draw them', async () => {
  await ask('tasks', {});
  await waitFor(() => { expect(document.getElementById('tasks-view')?.dataset.day).toMatch(/^\d{4}-\d\d-\d\d$/); });
  const today = new Date(`${document.getElementById('tasks-view')?.dataset.day ?? ''}T12:00:00Z`);
  // Another day of the same week: the day before, on a Monday the day after.
  today.setUTCDate(today.getUTCDate() + (today.getUTCDay() === 1 ? 1 : -1));
  const other = today.toISOString().slice(0, 10);
  expect(await ask('tasks', {item: other})).toMatchObject({status: 'opened', item: other});
  expect(document.getElementById('tasks-view')?.dataset.day).toBe(other);
  await ask('lights', {});
  const rooms = [...document.querySelectorAll<HTMLElement>('#light-view [data-room-id]')].map(room => room.dataset.roomId);
  const room = rooms.at(-1);
  expect(await ask('lights', {item: room})).toMatchObject({status: 'opened', item: room});
  expect(await ask('lights', {item: 'findes-ikke'})).not.toHaveProperty('item');
});

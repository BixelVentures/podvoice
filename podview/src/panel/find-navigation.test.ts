import {expect, it} from 'vitest';
import {currentScreen, resetNav, useNav} from './nav';

it('keeps the player cover and queue tab on one stack and goes back to the actual detail', () => {
  resetNav();
  const nav = useNav.getState();
  nav.push('find');
  nav.openFind({kind: 'collection', title: 'Hør igen'});
  nav.push('music');
  nav.push('music');
  expect(currentScreen(useNav.getState())).toBe('find');
  expect(useNav.getState().findPages.map(page => page.kind)).toEqual(['collection', 'queue']);
  nav.back();
  expect(useNav.getState().findPages.at(-1)?.title).toBe('Hør igen');
  nav.back();
  expect(currentScreen(useNav.getState())).toBe('find');
  nav.back();
  expect(currentScreen(useNav.getState())).toBe('home');
});

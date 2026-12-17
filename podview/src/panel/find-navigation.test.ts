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

it.each(['home', 'tasks', 'recipes', 'recipe', 'answers'] as const)(
  'opens the same queue directly from %s and goes back there in one tap', from => {
    resetNav();
    const nav = useNav.getState();
    nav.push(from);
    nav.push('music');
    nav.push('music');
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(useNav.getState().findPages.map(page => page.kind)).toEqual(['queue']);
    nav.back();
    expect(currentScreen(useNav.getState())).toBe(from);
  },
);

it('restores a collection interrupted by Svar and a direct visit to Kø from the mini player', () => {
  resetNav();
  const nav = useNav.getState();
  nav.push('find');
  nav.openFind({kind: 'collection', title: 'Favoritter'});
  nav.push('answers');
  nav.push('music');
  expect(useNav.getState().findPages.at(-1)?.kind).toBe('queue');
  nav.back();
  expect(currentScreen(useNav.getState())).toBe('answers');
  nav.back();
  expect(currentScreen(useNav.getState())).toBe('find');
  expect(useNav.getState().findPages.at(-1)?.title).toBe('Favoritter');
});

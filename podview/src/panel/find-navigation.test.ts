import {describe, expect, it} from 'vitest';
import {currentScreen, directQueue, resetNav, useNav} from './nav';
import type {FindPage} from './nav';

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

describe('a page opened from Kø lies on top of it (owner, 23 Dec)', () => {
  const list = (id: string): FindPage => ({kind: 'mix', title: id,
    item: {kind: 'playlist', uri: `spotify:playlist:${id.padEnd(22, '0')}`, name: id, byline: null, artwork: null}});
  const kinds = () => useNav.getState().findPages.map(page => page.kind);

  it('Tilbage from the playlist leads to Kø, also when the queue was opened from a playlist', () => {
    resetNav();
    const nav = useNav.getState();
    nav.push('find');
    nav.openFind(list('Fredagsbar'));
    nav.push('music');
    nav.openFind(list('Fredagsbar'));
    expect(kinds()).toEqual(['queue', 'mix']);
    nav.back();
    expect(kinds()).toEqual(['queue']);
    nav.back();
    expect(kinds()).toEqual([]);
    expect(currentScreen(useNav.getState())).toBe('find');
  });

  it('a search opened from Kø goes back there, and the visit that began in Kø ends where it began', () => {
    resetNav();
    const nav = useNav.getState();
    nav.push('music');
    nav.openFind({kind: 'search', title: 'Søg'});
    nav.openFind(list('Bon Iver'));
    expect(kinds()).toEqual(['queue', 'search', 'mix']);
    nav.back();
    nav.back();
    expect(directQueue(useNav.getState().findPages.at(-1))).toBe(true);
    nav.back();
    expect(currentScreen(useNav.getState())).toBe('home');
  });

  it('going round and round never makes the way back longer than one page of each kind', () => {
    resetNav();
    const nav = useNav.getState();
    nav.push('find');
    nav.openFind({kind: 'collection', title: 'Fortsæt'});
    for (let round = 0; round < 6; round += 1) {
      nav.openFind(list(`Liste${String(round)}`));
      nav.openFind({kind: 'search', title: 'Søg'});
      nav.push('music');
      nav.openFind({kind: 'search', title: 'Søg'});
      nav.openFind(list('Igen'));
    }
    expect(new Set(kinds()).size).toBe(kinds().length);
    expect(kinds().length).toBeLessThanOrEqual(4);
  });

  it('»Lyt nu« from a page that lies on Kø leaves Kø and what lies on it', () => {
    resetNav();
    const nav = useNav.getState();
    nav.push('music');
    nav.openFind(list('Fredagsbar'));
    nav.push('find');
    expect(kinds()).toEqual([]);
    expect(currentScreen(useNav.getState())).toBe('find');
  });
});

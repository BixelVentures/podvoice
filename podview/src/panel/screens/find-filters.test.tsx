import {act, render, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {resetFindChoices} from '../../lib/ha/find-music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';

it('filters the one mixed response, restores the category after Kø and starts a new search on Alt', async () => {
  resetNav();
  resetFindChoices();
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => {useNav.getState().push('find');});
  const view = document.querySelector<HTMLElement>('#find-view');
  if (!view) throw new Error('Find musik was not mounted');
  const find = within(view);
  const user = userEvent.setup();
  const field = find.getByRole('searchbox', {name: 'Søg efter musik'});
  const searches = () => fake.calls.filter(call => call.service === 'music_search' && call.data.kind === 'all');
  const choose = (name: string) => user.click(find.getByRole('radio', {name}));
  await user.type(field, 'bon iver{Enter}');
  await find.findByRole('button', {name: 'Afspil Bon Iver · Kunstner'});
  const filters = find.getByRole('radiogroup', {name: 'Filtrér søgeresultater'});
  expect(within(filters).getAllByRole('radio').map(item => item.textContent))
    .toEqual(['Alt', 'Sange', 'Playlister', 'Kunstnere', 'Album', 'Podcasts']);
  for (const category of ['Sange', 'Playlister', 'Album', 'Podcasts', 'Kunstnere']) {
    await choose(category);
    const results = find.getByRole('group', {name: 'Søgeresultater'});
    expect([...results.querySelectorAll('h2')].map(n => n.textContent)).toEqual([category]);
  }
  expect(find.getAllByRole('button', {name: 'Afspil Bon Iver · Kunstner'})).toHaveLength(1);
  await choose('Kø');
  expect(find.queryByRole('group', {name: 'Søgeresultater'})).toBeNull();
  await choose('Lyt nu');
  expect(find.getByRole('radio', {name: 'Kunstnere', checked: true})).toBeTruthy();
  expect(searches()).toHaveLength(1);
  await user.clear(field);
  await user.type(field, 'flume{Enter}');
  await find.findByRole('button', {name: 'Afspil Flume · Bon Iver'});
  expect(find.getByRole('radio', {name: 'Alt', checked: true})).toBeTruthy();
  await choose('Sange');
  expect(find.getAllByRole('button', {name: 'Afspil Flume · Bon Iver'})).toHaveLength(1);
  await choose('Podcasts');
  expect(find.getByText('Ingen podcasts fundet. Prøv Alt eller et andet søgeord.')).toBeTruthy();
  expect(searches()).toHaveLength(2);
  expect(fake.calls.some(call => call.service === 'play_media')).toBe(false);
});

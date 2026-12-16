import {render, waitFor} from '@testing-library/react';
import {expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {HomeScreen} from './Home';

it('keeps four fixed rows on Hjem with large weather and music, tasks beside music and no answers tile', async () => {
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  const {container} = render(<Providers><HomeScreen /></Providers>);
  const grid = container.querySelector('#home-view > .grid');
  await waitFor(() => {
    expect(grid?.querySelector('#home-vehicle')).toBeTruthy();
    expect(grid?.querySelector('#home-robot')).toBeTruthy();
  });
  const slots = [...(grid?.children ?? [])].map(cell => [
    cell.querySelector('[data-kind]')?.getAttribute('data-kind'),
    cell.classList.contains('col-span-2') ? 2 : 1,
    cell.classList.contains('row-span-2') ? 2 : 1,
  ]);
  expect(slots).toEqual([
    ['vejr', 2, 2], ['robot', 2, 1], ['lys', 1, 1], ['tesla', 1, 1],
    ['musik', 2, 2], ['pligter', 1, 1], ['opskrift', 1, 1], ['timer', 1, 1], ['radio', 1, 1],
  ]);
  expect(grid?.classList.contains('grid-cols-[repeat(4,172px)]')).toBe(true);
  expect(grid?.classList.contains('auto-rows-[220px]')).toBe(true);
});

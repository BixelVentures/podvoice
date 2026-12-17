import {act, render, waitFor} from '@testing-library/react';
import {expect, it} from 'vitest';
import {Providers} from '../app/Providers';
import {addonAnswers} from '../lib/ha/fixtures/addon';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetNav, useNav} from './nav';
import {Shell} from './Shell';

it('hands off to exactly one mini player only while the room player is hidden', async () => {
  resetNav();
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  const {container} = render(<Providers><Shell /></Providers>);
  const count = () => container.querySelectorAll('[data-topbar="right"] #mini-player').length;
  expect(count()).toBe(0);
  const nav = useNav.getState();
  act(() => { nav.push('recipes'); });
  await waitFor(() => { expect(count()).toBe(1); });
  act(() => { nav.back(); });
  expect(count()).toBe(0);
  act(() => { nav.push('tasks'); });
  expect(count()).toBe(1);
  // Chad shares the right column with the mini player for both populated and empty history.
  act(() => { nav.push('answers'); });
  await waitFor(() => { expect(container.textContent).toContain('2 svar'); });
  expect(count()).toBe(0);
  expect(container.querySelectorAll('#panel-mini-player')).toHaveLength(1);
  const saved = addonAnswers.state;
  try {
    addonAnswers.state = 'empty';
    act(() => { fake.pushAll('podvoice/answers_subscribe'); });
    await waitFor(() => { expect(container.textContent).toContain('Ingen svar endnu'); });
    expect(count()).toBe(0);
    expect(container.querySelectorAll('#panel-mini-player')).toHaveLength(1);
  } finally {
    addonAnswers.state = saved;
  }
  act(() => { nav.home(); });
  expect(count()).toBe(0);
});

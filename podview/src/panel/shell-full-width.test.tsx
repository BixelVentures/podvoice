import {act, render, waitFor} from '@testing-library/react';
import {expect, it} from 'vitest';
import {Providers} from '../app/Providers';
import {addonAnswers} from '../lib/ha/fixtures/addon';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetNav, useNav} from './nav';
import {Shell} from './Shell';
import {resetWallTalk, useWallTalk} from './wall-talk';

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

it('keeps a board opened by voice usable with Stop in the topbar and returns to the panel on back', async () => {
  resetNav();
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  const {container, unmount} = render(<Providers><Shell /></Providers>);
  try {
    act(() => {
      useWallTalk.setState({phase: 'followup', board: true});
      useNav.getState().push('tasks');
    });
    await waitFor(() => { expect(container.querySelector('#tasks-view')).toBeTruthy(); });
    expect(container.querySelector('#tasks-view')?.closest('[inert]')).toBeNull();
    expect(container.querySelector('#open-talk')?.textContent).toContain('Stop');
    expect(container.querySelectorAll('#mini-player')).toHaveLength(1);
    act(() => { useNav.getState().back(); });
    expect(useWallTalk.getState().phase).toBe('followup');
    expect(container.querySelector('#panel-mini-player')).toBeTruthy();
    expect(container.querySelector('#open-talk')).toBeNull();
  } finally {
    unmount();
    resetWallTalk();
  }
});

it('separates reading an answer from an incoming Chad card and restores the chosen turn', async () => {
  resetNav();
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  const {container, unmount} = render(<Providers><Shell /></Providers>);
  const nav = useNav.getState();
  const inBar = () => container.querySelector('#open-talk');
  const inPanel = () => container.querySelector('#chad-panel-action');
  const card = () => container.querySelector('[data-answer-card][data-answer-current=true]:not([hidden])');
  try {
    addonAnswers.followUp = true;
    act(() => {
      nav.push('answers');
      fake.pushAll('podvoice/answers_subscribe');
      nav.openAnswer('f'.repeat(32));
    });
    await waitFor(() => { expect(card()?.textContent).toContain('Lyset fra Månen'); });
    const selected = card();
    expect(inBar()).toBeTruthy();
    expect(inPanel()).toBeNull();
    for (const phase of ['starting', 'listening', 'thinking', 'speaking', 'followup'] as const) {
      act(() => { useWallTalk.setState({phase}); });
      expect(inBar()).toBeNull();
      expect(inPanel()).toBeTruthy();
      expect(card()).toBe(selected);
      expect(container.querySelector('#mini-player')).toBeNull();
      expect(container.querySelector('#panel-mini-player')).toBeTruthy();
    }
    act(() => { useWallTalk.setState({phase: 'idle'}); });
    expect(inBar()).toBeTruthy();
    expect(card()).toBe(selected);
    expect(container.querySelector('[data-answer-turn][aria-current=true]')?.textContent).toContain('Månen');
    // A card coming from Chad stays beside him, even if it arrives after speech ended.
    act(() => { nav.openAnswer('f'.repeat(32), true); });
    expect(inPanel()).toBeTruthy();
    expect(inBar()).toBeNull();
    act(() => { nav.expandAnswer('f'.repeat(32)); });
    expect(inBar()).toBeTruthy();
    expect(inPanel()).toBeNull();
    act(() => { nav.expandAnswer(null); });
    expect(inPanel()).toBeTruthy();
  } finally {
    addonAnswers.followUp = false;
    unmount();
    resetWallTalk();
  }
});

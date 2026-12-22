// One move, one start: the title, the player column and the screen change together (docs/MOTION.md).
import {act, render, waitFor} from '@testing-library/react';
import {MotionGlobalConfig} from 'motion/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetNav, useNav} from './nav';
import {PREFETCH_TIMING} from './prefetch';
import {CHAD_BUILD_MS, Shell} from './Shell';

beforeEach(() => {
  resetNav();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(createFakeHass().hass);
  transport.resync();
});
afterEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  vi.restoreAllMocks();
});

const title = () => document.querySelector('#header-title')?.textContent;
const column = () => document.querySelector<HTMLElement>('aside[aria-label="Rummets musik"]');

it('keeps the title and the player until the opened screen is built, then changes them with it', async () => {
  render(<Providers><Shell /></Providers>);
  MotionGlobalConfig.skipAnimations = false;
  const waiting: FrameRequestCallback[] = [];
  const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(run => waiting.push(run));
  act(() => { useNav.getState().push('recipes'); });
  await act(async () => { await Promise.resolve(); });
  expect(title()).toBe('Hjem');
  expect(column()?.getAttribute('aria-hidden')).toBeNull();
  // Its first frames are painted: everything goes at once.
  for (let round = 0; round < 4; round++) {
    await act(async () => {
      for (const run of waiting.splice(0)) run(performance.now());
      await new Promise(resolve => setTimeout(resolve, 60));
    });
  }
  frames.mockRestore();
  await waitFor(() => { expect(title()).toBe('Opskrifter'); });
  expect(column()?.getAttribute('aria-hidden')).toBe('true');
});

it('changes the title at once when a push is undone before its screen is built', async () => {
  render(<Providers><Shell /></Providers>);
  MotionGlobalConfig.skipAnimations = false;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  act(() => { useNav.getState().push('tasks'); });
  await act(async () => { await Promise.resolve(); });
  act(() => { useNav.getState().back(); });
  expect(title()).toBe('Hjem');
  act(() => { useNav.getState().push('find'); });
  expect(title()).toBe('Find musik');
});

it('lets the player leave with its column instead of emptying its place first', () => {
  render(<Providers><Shell /></Providers>);
  const player = () => column()?.querySelector('[role="article"], article');
  expect(player()).toBeTruthy();
  act(() => { useNav.getState().push('recipes'); });
  expect(column()?.getAttribute('aria-hidden')).toBe('true');
  for (let node = player(); node && node !== column(); node = node.parentElement) {
    expect((node as HTMLElement).hidden).toBe(false);
    expect((node as HTMLElement).style.display).not.toBe('none');
  }
});

it('builds Chad in a quiet moment, out of reach and undrawn, and shows that same panel later', async () => {
  vi.useFakeTimers();
  try {
    render(<Providers><Shell /></Providers>);
    const panels = () => document.querySelectorAll<HTMLElement>('[data-voice-panel]');
    expect(panels()).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(CHAD_BUILD_MS + PREFETCH_TIMING.idleTimeoutMs); });
    expect(panels()).toHaveLength(1);
    const built = panels()[0];
    const waiting = built?.closest<HTMLElement>('[inert]');
    expect(waiting?.style.visibility).toBe('hidden');
    expect(document.querySelector('#chad-panel-action, #panel-mini-player')).toBeNull();
    // Svar has Chad beside it: the panel that waited, not a new one.
    act(() => { useNav.getState().push('answers'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(panels()).toHaveLength(1);
    expect(panels()[0]).toBe(built);
    expect(built?.closest('[inert]')).toBeNull();
    expect(document.querySelectorAll('#chad-panel-action')).toHaveLength(1);
    expect(document.querySelectorAll('#panel-mini-player')).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

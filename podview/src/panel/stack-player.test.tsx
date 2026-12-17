import {act, fireEvent, render, waitFor} from '@testing-library/react';
import {animate, MotionGlobalConfig, useReducedMotion} from 'motion/react';
import {afterEach, expect, it, vi} from 'vitest';
import {TRANSITION} from '../lib/motion/tokens';
import {mountedScreens, resetNav, useNav} from './nav';
import type {ScreenId} from './nav';
import {ScreenStack} from './stack';

vi.mock('motion/react', async importOriginal => {
  const motion = await importOriginal<{animate: typeof animate}>();
  return {...motion, animate: vi.fn(motion.animate), useReducedMotion: vi.fn(() => false)};
});

const order: ScreenId[] = ['home', 'tasks', 'recipes', 'recipe', 'answers', 'find'];
function Stack() {
  const nav = useNav();
  return (
    <ScreenStack mounted={mountedScreens(nav, order)} wide={id => !['home', 'find'].includes(id)}
      render={id => {
        if (id === 'home') return <button data-widget="" data-opens="find">Musik</button>;
        if (id === 'find') return <img alt="" loading="lazy" />;
        return id;
      }} />
  );
}

afterEach(() => {
  MotionGlobalConfig.skipAnimations = true;
  vi.mocked(useReducedMotion).mockReturnValue(false);
  act(() => { resetNav(); });
  vi.clearAllMocks();
});

it.each(['home', 'find'] as const)('anchors the %s end fade outside native scrolling, following its edges',
  async screen => {
    if (screen === 'find') useNav.getState().push('find');
    const view = render(<Stack />);
    const port = view.container.querySelector<HTMLElement>(`[data-screen="${screen}"]`);
    const frame = port?.parentElement;
    if (!port || !frame) throw new Error('missing screen');
    expect(port.querySelector('.sticky.bottom-0')).toBeNull();
    const fade = frame.querySelector('.bottom-0 i');
    expect(fade?.closest('[data-pv-scroll]')).toBeNull();
    expect(fade?.closest('.mr-3.pointer-events-none.absolute')).toBeTruthy();
    expect(!!port.querySelector('.sticky.top-0')).toBe(screen !== 'find');
    Object.defineProperties(port, {clientHeight: {value: 706}, scrollHeight: {value: 1160}});
    fireEvent.scroll(port);
    await waitFor(() => { expect(frame.dataset.edge).toBe('end'); });
    port.scrollTop = 90;
    fireEvent.scroll(port);
    await waitFor(() => { expect(frame.dataset.edge).toBe('start end'); });
    port.scrollTop = 454;
    fireEvent.scroll(port);
    await waitFor(() => { expect(frame.dataset.edge).toBe('start'); });
    expect(port.dataset.edge).toBe('start');
  });

it.each(['tasks', 'recipes', 'recipe', 'answers'] as const)(
  'opens the queue from %s with the player fade before the first frame, without forcing lazy cover reads',
  from => {
    MotionGlobalConfig.skipAnimations = false;
    const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined);
    useNav.getState().push(from);
    render(<Stack />);
    act(() => { useNav.getState().push('music'); });
    expect(animate).toHaveBeenCalledWith(expect.anything(), 1, TRANSITION.fade);
    expect(animate).toHaveBeenCalledWith(expect.anything(), 0, TRANSITION.fade);
    expect(decode).not.toHaveBeenCalled();
  },
);

it.each([false, true])('starts Find musik without waiting for cover decode or paint (reduced: %s)', async reduced => {
  MotionGlobalConfig.skipAnimations = false;
  vi.mocked(useReducedMotion).mockReturnValue(reduced);
  const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined);
  const view = render(<Stack />);
  fireEvent.pointerDown(view.getByRole('button', {name: 'Musik'}));
  act(() => { useNav.getState().prewarm('find'); });
  act(() => { useNav.getState().push('find'); });
  // The lower layer waits one microtask for its sibling to register, never a frame.
  await Promise.resolve();
  expect(decode).not.toHaveBeenCalled();
  for (const target of [0, 1]) {
    expect(animate).toHaveBeenCalledWith(expect.anything(), target,
      reduced ? TRANSITION.reduced : expect.objectContaining(TRANSITION.quick));
  }
  expect(!!view.container.querySelector('[data-morph="surface"]')).toBe(!reduced);
  // An immediate reversal must not leave the clone or the hidden source behind when it lands.
  act(() => { useNav.getState().back(); });
  await waitFor(() => { expect(view.container.querySelector('[data-morph]')).toBeNull(); });
  expect(view.getByRole('button', {name: 'Musik'}).style.opacity).toBe('');
  expect(view.container.querySelector('[data-screen="find"]')?.hasAttribute('inert')).toBe(true);
});

it.each(['panel', 'host'] as const)('restores a cold push after a %s-only app switch loses its frames', async origin => {
  const host = Object.assign(new EventTarget(), {document: new EventTarget()});
  if (origin === 'host') vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
  MotionGlobalConfig.skipAnimations = false;
  const view = render(<Stack />);
  const frames = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
  try {
    act(() => { useNav.getState().push('tasks'); });
    await act(async () => { await Promise.resolve(); });
    expect(frames).toHaveBeenCalled();
  } finally {
    frames.mockRestore();
  }
  const current = view.container.querySelector<HTMLElement>('[data-screen="tasks"]');
  expect(current?.style.pointerEvents).toBe('none');
  expect(view.container.querySelector('[data-screen="home"]')?.hasAttribute('inert')).toBe(true);
  if (origin === 'host') host.document.dispatchEvent(new Event('visibilitychange'));
  else fireEvent(window, new Event('pageshow'));
  await waitFor(() => { expect(current?.style.pointerEvents).toBe('auto'); });
  expect(current?.style.opacity).toBe('1');
  expect(useNav.getState().stack.at(-1)?.screen).toBe('tasks');
});

it('settles an interrupted widget grow and removes its clone without waiting for a stopped spring', async () => {
  MotionGlobalConfig.skipAnimations = false;
  const view = render(<Stack />);
  const stop = vi.fn();
  const stalled = {stop, finished: new Promise<void>(() => undefined)} as unknown as ReturnType<typeof animate>;
  vi.mocked(animate).mockReturnValueOnce(stalled).mockReturnValueOnce(stalled);
  fireEvent.pointerDown(view.getByRole('button', {name: 'Musik'}));
  act(() => { useNav.getState().push('find'); });
  await Promise.resolve();
  expect(view.container.querySelector('[data-morph="surface"]')).toBeTruthy();
  fireEvent(document, new Event('visibilitychange'));
  expect(view.container.querySelector('[data-morph]')).toBeNull();
  expect(stop).toHaveBeenCalledTimes(2);
  const current = view.container.querySelector<HTMLElement>('[data-screen="find"]');
  await waitFor(() => { expect(current?.style.pointerEvents).toBe('auto'); });
  act(() => { useNav.getState().back(); });
  await waitFor(() => { expect(view.getByRole('button', {name: 'Musik'}).style.opacity).toBe(''); });
});

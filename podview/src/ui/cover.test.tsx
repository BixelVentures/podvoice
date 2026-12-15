import {act, fireEvent, render, renderHook, waitFor} from '@testing-library/react';
import {expect, it} from 'vitest';
import {useCover} from './Cover';
import {Player} from './Player';

const player = (cover: string | null) => (
  <Player mode="mine" title="Holocene" picker={{label: 'Her', 'aria-label': 'Vælg højttaler'}} cover={cover} />
);

it('offers a failed cover again only after the item has changed, ignoring an old image error', () => {
  const {result, rerender} = renderHook((src: string) => useCover(src), {initialProps: 'A'});
  const firstError = result.current.onError;
  act(firstError);
  rerender('A');
  expect(result.current.src).toBeNull();
  rerender('B');
  expect(result.current.src).toBe('B');
  rerender('A');
  expect(result.current.src).toBe('A');
  act(firstError);
  expect(result.current.src).toBe('A');
});

it('the player keeps the disc behind slow covers and after a load error', async () => {
  const {container, rerender} = render(player('A'));
  const disc = () => container.querySelector('[data-cover="placeholder"]');
  const image = (src: string) => container.querySelector<HTMLImageElement>(`img[src="${src}"]`);
  const visible = () => disc()?.parentElement?.style.opacity;
  expect(visible()).toBe('1');
  const first = image('A');
  if (!first) throw Error('Missing first cover');
  fireEvent.load(first);
  await waitFor(() => { expect(visible()).toBe('0'); });
  rerender(player('B'));
  await waitFor(() => { expect(image('A')).toBeNull(); });
  expect(visible()).toBe('1');
  const next = image('B');
  if (!next) throw Error('Missing second cover');
  fireEvent.error(next);
  await waitFor(() => { expect(image('B')).toBeNull(); });
  expect(visible()).toBe('1');
  rerender(player(null));
  expect(visible()).toBe('1');
});

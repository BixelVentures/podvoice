import {act, fireEvent, render, renderHook, waitFor} from '@testing-library/react';
import {expect, it} from 'vitest';
import {CoverArt, useCover} from './Cover';
import {Player} from './Player';

const player = (cover: string | null) => (
  <Player mode="mine" title="Holocene" picker={{label: 'Her', 'aria-label': 'Vælg højttaler'}} cover={cover} />
);

it('gives each title stable, decorative local artwork that fills even a wide cover', () => {
  const {container, rerender} = render(<CoverArt title="Easy Jazz & Soft Piano" />);
  const art = () => container.querySelector('[data-cover="art"]');
  expect(art()?.getAttribute('aria-hidden')).toBe('true');
  expect(art()?.getAttribute('preserveAspectRatio')).toBe('xMidYMid slice');
  expect(art()?.querySelector('image, img, text')).toBeNull();
  const original = art()?.outerHTML;
  rerender(<CoverArt title="Danish Pop & Rock" />);
  expect(art()?.outerHTML).not.toBe(original);
  rerender(<CoverArt title="Easy Jazz & Soft Piano" />);
  expect(art()?.outerHTML).toBe(original);
});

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

it('the player keeps local art for a named track behind slow covers and after a load error', async () => {
  const {container, rerender} = render(player('A'));
  const art = () => container.querySelector('[data-cover="art"]');
  const image = (src: string) => container.querySelector<HTMLImageElement>(`img[src="${src}"]`);
  const visible = () => art()?.parentElement?.style.opacity;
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

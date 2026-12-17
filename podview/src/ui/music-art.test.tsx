import {fireEvent, render} from '@testing-library/react';
import {expect, it} from 'vitest';
import {QueueRow} from './Queue';
import {MixCover, QuickPick, ShelfCover, ShelfTile, TopResult} from './Shelf';

it('keeps art behind the mix title and on every kind of music card, even with no Spotify URL', () => {
  const item = {title: 'Happy Morning', label: 'Åbn', line: 'Musik', cover: null, onPress: () => undefined};
  const {container} = render(<>
    <MixCover {...item} />
    <QuickPick {...item} />
    <TopResult {...item} />
    <ShelfTile {...item} round />
    <QueueRow {...item} artist="Test" index={1} />
  </>);
  expect(container.querySelectorAll('[data-cover="art"]')).toHaveLength(5);
  expect(container.querySelector('[data-cover="placeholder"]')).toBeNull();
});

it('uses local art until each visit loads, and keeps it if the new picture fails', () => {
  const {container, rerender} = render(<ShelfCover title="A" src="A" />);
  const art = () => container.querySelector('[data-cover="art"]');
  const image = () => {
    const img = container.querySelector('img');
    if (!img) throw Error('Missing Spotify cover');
    return img;
  };
  expect(art()).toBeTruthy();
  fireEvent.load(image());
  expect(art()).toBeNull();
  rerender(<ShelfCover title="B" src="B" />);
  expect(art()).toBeTruthy();
  fireEvent.error(image());
  expect(art()).toBeTruthy();
  expect(container.querySelector('img')).toBeNull();
});

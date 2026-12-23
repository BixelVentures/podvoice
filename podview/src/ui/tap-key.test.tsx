// Owner, 23 Dec: a quick tap on Tilbage sinks the key, but nothing happens; only a slow tap works. A quick finger
// slides a little, and the tap guard took more than 10 px for a scroll, also where there is nothing to scroll.
import {fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {Button} from './Button';
import {ScrollArea} from './ScrollArea';
import {resetTapGuard} from './tap';
import {Topbar} from './Topbar';

afterEach(resetTapGuard);

function slide(key: HTMLElement, dx: number, dy: number, end: 'up' | 'cancel' = 'up') {
  const at = {pointerId: 1, pointerType: 'touch', clientX: 50, clientY: 36};
  const to = {...at, clientX: 50 + dx, clientY: 36 + dy};
  fireEvent.pointerDown(key, at);
  fireEvent.pointerMove(key, to);
  if (end === 'cancel') fireEvent.pointerCancel(key, to);
  else {
    fireEvent.pointerUp(key, to);
    fireEvent.click(key);
  }
}

function bar() {
  const back = vi.fn();
  const hold = vi.fn();
  render(<Topbar back={{onPress: back, onHold: hold}} heading="Vejr" svar={{onPress: vi.fn(), current: false}} weather={null} onRest={vi.fn()}
    clock="11.40" date="Ons. 23. dec." />);
  return {back, hold, key: screen.getByRole('button', {name: 'Tilbage'})};
}

it('a quick tap that slides on Tilbage goes back, every time', () => {
  const {back, hold, key} = bar();
  slide(key, 2, 12);
  slide(key, 22, 3);
  slide(key, 11, 11);
  expect(back).toHaveBeenCalledTimes(3);
  expect(hold).not.toHaveBeenCalled();
});

it('a real swipe across the bar and a cancelled touch are still no press', () => {
  const {back, key} = bar();
  slide(key, 180, 0);
  slide(key, 0, 0, 'cancel');
  expect(back).not.toHaveBeenCalled();
});

function listed(edge: string) {
  const press = vi.fn();
  render(<ScrollArea data-testid="list"><Button onPress={press}>Lampe</Button></ScrollArea>);
  screen.getByTestId('list').dataset.edge = edge;
  return {press, key: screen.getByRole('button', {name: 'Lampe'})};
}

it('in a list with more to see the same slide is a scroll, never a press', () => {
  const {press, key} = listed('end');
  slide(key, 2, 12);
  expect(press).not.toHaveBeenCalled();
});

it('a slide across a list that scrolls up and down is still a press; a drag along the row is not', () => {
  const {press, key} = listed('end');
  slide(key, 14, 3);
  expect(press).toHaveBeenCalledTimes(1);
  slide(key, 30, 0);
  expect(press).toHaveBeenCalledTimes(1);
});

it('in a list that shows everything there is nothing to scroll, so the slide is a press', () => {
  const {press, key} = listed('');
  slide(key, 2, 12);
  expect(press).toHaveBeenCalledTimes(1);
});

it('a cover that is dragged keeps its slide', () => {
  const press = vi.fn();
  render(<div data-pv-drag=""><Button onPress={press}>Cover</Button></div>);
  slide(screen.getByRole('button', {name: 'Cover'}), 14, 0);
  expect(press).not.toHaveBeenCalled();
});

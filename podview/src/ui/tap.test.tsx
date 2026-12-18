import {fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {Button} from './Button';
import {ScrollArea} from './ScrollArea';
import {resetTapGuard} from './tap';

afterEach(() => {
  resetTapGuard();
  vi.useRealTimers();
});

function shelf() {
  vi.useFakeTimers({toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout']});
  const play = vi.fn();
  render(
    <ScrollArea data-testid="page">
      <ScrollArea axis="x" data-testid="shelf"><Button onPress={play}>Afspil</Button></ScrollArea>
    </ScrollArea>,
  );
  const card = screen.getByRole('button', {name: 'Afspil'});
  const page = screen.getByTestId('page');
  const row = screen.getByTestId('shelf');
  const touch = {pointerId: 1, pointerType: 'touch', clientX: 48, clientY: 72};
  function glide(list: HTMLElement) {
    fireEvent.scroll(list);
    vi.advanceTimersByTime(16);
    fireEvent.scroll(list);
  }
  const settled = (list: HTMLElement) => { fireEvent(list, new Event('scrollend')); };
  function tap(whileDown?: () => void) {
    fireEvent.pointerDown(card, touch);
    whileDown?.();
    fireEvent.pointerUp(card, touch);
    fireEvent.click(card);
  }
  return {page, row, card, play, glide, settled, tap, touch};
}

it('accepts the first tap on a music card once its scrolling page has finished', () => {
  const {page, play, glide, settled, tap} = shelf();
  glide(page);
  settled(page);
  vi.advanceTimersByTime(24);
  tap();
  expect(play).toHaveBeenCalledTimes(1);
});

it('does not turn a finger stopping a moving shelf into playback when scrollend arrives during that touch', () => {
  const {row, play, glide, settled, tap} = shelf();
  glide(row);
  tap(() => { settled(row); });
  expect(play).not.toHaveBeenCalled();
  tap();
  expect(play).toHaveBeenCalledTimes(1);
});

it('a settled shelf does not clear a moving parent, a new glide, a swipe or a cancelled press', () => {
  const {page, row, card, play, glide, settled, tap, touch} = shelf();
  glide(page);
  glide(row);
  settled(row);
  tap();
  settled(page);
  glide(row);
  tap();
  settled(row);
  tap(() => {
    fireEvent.pointerMove(card, {...touch, clientX: 85});
    settled(row);
  });
  tap(() => {
    fireEvent.pointerCancel(card, touch);
    settled(row);
  });
  expect(play).not.toHaveBeenCalled();
});

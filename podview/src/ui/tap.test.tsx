// K1/K2 of the interaction contract (review-interaction §2, §8): a press shows in the first frame where nothing
// scrolls and waits only in a list that can scroll; a quick tap's look starts pressed and fades out one way (never a
// dip after the lift); and a touch that stops a list in flight is a drag, never a tap.
import {fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Button} from './Button';
import {ScrollArea} from './ScrollArea';
import {MOMENTUM_MS, RELEASE_FADE_MS, resetTapGuard, tapOnly, wasDrag} from './tap';

const touch = {pointerType: 'touch'} as const;

// A finger that throws a list: the browser takes the move for its scroll (pointercancel), and the list coasts on.
function fling(target: HTMLElement, pointerId: number) {
  fireEvent.pointerDown(target, {pointerId, clientX: 10, clientY: 200, ...touch});
  fireEvent.pointerMove(target, {pointerId, clientX: 10, clientY: 60, ...touch});
  fireEvent.pointerCancel(target, {pointerId, clientX: 10, clientY: 60, ...touch});
}

function tap(target: HTMLElement, pointerId: number) {
  fireEvent.pointerDown(target, {pointerId, clientX: 10, clientY: 10, ...touch});
  fireEvent.pointerUp(target, {pointerId, clientX: 10, clientY: 10, ...touch});
  fireEvent.click(target);
}

describe('the kit\'s press (K1, K2)', () => {
  let now = 1000;
  const animate = vi.fn();
  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    animate.mockReset();
    Object.defineProperty(HTMLElement.prototype, 'animate', {configurable: true, writable: true, value: animate});
  });
  afterEach(() => {
    resetTapGuard();
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  });

  it('marks only a list that can scroll as one whose presses wait (data-pv-scrollable)', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    render(<ScrollArea data-testid="long" />);
    expect(screen.getByTestId('long').hasAttribute('data-pv-scrollable')).toBe(true);
    vi.restoreAllMocks();
    render(<ScrollArea data-testid="short" />);
    expect(screen.getByTestId('short').hasAttribute('data-pv-scrollable')).toBe(false);
  });

  it('K1: a quick tap in a list that scrolls gets one fade-out from the pressed look, never a dip', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    const press = vi.fn();
    render(<ScrollArea><Button onPress={tapOnly(press)}>Række</Button></ScrollArea>);
    const row = screen.getByRole('button', {name: 'Række'});
    tap(row, 1);
    expect(press).toHaveBeenCalledTimes(1);
    expect(animate).toHaveBeenCalledTimes(1);
    const [frames, options] = animate.mock.calls[0] as [Keyframe[], KeyframeAnimationOptions];
    // Keyframe 0 is the pressed look, the last is rest: one way, two frames, nothing in between.
    expect(frames).toEqual([{scale: '.97', filter: 'brightness(.92)'}, {scale: '1', filter: 'brightness(1)'}]);
    expect(options.duration).toBe(RELEASE_FADE_MS);
  });

  it('K1: a tap where nothing scrolls (Hjem) shows its look in the first frame, so nothing flashes after it', () => {
    const press = vi.fn();
    render(<ScrollArea><Button onPress={tapOnly(press)}>Widget</Button></ScrollArea>);
    tap(screen.getByRole('button', {name: 'Widget'}), 1);
    expect(press).toHaveBeenCalledTimes(1);
    expect(animate).not.toHaveBeenCalled();
  });

  it('K2: a touch within 100 ms of a scroll catches the list: no press, no look, no flash', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
    const press = vi.fn();
    render(<ScrollArea data-testid="list"><Button onPress={tapOnly(press)}>Række</Button></ScrollArea>);
    const list = screen.getByTestId('list');
    const row = screen.getByRole('button', {name: 'Række'});
    fling(list, 9);
    now += 500;
    fireEvent.scroll(list);
    now += MOMENTUM_MS - 60;
    fireEvent.pointerDown(row, {pointerId: 1, clientX: 10, clientY: 10, ...touch});
    expect(row.hasAttribute('data-pv-moved')).toBe(true);
    fireEvent.pointerUp(row, {pointerId: 1, clientX: 10, clientY: 10, ...touch});
    expect(wasDrag()).toBe(true);
    fireEvent.click(row);
    expect(press).not.toHaveBeenCalled();
    expect(animate).not.toHaveBeenCalled();
    expect(row.hasAttribute('data-pv-moved')).toBe(false);
    // Once the list has rested 100 ms, a tap is a tap again.
    now += MOMENTUM_MS + 400;
    tap(row, 2);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it('K2: the momentum of a row inside a list (a shelf) counts too', () => {
    const press = vi.fn();
    render(<ScrollArea><ScrollArea axis="x" data-testid="shelf"><Button onPress={tapOnly(press)}>Plade</Button>
    </ScrollArea></ScrollArea>);
    fling(screen.getByTestId('shelf'), 9);
    fireEvent.scroll(screen.getByTestId('shelf'));
    now += 40;
    tap(screen.getByRole('button', {name: 'Plade'}), 1);
    expect(press).not.toHaveBeenCalled();
  });

  it('K2: a scroll the page makes itself (a control scrolled into view) never swallows the tap after it', () => {
    const press = vi.fn();
    render(<ScrollArea data-testid="list"><Button onPress={tapOnly(press)}>Række</Button></ScrollArea>);
    fireEvent.scroll(screen.getByTestId('list'));
    now += 10;
    tap(screen.getByRole('button', {name: 'Række'}), 1);
    expect(press).toHaveBeenCalledTimes(1);
  });
});

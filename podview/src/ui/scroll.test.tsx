// The kit's ScrollArea and the stage's scroll guard (owner, 27 Nov: one scroller everywhere, edge fades, tap versus
// scroll as on iOS, no rubber band and no pull-to-refresh on the stage).
import {fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {Button} from './Button';
import {ScrollArea, scrollEdge} from './ScrollArea';
import {canScroll, takesMove} from './scroll-guard';
import {QueueCard, QueueRow} from './Queue';
import {MOVING_MS, resetTapGuard, tapOnly} from './tap';

// jsdom has no layout: a scroller's sizes are given by hand.
function sized(node: HTMLElement, {top = 0, client = 300, content = 900, left = 0, width = 300, scrollWidth = 300}) {
  Object.defineProperties(node, {
    scrollTop: {configurable: true, get: () => top},
    clientHeight: {configurable: true, get: () => client},
    scrollHeight: {configurable: true, get: () => content},
    scrollLeft: {configurable: true, get: () => left},
    clientWidth: {configurable: true, get: () => width},
    scrollWidth: {configurable: true, get: () => scrollWidth},
  });
}

describe('ScrollArea', () => {
  afterEach(() => {
    resetTapGuard();
  });

  it('fades only the ends that have more past them, never an end the content reaches', () => {
    expect(scrollEdge(0, 300, 300)).toBe('');
    expect(scrollEdge(0, 300, 900)).toBe('end');
    expect(scrollEdge(200, 300, 900)).toBe('start end');
    expect(scrollEdge(600, 300, 900)).toBe('start');
  });

  it('marks itself as the kit scroller and keeps the list element and its role', () => {
    render(<ScrollArea as="ol" aria-label="Kø"><li>En</li></ScrollArea>);
    const list = screen.getByRole('list', {name: 'Kø'});
    expect(list.tagName).toBe('OL');
    expect(list.dataset.pvScroll).toBe('y');
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).toContain('overscroll-contain');
  });

  it('a vertical list gives its indicator its own lane beside the content (owner, 29 Nov); a row never does', () => {
    render(<>
      <ScrollArea data-testid="list" className="flex flex-col" />
      <ScrollArea data-testid="padded" gutter={false} className="p-8" />
      <ScrollArea data-testid="row" axis="x" bare />
    </>);
    // The area reaches 12 px past its slot and pads its content back in: the content keeps its width.
    expect(screen.getByTestId('list').className).toMatch(/(^| )-mr-3( |$)/);
    expect(screen.getByTestId('list').className).toMatch(/(^| )pr-3( |$)/);
    expect(screen.getByTestId('padded').className).not.toMatch(/-mr-3/);
    expect(screen.getByTestId('row').className).not.toMatch(/-mr-3|pr-3/);
  });

  it('a drag that starts on a row in a list never presses it; a tap does', () => {
    const press = vi.fn();
    render(<ScrollArea><Button onPress={tapOnly(press)}>Række</Button></ScrollArea>);
    const row = screen.getByRole('button', {name: 'Række'});
    fireEvent.pointerDown(row, {pointerId: 1, clientX: 10, clientY: 10, pointerType: 'touch'});
    fireEvent.pointerMove(row, {pointerId: 1, clientX: 10, clientY: 40, pointerType: 'touch'});
    // The press look goes at once with the move (styles/app.css: data-pv-moved).
    expect(row.hasAttribute('data-pv-moved')).toBe(true);
    fireEvent.pointerUp(row, {pointerId: 1, clientX: 10, clientY: 40, pointerType: 'touch'});
    fireEvent.click(row);
    expect(row.hasAttribute('data-pv-moved')).toBe(false);
    expect(press).not.toHaveBeenCalled();
    resetTapGuard();
    fireEvent.pointerDown(row, {pointerId: 2, clientX: 10, clientY: 10, pointerType: 'touch'});
    fireEvent.pointerUp(row, {pointerId: 2, clientX: 11, clientY: 12, pointerType: 'touch'});
    fireEvent.click(row);
    expect(press).toHaveBeenCalledTimes(1);
  });
});

// Owner, 2 Dec: scrolling the music queue started songs. A row is chosen by a tap only, as on iOS: never by a
// scroll's release, a touch the browser cancelled for its scroll, or a touch that stops a gliding list.
describe('the queue: a scroll is never a choice', () => {
  afterEach(() => {
    resetTapGuard();
    vi.useRealTimers();
  });

  const touch = (clientY: number, pointerId: number) => ({pointerId, clientX: 40, clientY, pointerType: 'touch'});

  function queue() {
    const press = vi.fn();
    render(<ScrollArea id="find-scroll"><QueueCard heading="Kø"><QueueRow index={2} title="Sang" artist="Kunstner" label="Afspil Sang"
      onPress={press} /></QueueCard></ScrollArea>);
    return {press, row: screen.getByRole('button', {name: 'Afspil Sang'})};
  }

  it('a finger that scrolls 30 px and lifts on the row does not start it', () => {
    const {press, row} = queue();
    fireEvent.pointerDown(row, touch(100, 1));
    fireEvent.pointerMove(row, touch(130, 1));
    fireEvent.pointerUp(row, touch(130, 1));
    fireEvent.click(row);
    expect(press).not.toHaveBeenCalled();
  });

  it('a touch the browser cancelled (it took it as a scroll) does not start it', () => {
    const {press, row} = queue();
    fireEvent.pointerDown(row, touch(100, 2));
    fireEvent.pointerCancel(row, touch(104, 2));
    fireEvent.pointerUp(row, touch(104, 2));
    expect(press).not.toHaveBeenCalled();
  });

  it('a touch that stops the gliding queue does not start a row; a tap on the still queue does', () => {
    vi.useFakeTimers({toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout']});
    const {press, row} = queue();
    const list = document.getElementById('find-scroll');
    if (!list) throw Error('no queue');
    // The queue glides after a flick (it scrolls every frame) when the finger comes down.
    fireEvent.scroll(list);
    vi.advanceTimersByTime(16);
    fireEvent.scroll(list);
    fireEvent.pointerDown(row, touch(100, 3));
    fireEvent.pointerUp(row, touch(100, 3));
    fireEvent.click(row);
    expect(press).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MOVING_MS + 50);
    fireEvent.pointerDown(row, touch(100, 4));
    fireEvent.pointerUp(row, touch(102, 4));
    fireEvent.click(row);
    expect(press).toHaveBeenCalledTimes(1);
  });

  // Green 8 + 10 Dec: a tile tapped right after one scroll into view started nothing. One jump is not a glide.
  it('a tap right after a single scroll jump (a scroll into view) starts the row', () => {
    vi.useFakeTimers({toFake: ['performance', 'Date', 'setTimeout', 'clearTimeout']});
    const {press, row} = queue();
    const list = document.getElementById('find-scroll');
    if (!list) throw Error('no queue');
    vi.advanceTimersByTime(1000);
    fireEvent.scroll(list);
    vi.advanceTimersByTime(25);
    fireEvent.pointerDown(row, touch(100, 6));
    fireEvent.pointerUp(row, touch(100, 6));
    fireEvent.click(row);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it('a still tap (inside the 10 px slop) starts the row once', () => {
    const {press, row} = queue();
    fireEvent.pointerDown(row, touch(100, 5));
    fireEvent.pointerMove(row, touch(106, 5));
    fireEvent.pointerUp(row, touch(106, 5));
    fireEvent.click(row);
    expect(press).toHaveBeenCalledTimes(1);
  });

  it('the queue uses Find musik’s kit scroller: its rows show a press only once the finger rests', () => {
    queue();
    expect(document.getElementById('queue')?.closest('[data-pv-scroll]')?.id).toBe('find-scroll');
  });
});

describe('the stage’s scroll guard', () => {
  it('a list takes a move while it has room in that direction, and none past its edge', () => {
    const list = document.createElement('div');
    list.style.overflowY = 'auto';
    document.body.append(list);
    sized(list, {top: 0});
    // A finger moving down at the top would pull the page (pull-to-refresh): nothing takes it.
    expect(canScroll(list, 0, 20, window)).toBe(false);
    expect(canScroll(list, 0, -20, window)).toBe(true);
    sized(list, {top: 600});
    expect(canScroll(list, 0, -20, window)).toBe(false);
    expect(canScroll(list, 0, 20, window)).toBe(true);
    list.remove();
  });

  it('a control that owns its drag (touch-action none) takes the move; the bare stage does not', () => {
    const stage = document.createElement('div');
    const slider = document.createElement('div');
    slider.style.touchAction = 'none';
    stage.append(slider);
    document.body.append(stage);
    expect(takesMove(slider, 30, 0, window)).toBe(true);
    expect(takesMove(stage, 0, 30, window)).toBe(false);
    stage.remove();
  });
});

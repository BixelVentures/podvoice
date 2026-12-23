// A level that follows the finger (owner, 2 Dec: the volume must change while dragging, as on iOS, AirPlay and
// Spotify): sent live during a drag at most every LIVE_MS, the newest value only, and exactly once more on release.
import {act, createEvent, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Player} from './Player';
import {LIVE_MS, Slider} from './Slider';
import {holdTouches, releaseTouches} from './tap';

// happy-dom has no layout: the track is 100 px wide from x = 0, so a finger at x is level x.
function layout() {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    {x: 0, y: 0, left: 0, top: 0, width: 100, height: 44, right: 100, bottom: 44, toJSON: () => ({})});
}

// A touch on the thumb that moves to x and lifts there (happy-dom leaves pageX, which React Aria reads, at 0).
function pointer(type: 'pointerDown' | 'pointerMove' | 'pointerUp', target: Element | Window, x: number) {
  const event = createEvent[type](target, {pointerId: 7, pointerType: 'touch', clientX: x, clientY: 20, button: 0,
    isPrimary: true, bubbles: true, cancelable: true});
  Object.defineProperties(event, {pageX: {value: x}, pageY: {value: 20}});
  fireEvent(target, event);
}

function thumbOf(input: HTMLElement): HTMLElement {
  const thumb = input.parentElement;
  if (!thumb) throw Error('no thumb');
  return thumb;
}

// `from`: where the finger lands (the thumb, or the rail beside it).
function drag(target: Element, from = 30) {
  pointer('pointerDown', target, from);
  return {
    to(x: number) {
      pointer('pointerMove', window, x);
    },
    up(x: number) {
      pointer('pointerUp', window, x);
    },
  };
}

describe('a live level', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    layout();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends the newest level while the finger moves, at most every LIVE_MS, and the exact level on release', () => {
    const commit = vi.fn();
    const shown = (props: {value: number}) => (
      <Slider variant="player" live label="Lydstyrke" format={v => `${String(v)} %`} onCommit={commit} {...props} />);
    const {rerender} = render(shown({value: 30}));
    const input = screen.getByRole('slider', {name: 'Lydstyrke'});
    const finger = drag(thumbOf(input));
    // The first move is heard at once.
    finger.to(40);
    expect(commit.mock.calls).toEqual([[40]]);
    // Within LIVE_MS only the newest level waits; 45 is never sent (no stale level is queued).
    finger.to(45);
    finger.to(50);
    expect(commit).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(LIVE_MS);
    });
    expect(commit.mock.calls).toEqual([[40], [50]]);
    // Home Assistant's state is still catching up (an older level): the knob stays under the finger.
    rerender(shown({value: 41}));
    expect((input as HTMLInputElement).value).toBe('50');
    finger.to(62);
    finger.up(62);
    // The finger lifted before the next slot: the exact level goes at once, and nothing older follows it.
    expect(commit.mock.calls).toEqual([[40], [50], [62]]);
    act(() => {
      vi.advanceTimersByTime(LIVE_MS * 3);
    });
    expect(commit).toHaveBeenCalledTimes(3);
  });

  it('a level already sent is not sent again on release', () => {
    const commit = vi.fn();
    render(<Slider variant="player" live label="Lydstyrke" value={30} format={v => `${String(v)} %`}
      onCommit={commit} />);
    const finger = drag(thumbOf(screen.getByRole('slider', {name: 'Lydstyrke'})));
    finger.to(55);
    finger.up(55);
    expect(commit.mock.calls).toEqual([[55]]);
  });

  it('a level that is not live is sent once, when the finger lifts', () => {
    const commit = vi.fn();
    render(<Slider variant="kit" label="Lysstyrke" value={30} format={v => `${String(v)} %`} onCommit={commit} />);
    const finger = drag(thumbOf(screen.getByRole('slider', {name: 'Lysstyrke'})));
    finger.to(40);
    act(() => {
      vi.advanceTimersByTime(LIVE_MS * 2);
    });
    finger.to(70);
    expect(commit).not.toHaveBeenCalled();
    finger.up(70);
    expect(commit.mock.calls).toEqual([[70]]);
  });
});

describe('the volume never jumps to a finger on its rail', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    layout();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // The player as it is mounted: the volume at 30 %, and the song's timeline at 30 s of 100.
  function player() {
    const volume = vi.fn();
    const seek = vi.fn();
    render(<Player mode="mine" picker={{label: 'Køkkenalrum', 'aria-label': 'Vælg højttaler'}} title="Holocene"
      artist="Bon Iver" playing progress={{position: '0:30', duration: '1:40', fraction: 0.3}}
      seek={{value: 30, max: 100, disabled: false, onCommit: seek}}
      volume={{value: 30, disabled: false, onCommit: volume}} />);
    const knob = (name: string) => screen.getByRole<HTMLInputElement>('slider', {name});
    return {volume, seek, knob, rail: (name: string) => {
      const rail = thumbOf(knob(name)).parentElement?.parentElement;
      if (!rail) throw Error('no rail');
      return rail;
    }};
  }

  it.each([[95, 35], [2, 25], [33, 33]])('a tap at %i with the volume at 30 sends %i, once', (at, level) => {
    const {volume, rail} = player();
    const finger = drag(rail('Lydstyrke'), at);
    expect(volume).not.toHaveBeenCalled();
    finger.up(at);
    expect(volume.mock.calls).toEqual([[level]]);
  });

  it('a drag taken hold of far from the knob moves the volume from where it stands, at once', () => {
    const {volume, knob, rail} = player();
    const finger = drag(rail('Lydstyrke'), 90);
    finger.to(88);
    expect(volume.mock.calls).toEqual([[28]]);
    expect(knob('Lydstyrke').value).toBe('28');
    finger.to(70);
    finger.up(70);
    expect(volume.mock.calls).toEqual([[28], [10]]);
  });

  it('a level set without a finger (assistive technology) is still exact', () => {
    const {volume, knob} = player();
    fireEvent.change(knob('Lydstyrke'), {target: {value: '80'}});
    expect(volume.mock.calls).toEqual([[80]]);
  });

  it('a tap on the song’s timeline still goes to the finger', () => {
    const {seek, rail} = player();
    const finger = drag(rail('Tidslinje'), 80);
    finger.up(80);
    expect(seek.mock.calls).toEqual([[80]]);
  });
});

describe('a level under a finger that turns out to be one of three', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    layout();
  });
  afterEach(() => {
    releaseTouches();
    vi.useRealTimers();
  });

  it('has not moved: nothing is sent for a finger on the rail', () => {
    const commit = vi.fn();
    render(<Slider label="Lys" value={30} format={v => `${String(v)} %`} onCommit={commit} />);
    const input = screen.getByRole<HTMLInputElement>('slider', {name: 'Lys'});
    const rail = input.closest('[data-pv-thumb]')?.parentElement;
    if (!rail) throw Error('no rail');
    const finger = drag(rail, 70);
    expect(input.value).toBe('70');
    expect(commit).not.toHaveBeenCalled();
    act(() => { holdTouches(window); });
    finger.up(70);
    act(() => { releaseTouches(); });
    expect(commit).not.toHaveBeenCalled();
    expect(input.value).toBe('30');
    // The next finger moves it as always.
    const next = drag(thumbOf(input));
    next.to(40);
    next.up(40);
    expect(commit.mock.calls).toEqual([[40]]);
  });

  it('goes back to where it was when some of it was already heard', () => {
    const commit = vi.fn();
    render(<Slider variant="player" live tapStep={5} label="Lydstyrke" value={30} format={v => `${String(v)} %`}
      onCommit={commit} />);
    const finger = drag(thumbOf(screen.getByRole('slider', {name: 'Lydstyrke'})));
    finger.to(44);
    act(() => { holdTouches(window); });
    finger.to(60);
    finger.up(60);
    act(() => { releaseTouches(); vi.advanceTimersByTime(LIVE_MS * 3); });
    expect(commit.mock.calls).toEqual([[44], [30]]);
  });
});

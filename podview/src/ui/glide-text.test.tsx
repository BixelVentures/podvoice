// A line that does not fit glides to its end and back by itself (GlideText): when, how far, one at a time, and when it
// must hold still. Widths and the browser's animations are stood in for; the picture is checked in a real browser.
import {act, render, screen} from '@testing-library/react';
import type * as Motion from 'motion/react';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const BOX = 200;
// Ten px a letter.
const LONG = 'Et langt navn der ikke kan være der'; // 350 px
const OTHER = 'En lang kunstner der heller ikke kan'; // 360 px
const SHORT = 'Kort titel';

let animations: {text: string | null; frames: Keyframe[] | PropertyIndexedKeyframes | null; pause: () => void;
  play: () => void; cancel: () => void}[] = [];

const reduced = vi.hoisted(() => ({on: false}));
vi.mock('motion/react', async original => ({
  ...await original<typeof Motion>(),
  useReducedMotion: () => reduced.on,
  animate: (node: Element, frames: Keyframe[]) => {
    const run = {text: node.textContent, frames, pause: vi.fn(), play: vi.fn(), cancel: vi.fn()};
    animations.push(run);
    return run;
  },
}));

// The test setup has loaded the kit with the real library already: this file's own copy takes the stand-in.
vi.resetModules();
const {Shown} = await import('../lib/motion/shown');
const {holdStill, still} = await import('../lib/motion/still');
const {GLIDE, GlideGroup, GlideText, glidePath} = await import('./GlideText');

beforeEach(() => {
  vi.useFakeTimers();
  animations = [];
  reduced.on = false;
  still.setState({moves: 0, finger: false});
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.textContent.length * 10;
  });
  vi.stubGlobal('ResizeObserver', class {
    #run: ResizeObserverCallback;
    constructor(run: ResizeObserverCallback) { this.#run = run; }
    observe(target: Element) {
      this.#run([{target, contentRect: {width: BOX}} as ResizeObserverEntry], this);
    }
    unobserve() { /* nothing to let go */ }
    disconnect() { /* nothing to let go */ }
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const after = (ms: number) => { act(() => { vi.advanceTimersByTime(ms); }); };
const texts = () => animations.map(run => run.text);
const long = (text: string) => glidePath(text.length * 10 - BOX + GLIDE.fade).total;
const song = (title: string, artist: string, resting = false) => (
  <GlideGroup resting={resting}><GlideText>{title}</GlideText><GlideText>{artist}</GlideText></GlideGroup>
);
const inStack = (shown: boolean, node: ReactNode) => <Shown value={shown}>{node}</Shown>;

describe('GlideText', () => {
  it('the path rests at the end, keeps one calm speed and comes back to the beginning', () => {
    const {transform, times, total} = glidePath(300);
    expect(transform[0]).toBe('translateX(0px)');
    expect(transform[3]).toBe('translateX(-300px)');
    expect(transform[4]).toBe('translateX(-300px)');
    expect(transform.at(-1)).toBe('translateX(0px)');
    const at = times.map(time => time * total);
    expect((at[4] ?? 0) - (at[3] ?? 0)).toBeCloseTo(GLIDE.endMs);
    // Constant speed between the soft start and the soft stop.
    expect((300 - 2 * 9) / (((at[2] ?? 0) - (at[1] ?? 0)) / 1000)).toBeCloseTo(GLIDE.pxPerSecond);
    expect(at.every((time, index) => index === 0 || time > (at[index - 1] ?? 0))).toBe(true);
  });

  it('a text that fits never moves and starts no timer', () => {
    render(<GlideText>{SHORT}</GlideText>);
    expect(vi.getTimerCount()).toBe(0);
    after(60_000);
    expect(animations).toHaveLength(0);
    expect(document.querySelector('[data-glide]')).toBeNull();
  });

  it('a long text rests 3 s, glides until its end is clear of the soft edge, and again 8 s after it is back', () => {
    render(<GlideText>{LONG}</GlideText>);
    after(GLIDE.startMs - 1);
    expect(animations).toHaveLength(0);
    after(1);
    expect(texts()).toEqual([LONG]);
    const frames = animations[0]?.frames as unknown as {transform: string[]};
    expect(frames.transform[3]).toBe(`translateX(-${String(LONG.length * 10 - BOX + GLIDE.fade)}px)`);
    after(long(LONG) + GLIDE.restMs - 1);
    expect(animations).toHaveLength(1);
    after(1);
    expect(animations).toHaveLength(2);
  });

  it('title and artist take turns, never both at once', () => {
    render(song(LONG, OTHER));
    after(GLIDE.startMs);
    expect(texts()).toEqual([LONG]);
    after(long(LONG));
    expect(texts()).toEqual([LONG]);
    after(GLIDE.turnMs);
    expect(texts()).toEqual([LONG, OTHER]);
    after(long(OTHER) + GLIDE.restMs);
    expect(texts()).toEqual([LONG, OTHER, LONG]);
  });

  it('a lower order goes first, wherever it stands, and the rest follow as they are read', () => {
    const [early, today, late] = ['En lang linje fra om mandagen', 'En lang linje fra i dag torsdag',
      'En lang linje fra om søndagen'];
    render(<GlideGroup><GlideText order={1}>{early}</GlideText><GlideText order={0}>{today}</GlideText>
      <GlideText order={1}>{late}</GlideText></GlideGroup>);
    after(GLIDE.startMs);
    after(long(today) + GLIDE.turnMs);
    after(long(early) + GLIDE.turnMs);
    expect(texts()).toEqual([today, early, late]);
    after(long(late) + GLIDE.restMs);
    expect(texts()).toEqual([today, early, late, today]);
  });

  it('the same song read again does not start over, and a new line under it does not send the title back', () => {
    const {rerender} = render(song(LONG, 'Venter'));
    after(GLIDE.startMs + 1000);
    rerender(song(LONG, 'Venter'));
    rerender(song(LONG, 'Spiller'));
    expect(animations[0]?.cancel).not.toHaveBeenCalled();
    after(long(LONG));
    expect(animations).toHaveLength(1);
  });

  it('a new song starts from the beginning, at rest', () => {
    const {rerender} = render(song(LONG, SHORT));
    after(GLIDE.startMs + 1000);
    rerender(song(OTHER, SHORT));
    expect(animations[0]?.cancel).toHaveBeenCalled();
    after(GLIDE.startMs - 1);
    expect(animations).toHaveLength(1);
    after(1);
    expect(texts()).toEqual([LONG, OTHER]);
  });

  it('paused music lets the glide finish and then rests at the beginning', () => {
    const {rerender} = render(song(LONG, OTHER));
    after(GLIDE.startMs + 1000);
    rerender(song(LONG, OTHER, true));
    expect(animations[0]?.pause).not.toHaveBeenCalled();
    after(120_000);
    expect(animations).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    rerender(song(LONG, OTHER));
    after(GLIDE.startMs);
    expect(animations).toHaveLength(2);
  });

  it('a moving screen and a finger freeze it where it is; it goes on from there', () => {
    render(<GlideText>{LONG}</GlideText>);
    after(GLIDE.startMs + 1000);
    let release = () => { /* set below */ };
    act(() => { release = holdStill(); });
    expect(animations[0]?.pause).toHaveBeenCalledTimes(1);
    after(60_000);
    expect(animations).toHaveLength(1);
    act(() => { release(); release(); });
    expect(animations[0]?.play).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    expect(animations[0]?.pause).toHaveBeenCalledTimes(2);
    act(() => { window.dispatchEvent(new Event('pointerup')); });
    expect(animations[0]?.play).toHaveBeenCalledTimes(2);
    after(long(LONG) - 1000);
    expect(animations[0]?.cancel).toHaveBeenCalled();
  });

  it('out of sight nothing runs, and back in sight it starts over', () => {
    const {rerender} = render(inStack(true, <GlideText>{LONG}</GlideText>));
    after(GLIDE.startMs + 1000);
    rerender(inStack(false, <GlideText>{LONG}</GlideText>));
    expect(animations[0]?.pause).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    rerender(inStack(true, <GlideText>{LONG}</GlideText>));
    expect(animations[0]?.cancel).toHaveBeenCalled();
    after(GLIDE.startMs);
    expect(animations).toHaveLength(2);
  });

  it('reduced motion is the plain line with its dots, and the text is there once', () => {
    reduced.on = true;
    render(<GlideText>{LONG}</GlideText>);
    after(60_000);
    expect(animations).toHaveLength(0);
    expect(document.querySelector('[data-glide]')).toBeNull();
    expect(screen.getAllByText(LONG)).toHaveLength(1);
  });
});

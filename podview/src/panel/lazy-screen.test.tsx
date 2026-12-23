import {act, fireEvent, render, screen} from '@testing-library/react';
import {Suspense} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ScreenBoundary} from './boundary';
import {LaterSheet} from './later-sheet';
import {lazyCode} from './lazy-screen';

const Ready = () => <p>Radio</p>;
const lazyScreen = (load: (attempt: number) => Promise<typeof Ready>) => {
  const code = lazyCode(load);
  return {...code, Screen: code.part(screen => screen)};
};
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('a screen whose code cannot be fetched', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks a few times, then says so with »Prøv igen« and does not flood Home Assistant', async () => {
    let up = false;
    // A floor for the old endless loop, so that a failing run ends.
    const load = vi.fn(() => (up || load.mock.calls.length > 200 ? Promise.resolve(Ready)
      : Promise.reject(new Error('503'))));
    const {Screen} = lazyScreen(load);
    await act(async () => {
      render(<ScreenBoundary name="radio"><Suspense fallback={null}><Screen /></Suspense></ScreenBoundary>);
      await Promise.resolve();
    });
    await advance(2000);
    expect(load).toHaveBeenCalledTimes(3);
    expect(screen.getByRole('alert').textContent).toContain('Skærmen kunne ikke vises');
    await advance(60_000);
    expect(load.mock.calls.length).toBeLessThan(20);
    up = true;
    await advance(1500);
    const again = screen.queryByRole('button', {name: 'Prøv igen'});
    if (again) fireEvent.click(again);
    await advance(2000);
    expect(screen.getByText('Radio')).toBeTruthy();
  });

  it('a short failure is not seen: the screen comes by itself', async () => {
    const load = vi.fn(() => (load.mock.calls.length > 1 ? Promise.resolve(Ready)
      : Promise.reject(new Error('503'))));
    const {Screen} = lazyScreen(load);
    await act(async () => {
      render(<ScreenBoundary name="radio"><Suspense fallback={null}><Screen /></Suspense></ScreenBoundary>);
      await Promise.resolve();
    });
    await advance(600);
    expect(screen.getByText('Radio')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('every ask has its own number, so a browser that remembers a failed import is asked for a new URL', async () => {
    const attempts: number[] = [];
    const code = lazyScreen(attempt => {
      attempts.push(attempt);
      return attempts.length > 4 ? Promise.resolve(Ready) : Promise.reject(new Error('gone'));
    });
    void code.preload().catch(() => undefined);
    await advance(2000);
    expect(code.missing()).toBe(true);
    await advance(1000);
    void code.preload().catch(() => undefined);
    await advance(2000);
    expect(attempts).toEqual([0, 1, 2, 3, 4]);
    expect(code.missing()).toBe(false);
  });

  it('tells once per failed load that the code is missing, and never for one that came', async () => {
    const missing = vi.fn();
    const gone = lazyCode(() => Promise.reject(new Error('404')), missing);
    void gone.preload().catch(() => undefined);
    void gone.preload().catch(() => undefined);
    await advance(2000);
    expect(missing).toHaveBeenCalledTimes(1);
    const here = lazyCode(() => Promise.resolve(Ready), missing);
    await here.preload();
    expect(missing).toHaveBeenCalledTimes(1);
    expect(here.missing()).toBe(false);
  });

  it('one load serves every screen, and a screen drawn after it never shows a fallback', async () => {
    const load = vi.fn(() => Promise.resolve({One: Ready, Two: () => <p>Lys</p>}));
    const code = lazyCode(load);
    const One = code.part(all => all.One);
    const Two = code.part(all => all.Two);
    await code.preload();
    render(<Suspense fallback={<p>venter</p>}><One /><Two /></Suspense>);
    expect(screen.queryByText('venter')).toBeNull();
    expect(screen.getByText('Lys')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a sheet is not built before it is opened, says when it cannot come, and closes with a tap beside it', async () => {
    const load = vi.fn(() => Promise.reject(new Error('404')));
    const {Screen} = lazyScreen(load);
    const close = vi.fn();
    const sheet = (isOpen: boolean) => <LaterSheet name="speakers" isOpen={isOpen} onClose={close}><Screen /></LaterSheet>;
    const {rerender} = render(sheet(false));
    expect(load).not.toHaveBeenCalled();
    await act(async () => {
      rerender(sheet(true));
      await Promise.resolve();
    });
    await advance(2000);
    const card = screen.getByRole('alert');
    fireEvent.click(card);
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(card.parentElement ?? card);
    expect(close).toHaveBeenCalledTimes(1);
    rerender(sheet(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

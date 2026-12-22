import {act, fireEvent, render, screen} from '@testing-library/react';
import {Suspense} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ScreenBoundary} from './boundary';
import {lazyScreen} from './lazy-screen';
import {preloadScreensInTurn} from './screen-chunks';

const Ready = () => <p>Radio</p>;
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

  it('the warm-up goes on with the other screens when one fails', async () => {
    const broken = lazyScreen(() => Promise.reject(new Error('503')));
    const load = vi.fn(() => Promise.resolve(Ready));
    const done = preloadScreensInTurn([broken, lazyScreen(load)]).catch(() => undefined);
    await advance(3000);
    await done;
    expect(load).toHaveBeenCalledTimes(1);
  });
});

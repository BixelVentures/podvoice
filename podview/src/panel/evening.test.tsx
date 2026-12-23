// The evening look is put away: PodView is light all night. Taken out again, it follows Natskærm's clock: dark at 21,
// light at 7, softly, and never under anyone's Ro.
import {act, render} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {DUSK_MS, Evening, eveningLook} from './evening';
import {useScreenSettings} from './screen-settings';

const asReleased = eveningLook.on;
const dark = () => document.documentElement.hasAttribute('data-evening');
const layer = () => document.querySelector('[data-dusk]');
const at = (time: string) => { vi.setSystemTime(new Date(`2026-11-19T${time}+01:00`)); };
const pass = (ms: number) => { act(() => { vi.advanceTimersByTime(ms); }); };

beforeEach(() => {
  vi.useFakeTimers();
  useScreenSettings.setState({autoDim: true, nightFrom: '21:00', nightUntil: '07:00'});
  eveningLook.on = true;
});
afterEach(() => {
  eveningLook.on = asReleased;
  vi.useRealTimers();
  document.documentElement.removeAttribute('data-evening');
});

it('is light all night, from the first paint and past 21: the owner has put the evening colours away', () => {
  eveningLook.on = asReleased;
  at('20:59:30');
  render(<Evening covered={false} />);
  pass(31_000);
  pass(DUSK_MS);
  expect(layer()).toBeNull();
  expect(dark()).toBe(false);
});

it('turns dark at 21 under a soft layer, and light again at 7', () => {
  at('20:59:30');
  render(<Evening covered={false} />);
  expect(dark()).toBe(false);
  pass(31_000);
  expect(layer()).not.toBeNull();
  expect(layer()?.classList.contains('pointer-events-none')).toBe(true);
  expect(dark()).toBe(false);
  pass(DUSK_MS);
  expect(dark()).toBe(true);
  at('06:59:50');
  pass(60_000);
  pass(DUSK_MS);
  expect(dark()).toBe(false);
});

it('is dark from the first paint in the evening, with no layer', () => {
  at('22:30:00');
  render(<Evening covered={false} />);
  expect(dark()).toBe(true);
  expect(layer()).toBeNull();
});

// The tiles fade between their own colours (CSS transitions): left on, the day's light tiles came back for a blink as
// the layer went away.
it('every colour is the evening\'s own before the layer lifts, and the parts\' own fades are back afterwards', () => {
  const still = () => document.documentElement.hasAttribute('data-evening-swap');
  const drawn: [boolean, boolean][] = [];
  const read = vi.spyOn(document.body, 'getBoundingClientRect').mockImplementation(() => {
    drawn.push([dark(), still()]);
    return new DOMRect();
  });
  at('20:59:30');
  render(<Evening covered={false} />);
  drawn.length = 0;
  pass(31_000);
  pass(DUSK_MS);
  read.mockRestore();
  expect(drawn).toContainEqual([true, true]);
  expect(still()).toBe(false);
});

it('changes at once under Ro', () => {
  at('20:59:30');
  render(<Evening covered />);
  pass(31_000);
  expect(layer()).toBeNull();
  pass(0);
  expect(dark()).toBe(true);
});

it('stays light all night when Natskærm is off, and follows its hours when they change', () => {
  at('22:30:00');
  useScreenSettings.setState({autoDim: false});
  render(<Evening covered={false} />);
  pass(120_000);
  expect(dark()).toBe(false);
  act(() => { useScreenSettings.setState({autoDim: true}); });
  expect(layer()).not.toBeNull();
  pass(DUSK_MS);
  expect(dark()).toBe(true);
  act(() => { useScreenSettings.setState({nightFrom: '23:00'}); });
  pass(DUSK_MS);
  expect(dark()).toBe(false);
});

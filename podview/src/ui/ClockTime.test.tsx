import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {ClockTime} from './ClockTime';
import {NightFace, RestClock} from './Rest';
import {TimerFace} from './Timer';
import {Topbar} from './Topbar';

const TOPBAR = {heading: 'Hjem', onRest: () => undefined, svar: {onPress: () => undefined, current: false},
  weather: {temperature: '7°', condition: 'Let skyet', glyph: 'cloud' as const}};
const stop = () => {
  const clock = document.querySelector('[data-clock-time]');
  expect(clock?.textContent).toBe('16.24');
  // Digits keep one width (no jump at the minute); the full stop alone has its natural one.
  expect(clock?.className).toContain('tabular-nums');
  const point = clock?.querySelector('span');
  expect(point?.textContent).toBe('.');
  expect(point?.className).toContain('proportional-nums');
  return clock;
};

describe('the clock is one word', () => {
  it('in Ro', () => {
    render(<RestClock time="16.24" date="torsdag 19. november" />);
    expect(stop()?.id).toBe('photo-clock');
  });

  it('on the night screen', () => {
    render(<NightFace time="16.24" sub="7° · Let skyet" />);
    stop();
  });

  it('in the topbar, in the panel\'s own typeface and the same value line as the weather', () => {
    render(<Topbar {...TOPBAR} clock="16.24" date="Tors. 19. nov." onClock={() => undefined} />);
    const clock = stop();
    expect(clock?.className).toContain('text-[21px]');
    expect(screen.getByText('7°').className).toContain('text-[21px]');
    expect(screen.getByRole('button', {name: '16.24, Tors. 19. nov.. Skærm og enhed'})).toBeTruthy();
  });
});

describe('a time that ticks', () => {
  const marks = (root: Element | null) => [...(root?.querySelectorAll('[class*="proportional-nums"]') ?? [])]
    .map(node => node.textContent);

  it('keeps every digit in place with hours, minutes and seconds; words are left alone', () => {
    const {container} = render(<ClockTime time="1:04:05" />);
    expect(container.textContent).toBe('1:04:05');
    expect(marks(container)).toEqual([':', ':']);
    const words = render(<ClockTime time="1 t 29 min" />).container;
    expect(words.textContent).toBe('1 t 29 min');
    expect(marks(words)).toEqual([]);
  });

  it('on the timer\'s face, digit by digit', () => {
    const {container} = render(<TimerFace tone="koerer" time="9:55" progress={0.5} kicker="Timer" title="Pasta" />);
    const digits = [...container.querySelectorAll('[data-pv-digit]')];
    expect(digits.map(node => node.textContent).join('')).toBe('9:55');
    expect(digits.filter(node => node.className.includes('proportional-nums')).map(node => node.textContent))
      .toEqual([':']);
    expect(digits[0]?.closest('.tabular-nums')).not.toBeNull();
  });
});

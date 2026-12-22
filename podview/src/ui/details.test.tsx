import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {conditionIcon} from '../screens/weather/observation';
import {weatherGlyph} from '.';
import {QueueRow} from './Queue';
import {TimerFace} from './Timer';
import {WeatherDays} from './Weather';
import type {WeatherDayRow} from './Weather';

const day = (id: string): WeatherDayRow => ({id, day: id, icon: weatherGlyph('cloud-rain'), condition: 'Regn',
  low: '4°', high: '9°', start: 0, length: 50, label: id});

describe('the small things a trained eye sees (owner, 22 Dec)', () => {
  it('Hjem, the top bar and Vejr draw one weather glyph per condition, as lines, never a picture file', () => {
    const glyphs = ['clear', 'clear-night', 'partlycloudy', 'cloudy', 'rainy', 'snowy', 'fog', 'lightning', 'windy']
      .map(condition => weatherGlyph(conditionIcon(condition)));
    expect(new Set(glyphs).size).toBe(glyphs.length);
    const {container} = render(<WeatherDays days={[day('ons.'), day('tors.')]} credit="" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('svg')).toHaveLength(2);
  });

  it('a list has lines between its rows only, not under the last one', () => {
    const {container} = render(<WeatherDays days={[day('ons.'), day('tors.')]} credit="" />);
    for (const row of container.querySelectorAll('[role=listitem]')) {
      expect(row.className).toContain('not-last:border-b');
      expect(row.className.split(' ')).not.toContain('border-b');
    }
  });

  it('the queue\'s line is a straight one of its own, not a shadow that bends round the row\'s corners', () => {
    const row = (index: number) => render(<QueueRow index={index} title="Sang" artist="Kunstner" label="Afspil" />)
      .container.querySelector('button')?.className ?? '';
    expect(row(2)).toContain('before:h-px');
    expect(row(2)).not.toContain('shadow-[inset');
    expect(row(1)).not.toContain('before:h-px');
  });

  it('the timer\'s dots start where its words end', () => {
    const {container} = render(<TimerFace tone="koerer" time="9:58" progress={90} kicker="Timer" title="Tæller ned" />);
    expect(container.querySelector('span[aria-hidden]')?.className).toContain('transparent_400px');
  });
});

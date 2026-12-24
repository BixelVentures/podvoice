import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {conditionIcon} from '../screens/weather/observation';
import {weatherGlyph} from '.';
import {StatusHero} from './Domain';
import {QueueRow} from './Queue';
import {RecipeHero} from './Recipe';
import {TimerFace} from './Timer';
import {WeatherDays} from './Weather';
import type {WeatherDayRow} from './Weather';
import {Widget} from './Widget';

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
    const row = (line: boolean) => render(<QueueRow line={line} title="Sang" artist="Kunstner" label="Afspil"
      options={{label: 'Valg', onPress: () => undefined}} />).container.firstElementChild?.className ?? '';
    // It is the whole row's, so it ends where the list ends, also past the options' key.
    expect(row(true)).toContain('before:h-px');
    expect(row(true)).not.toContain('shadow-[inset');
    expect(row(false)).not.toContain('before:h-px');
  });

  it('the timer\'s dots start where its words end', () => {
    const {container} = render(<TimerFace tone="koerer" time="9:58" progress={90} kicker="Timer" title="Tæller ned" />);
    expect(container.querySelector('span[aria-hidden]')?.className).toContain('transparent_400px');
  });

  it('the clouds are kept clear by the words beside them, never by the words below them', () => {
    const cloud = (prim: string, big: string) => render(<Widget kind="vejr" state="frisk" prim={prim} big={big} />)
      .container.querySelector<HTMLElement>('div[aria-hidden]')?.style.maskImage;
    expect(cloud('Vejret kunne ikke hentes', '—')).toBe(cloud('Tåge', '—'));
    expect(cloud('Kraftig regn og torden', '7°')).toBe(cloud('Tåge', '7°'));
    expect(cloud('Tåge', '-12°')).not.toBe(cloud('Tåge', '7°'));
  });

  it('a notice over the robot\'s keys gets its own room, and the facts of a recipe under way stand at the edge', () => {
    const height = (notice: boolean) => render(<StatusHero variant="robot" surface="robot" eyebrow="Ved basen"
      title="I basen" footer="taster" notice={notice ? {id: 'n', level: 'info', title: 'Robotten svarer ikke'} : null} />)
      .container.querySelector('section')?.style.height;
    expect([height(false), height(true)]).toEqual(['221px', '249px']);
    const column = (action: string | null) => render(<RecipeHero title="Boller" label="5 trin" facts="15 stk."
      image="" action={action} />).container.querySelector('[data-hero=column]')?.className;
    expect(column(null)).toContain('items-end');
    expect(column('Start')).not.toContain('items-end');
  });
});

import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {answer} from './answer';
import {Widget} from './Widget';

describe('the one large answer on a card', () => {
  it('a number stands at 40 px with its unit small beside it, and reads as the same words', () => {
    render(<><Widget kind="tesla" state="laast" prim="71 %" ctx="Sover" />
      <Widget kind="pligter" state="aktiv" prim="5 tilbage" ctx="3 af 8 klaret" /></>);
    const [battery, tasks] = [...document.querySelectorAll<HTMLElement>('[data-widget-prim]')];
    expect(battery?.textContent).toBe('71 %');
    expect(battery?.style.fontSize).toBe('40px');
    expect(battery?.querySelector<HTMLElement>('.font-semibold')?.style.fontSize).toBe('24px');
    expect(tasks?.textContent).toBe('5 tilbage');
    expect(tasks?.style.fontSize).toBe('40px');
  });

  it('short words are about 30 px on one line', () => {
    for (const text of ['Tændt', 'Slukket', 'Offline']) expect(answer(text, 132)).toMatchObject({size: 30, lines: 1});
    expect(answer('I basen', 320, 32)).toMatchObject({size: 32, lines: 1});
  });

  it('every state a small card can say stands whole: a smaller step or two lines, never cut', () => {
    for (const text of ['Status ukendt', 'Ikke forbundet', 'Ingen pligter', 'Alt er klaret', 'Start en timer',
      'Tiden er gået', 'Vælg station', 'Ikke tilgængelig', 'Tjek tavlen', 'Ingen opskrifter', 'P4 København',
      'Bagagerum åbent', '12 opskrifter', '100 %', '59:59', '128 opskrifter']) {
      const said = answer(text, 132);
      expect(said.width, text).toBeLessThan(132);
      expect(said.size, text).toBeGreaterThanOrEqual(20);
    }
  });

  it('the running robot\'s long words leave its Pause key\'s place free', () => {
    for (const text of ['Robotten er i Køkkenalrum', 'Tømmer støvbeholder', 'Rengøring på pause']) {
      expect(answer(text, 200, 32)).toMatchObject({lines: 2});
    }
  });
});

import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {StepTimer, TimerFace, Topbar} from '../../ui';
import type {Timer} from './model';
import {cardContent, recentChoices} from './presentation';
import {timerDurationLabel, timerLeft} from './timer-model';

const timer = (remaining: number, duration: number): Timer =>
  ({id: 'steg', name: 'Steg', status: 'running', remaining, duration, deadline: 1_800_000_000_000});

describe('a timer\'s remaining time reads the same everywhere (owner, 22 Dec)', () => {
  it('from an hour up »1 t 29 min«, under it »12:34«', () => {
    expect(timerLeft(5399)).toBe('1 t 29 min');
    expect(timerLeft(3600)).toBe('1 t');
    expect(timerLeft(3599)).toBe('59:59');
    expect(timerLeft(754)).toBe('12:34');
    expect(timerLeft(0)).toBe('0:00');
    expect(timerDurationLabel(5400)).toBe('1 t 30 min');
    expect(timerDurationLabel(600)).toBe('10 min');
    expect(recentChoices([{seconds: 5400}, {seconds: 600}]).map(row => row.time)).toEqual(['1 t 30 min', '10:00']);
  });

  it('the Timer page shows it in the ring, with its total and its label in the same words', () => {
    const content = cardContent(timer(5399, 5400), 'detail', {live: true, completion: undefined});
    expect([content.time, content.total, content.kicker, content.long])
      .toEqual(['1 t 29 min', 'af 1 t 30 min', 'Steg · 1 t 30 min', 'true']);
    expect(content.openLabel).toContain('1 t 29 min');
    const {container} = render(<TimerFace tone="koerer" long time={content.time} progress={99} kicker="Steg"
      title="Tæller ned" />);
    expect(container.textContent).toContain('1t29min');
  });

  it('a recipe step\'s chip says it as the top bar does, not »120:00«', () => {
    render(<StepTimer duration="2 t" current running={{count: timerLeft(7200), left: 1}} onStart={() => undefined} />);
    expect(screen.getByRole('button', {name: 'Timer kører · 2 t'}).textContent).toBe('2 t');
  });

  it('the top bar\'s pill and its label say the same', () => {
    render(<Topbar heading="Hjem" onRest={() => undefined} clock="17.42" date="Tors. 19. nov."
      svar={{current: false, onPress: () => undefined}}
      timer={{count: timerLeft(5399), name: 'Steg', left: 1, onPress: () => undefined}} />);
    const pill = screen.getByRole('button', {name: 'Timer 1 t 29 min, Steg'});
    expect(pill.textContent).toBe('1 t 29 min');
  });
});

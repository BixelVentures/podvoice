import {act, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {holdFirstAnswers, TOGETHER_MS, useTogether} from './together';

function Card({name, data, optional = false}: {name: string; data?: string; optional?: boolean}) {
  const answered = data !== undefined;
  const read = useTogether({data, isPending: !answered}, optional || answered);
  // As the car's and the robot's cards: a read that has answered with nothing has no card.
  return read.isPending || read.data ? <p>{name}: {read.data ?? 'Henter…'}</p> : null;
}
const cards = (robot?: string, car?: string, ideas?: string) => <>
  <Card name="Robot" {...(robot ? {data: robot} : {})} />
  <Card name="Tesla" {...(car ? {data: car} : {})} />
  <Card name="Musik" optional {...(ideas ? {data: ideas} : {})} />
</>;
const shown = () => screen.getAllByText(/:/).map(node => node.textContent);
const settle = () => act(async () => { await Promise.resolve(); });

describe('the first answers on a page that has just opened', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    stop = holdFirstAnswers(window);
  });
  afterEach(() => {
    act(stop);
    vi.useRealTimers();
  });

  it('show in one change when the last awaited one is here', async () => {
    const {rerender} = render(cards());
    rerender(cards('I basen'));
    await settle();
    expect(shown()).toEqual(['Robot: Henter…', 'Tesla: Henter…', 'Musik: Henter…']);
    rerender(cards('I basen', '71 %'));
    await settle();
    // The music ideas can take many seconds: nobody waits for them.
    expect(shown()).toEqual(['Robot: I basen', 'Tesla: 71 %', 'Musik: Henter…']);
    rerender(cards('I basen', '71 %', 'Forslag'));
    expect(shown()[2]).toBe('Musik: Forslag');
  });

  it('wait only so long for a slow one', async () => {
    const {rerender} = render(cards());
    rerender(cards('I basen'));
    await settle();
    act(() => { vi.advanceTimersByTime(TOGETHER_MS - 1); });
    expect(shown()[0]).toBe('Robot: Henter…');
    act(() => { vi.advanceTimersByTime(1); });
    expect(shown().slice(0, 2)).toEqual(['Robot: I basen', 'Tesla: Henter…']);
    rerender(cards('I basen', '71 %'));
    expect(shown()[1]).toBe('Tesla: 71 %');
  });

  it('show at once when the wall is touched', async () => {
    const {rerender} = render(cards());
    rerender(cards('I basen'));
    await settle();
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    expect(shown()[0]).toBe('Robot: I basen');
  });
});

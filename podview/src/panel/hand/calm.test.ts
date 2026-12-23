import {expect, it} from 'vitest';
import {Calm} from './calm';

/** The same small tremble every time: about a tenth of a small step. */
const tremble = (n: number) => 0.01 * Math.sin(n * 2.4) + 0.006 * Math.sin(n * 5.1);

it('rests with a hand that trembles, and arrives with one that moves', () => {
  const calm = new Calm();
  const rest: number[] = [];
  for (let n = 0; n < 90; n += 1) {
    calm.add(tremble(n), n / 30);
    if (n > 30) rest.push(calm.at(n / 30) ?? 0);
  }
  expect(Math.max(...rest) - Math.min(...rest)).toBeLessThan(0.008);
  for (let n = 90; n < 105; n += 1) {
    calm.add(Math.min(1, (n - 89) / 8) * 0.3, n / 30);
    calm.at(n / 30);
  }
  expect(calm.at(105 / 30)).toBeGreaterThan(0.24);
  expect(calm.at(105 / 30)).toBeLessThan(0.34);
});

it('one picture far off is a mistake', () => {
  const calm = new Calm();
  for (let n = 0; n < 30; n += 1) {
    calm.add(n === 20 ? 2 : 0, n / 30);
    expect(Math.abs(calm.at(n / 30) ?? 1)).toBeLessThan(0.01);
  }
});

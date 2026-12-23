import {describe, expect, it} from 'vitest';
import type {Did} from './stage';
import {AIM_MS, BETWEEN_MS, DOWN_MOST_MS, DOWN_MS, MARK_MS, resultOf, Trial, TRY_MS, verdictOf, WAKE_MS, WAKES,
  wakeVerdictOf} from './trial';
import type {Ask, Result} from './trial';

const RIGHT: Record<Exclude<Ask, 'aim'>, Did> = {next: 'next', previous: 'previous', pause: 'pause', up: 'up'};

/** Runs a whole test; `answer` says what the hand does at each try. */
function run(answer: (ask: Ask, metres: number) => 'right' | 'other' | 'nothing', wakes = true) {
  const trial = new Trial(0, ['lights', 'tasks']);
  let now = 0;
  const asked: string[] = [];
  while (trial.step.kind !== 'done') {
    const {step} = trial;
    if (step.kind === 'try' && !trial.answer) {
      asked.push(`${String(step.metres)} ${step.ask}`);
      const does = answer(step.ask, step.metres);
      now += 1000;
      if (does === 'right' && step.ask === 'aim') {
        trial.tick(now, step.tile);
        now += AIM_MS;
        trial.tick(now, step.tile);
      } else if (does === 'nothing') {
        now += TRY_MS;
        trial.tick(now, 'music');
      } else trial.did(does === 'right' && step.ask !== 'aim' ? RIGHT[step.ask] : 'open', now);
    } else if (step.kind === 'wake' && !trial.answer && wakes) trial.woke(now += 900);
    else {
      if (step.kind === 'busy' && now % 20_000 < 100) trial.did('pause', now);
      now += 100;
      trial.tick(now, 'music');
    }
  }
  return {trial, now, asked};
}

/** Past the waking and the first mark, at »next«. */
function atFirstTry(tiles: readonly string[]) {
  const trial = new Trial(0, tiles);
  let now = 0;
  while (trial.step.kind !== 'try') {
    if (trial.step.kind === 'wake' && !trial.answer) trial.woke(now);
    trial.tick(now += 100, 'music');
  }
  return {trial, now};
}

describe('waking the screen', () => {
  it('waits for the hand to be down before it asks for it, and times how long it takes', () => {
    const trial = new Trial(0, []);
    let now = MARK_MS;
    trial.tick(now, null, true);
    expect(trial.step).toEqual({kind: 'down', number: 1});
    trial.tick(now += 2000, null, true);
    expect(trial.step.kind).toBe('down');
    trial.tick(now += 100, null);
    trial.tick(now += DOWN_MS, null);
    expect(trial.step).toEqual({kind: 'wake', number: 1});
    trial.woke(now += 1200);
    expect(trial.answer).toBe('hit');
    // A second waking in the same try is not another.
    trial.woke(now += 100);
    expect(trial.wakes).toEqual([1200]);
    trial.tick(now += BETWEEN_MS, null, true);
    expect(trial.step).toEqual({kind: 'down', number: 2});
    // A hand that never goes down does not stop the test.
    trial.tick(now += DOWN_MOST_MS, null, true);
    trial.tick(now += WAKE_MS, null, true);
    expect(trial.answer).toBe('missed');
    expect(trial.wakes).toEqual([1200, null]);
  });

  it('counts what wakes it by itself in the busy minute only', () => {
    const {trial} = run(() => 'right');
    expect(trial.wakes).toHaveLength(WAKES);
    expect(trial.busy.woke).toBe(0);
    const verdict = (hits: number, woke: number) =>
      wakeVerdictOf({wake: {hits, of: 5, seconds: 1}, busy: {did: 0, woke, minutes: 1}});
    expect(verdict(5, 0)).toBe('Håndfladen vækker den sikkert.');
    expect(verdict(4, 3)).toBe('Håndfladen vækker den, men den vågner også af sig selv.');
    expect(verdict(3, 0)).toBe('Håndfladen vækker den ikke sikkert nok.');
    expect(verdict(2, 4)).toBe('Håndfladen er ikke god nok som start.');
  });
});

describe('the five-minute test', () => {
  it('asks for five wakings, seven tries at each mark and a busy minute, in at most six and a half minutes', () => {
    const {now, asked} = run(() => 'nothing', false);
    expect(asked).toHaveLength(28);
    expect(asked.slice(0, 7)).toEqual(['0.6 next', '0.6 aim', '0.6 pause', '0.6 previous', '0.6 up', '0.6 next',
      '0.6 aim']);
    // Nothing works and every wait runs out.
    expect(now).toBeLessThanOrEqual(6.5 * 60_000);
    // Everything works at the first go.
    expect(run(() => 'right').now).toBeLessThanOrEqual(4 * 60_000);
  });

  it('counts right, wrong and missed by mark and gesture', () => {
    const {trial} = run((ask, metres) => metres < 1.5 ? 'right' : ask === 'pause' ? 'other' : 'nothing');
    const result = resultOf(trial);
    expect(result.marks.map(mark => mark.percent)).toEqual([100, 100, 0, 0]);
    expect(result.rows.find(row => row.ask === 'next')?.cells.map(cell => [cell.hits, cell.of]))
      .toEqual([[2, 2], [2, 2], [0, 2], [0, 2]]);
    expect(result.rows.find(row => row.ask === 'next')?.seconds).toBe(1);
    expect(result).toMatchObject({wrong: 2, missed: 12, wake: {hits: 5, of: 5, seconds: 0.9}});
    expect(result.busy).toMatchObject({minutes: 1});
    expect(result.busy.did).toBeGreaterThan(0);
  });

  it('only what comes first in a try counts, and what comes after it is not the next try\'s', () => {
    const {trial, now} = atFirstTry(['lights']);
    trial.did('previous', now + 500);
    trial.did('next', now + 700);
    expect(trial.tries.map(one => one.outcome)).toEqual(['wrong']);
  });

  it('a tile only passed on the way is not aimed at', () => {
    const {trial, now: from} = atFirstTry(['lights']);
    let now = from;
    trial.did('next', now);
    trial.tick(now += BETWEEN_MS, 'music');
    expect(trial.step).toMatchObject({ask: 'aim', tile: 'lights'});
    trial.tick(now += 100, 'lights');
    trial.tick(now += 200, 'tasks');
    trial.tick(now += 500, 'lights');
    expect(trial.answer).toBeNull();
    trial.tick(now += AIM_MS, 'lights');
    expect(trial.answer).toBe('hit');
  });
});

it('says the result in one plain sentence', () => {
  const result = (percents: number[], did: number): Result => ({rows: [], wrong: 0, missed: 0,
    marks: percents.map(percent => ({hits: 0, of: 8, percent})), busy: {did, woke: 0, minutes: 1},
    wake: {hits: 5, of: 5, seconds: 1}});
  expect(verdictOf(result([100, 88, 50, 0], 0))).toBe('Den virker ud til 1 meter.');
  expect(verdictOf(result([100, 100, 88, 0], 5))).toBe('Den virker ud til 1,5 meter, men gør for meget af sig selv.');
  expect(verdictOf(result([60, 20, 0, 0], 0))).toBe('Den rammer ikke sikkert nok endnu.');
  // A lucky far mark does not count when a nearer one failed.
  expect(verdictOf(result([100, 50, 88, 0], 0))).toBe('Den virker ud til 0,6 meter.');
});

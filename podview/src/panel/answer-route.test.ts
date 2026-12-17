import {beforeEach, expect, it} from 'vitest';
import {currentScreen, resetNav, useNav} from './nav';

const nav = useNav.getState;
beforeEach(resetNav);

it('returns from full screen through detail and history to the interrupted recipe', () => {
  nav().push('recipe');
  nav().push('answers');
  nav().openAnswer('receipt');
  nav().expandAnswer('receipt');
  nav().back();
  expect(nav().stack.at(-1)?.answer?.expanded).toBeFalsy();
  expect(nav().stack.at(-1)?.answer?.id).toBe('receipt');
  nav().back();
  expect(currentScreen(nav())).toBe('answers');
  expect(nav().stack.at(-1)?.answer).toBeUndefined();
  nav().back();
  expect(currentScreen(nav())).toBe('recipe');
});

it('a presented answer goes right back, and leaving it does not affect a fresh visit', () => {
  nav().push('answers');
  nav().openAnswer('receipt', true);
  nav().back();
  expect(currentScreen(nav())).toBe('home');
  nav().push('answers');
  expect(nav().stack.at(-1)?.answer).toBeUndefined();
});

it('links a new session to its parent without using the thread for authentication', async () => {
  const {svarThreads} = await import('./screens/svar-model');
  const {readAnswers} = await import('../lib/ha/answers');
  const {addonHistory} = await import('../lib/ha/fixtures/addon');
  const history = addonHistory();
  const items = history.items.map((row, i) => ({
    ...row as object, sessionId: i ? 'original' : 'different', ...(i ? {} : {threadId: 'original'}),
  }));
  const read = readAnswers({ok: true, history: {...history, items}});
  if (!read.ok) throw new Error(read.error);
  const groups = svarThreads(read.answers);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.main.sessionId).toBe('original');
  expect(groups[0]?.followUps[0]?.sessionId).toBe('different');
  const invalid = [items[0], {...items[1], threadId: null}];
  expect(readAnswers({ok: true, history: {...history, items: invalid}}).ok).toBe(false);
});

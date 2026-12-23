// @vitest-environment node
// The board as the panel reads it: the same 24 answers the add-on makes from the 25 everyday questions
// (podvoice/gatekeeper/svar_questions.json), every answer of the old forms still saved in a home, and nothing half.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import boards from '../ha/fixtures/svar-boards.json';
import {validateBoard} from './board';
import {historicalAnswers} from './owner';

const OLD = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../../../tests/fixtures/answers_before_board.json', import.meta.url)), 'utf8',
)) as Row[];

interface Row {receiptId: string; family: string; title: string; observedAt: number; content: object;
  provenance: {kind: string}}

const saved = (rows: readonly Row[]) => {
  const items = rows.map(({receiptId, family, title, observedAt, content, provenance}) =>
    ({receiptId, family, title, observedAt, content, provenance}));
  const receiptIds = items.map(row => row.receiptId);
  const now = Math.max(...items.map(row => row.observedAt)) * 1000 + 1000;
  return historicalAnswers(
    {schema: 'podview.answer-history.v1', bootId: 'b', roomId: 'r', revision: 1, removalRevision: 0, items, receiptIds},
    {bootId: 'b', roomId: 'r', capabilities: {answerRead: true}, answerHistoryRevision: 1,
      answerHistoryRemovalRevision: 0, answerHistoryReceiptIds: receiptIds}, now).items;
};

const chunks = <T>(rows: readonly T[]) => [rows.slice(0, 20), rows.slice(20)].filter(part => part.length);

describe('svar på bordet', () => {
  it('reads every one of the everyday answers exactly as the add-on saved it', () => {
    const rows = boards as unknown as Row[];
    const read = chunks(rows).flatMap(saved);
    expect(read.map(item => item.content)).toEqual(rows.map(row => row.content));
    const heroes = new Set(rows.map(row => (row.content as {hero: {kind: string} | null}).hero?.kind ?? 'text'));
    expect([...heroes].sort()).toEqual(
      ['comparison', 'list', 'match', 'number', 'picture', 'quantity', 'steps', 'text', 'timeline']);
  });

  it('still reads every answer a home saved before the board', () => {
    const read = chunks(OLD).flatMap(saved);
    expect(read.map(item => item.kind)).toEqual(OLD.map(row => row.family));
  });

  it('refuses anything outside the closed shape, and a board from anyone but Chad', () => {
    const [row] = boards as unknown as Row[];
    if (!row) throw new Error('fixture');
    const options = {ownerReceiptIds: [row.receiptId], allowConversation: true};
    const good = validateBoard(row.content, options);
    const base = {...good, hero: {kind: 'number', value: '6', unit: 'min', label: null, total: null}};
    expect(() => validateBoard(base, options)).not.toThrow();
    for (const bad of [
      {...good, html: '<b>'},
      {...good, topic: 'penge'},
      {...good, summary: 'Se https://example.com'},
      {...good, facts: [{label: 'Tid', value: ''}]},
      {...good, actions: [{kind: 'unlock', page: 'bil'}]},
      {...good, actions: [{kind: 'light', room: 'Stuen', percent: 101}]},
      {...good, actions: [{kind: 'timer', seconds: 0, label: null}]},
      {...base, hero: {...base.hero, value: 6}},
      {...base, hero: {...base.hero, onPress: 'x'}},
      {...good, hero: {kind: 'steps', steps: [{text: 'Kun ét trin', seconds: null}]}},
      {...good, hero: {kind: 'picture', picture: 'https://x.dk/a.png', parts: []}},
    ]) expect(() => validateBoard(bad, options)).toThrow();
    expect(() => saved([{...row, provenance: {kind: 'owner_sources'}}])).toThrow('invalid_historical_answer');
  });
});

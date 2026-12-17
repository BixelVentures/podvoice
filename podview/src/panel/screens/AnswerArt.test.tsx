import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';
import type {Answer} from '../../screens/answers/types';
import {AnswerCard} from './AnswerCard';

const sources = [{id: 's', label: 'Beskrivelse', url: 'https://example.org/', scope: 'Forklaring'}];
const text = (title: string, summary: string): Answer => ({
  id: 'a',
  kind: 'concise',
  title,
  content: {summary, sources},
});

describe('Svar illustrations', () => {
  it('lets a reader remove and restore gravity without changing the saved answer', async () => {
    const a = text('Hvorfor falder Månen ikke ned?', 'Månen falder hele tiden mod Jorden.');
    const {rerender} = render(<AnswerCard connected answer={a} />);
    await userEvent.click(screen.getByRole('button', {name: 'Fjern tyngdekraften'}));
    rerender(<AnswerCard connected answer={{...a, historical: true}} />);
    expect(screen.getByText('Lige frem')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: 'Genskab tyngdekraften'}));
    expect(screen.getByText('Fart fremad')).toBeTruthy();
  });

  it('teaches a stated time, wraps at midnight and resets on a new value', async () => {
    const {rerender} = render(<AnswerCard connected answer={text('Hvad er klokken?', 'Klokken er 23.45.')} />);
    await userEvent.click(screen.getByRole('button', {name: '+15 min.'}));
    expect(screen.getByText('00.00')).toBeTruthy();
    rerender(
      <AnswerCard connected answer={text('Hvordan ser kvart over otte ud?', 'Minutviseren står på tre.')} />,
    );
    expect(screen.getByText('08.15')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: '−15 min.'}));
    expect(screen.getByText('08.00')).toBeTruthy();
  });

  it('scales only the two stated ingredients from the answer’s actual serving count', async () => {
    const a = text('Hvad kan erstatte fløde?', 'Til 3 personer kan du bruge 1,5 dl mælk og 45 g smør.');
    render(<AnswerCard connected answer={a} />);
    await userEvent.click(screen.getByRole('button', {name: 'En person mere'}));
    expect(screen.getByText('200 ml mælk')).toBeTruthy();
    expect(screen.getByText('60 g smør')).toBeTruthy();
  });

  it('compares only supplied electricity amounts, preserving the original chart', async () => {
    const a = {
      id: 'c',
      kind: 'chart',
      title: 'Hvad brugte vi?',
      content: {
        summary: 'Dagens strøm',
        unit: 'kWh',
        unitSingular: 'kWh',
        sources,
        items: [
          {id: 'a', label: 'Elbil', value: 1.9, sourceId: 's'},
          {id: 'b', label: 'I alt', value: 7.6, sourceId: 's'},
        ],
      },
    };
    render(<AnswerCard connected answer={a} />);
    await userEvent.click(screen.getByRole('button', {name: 'Vis uden bil'}));
    expect(screen.getByText('5,7 kWh')).toBeTruthy();
    expect(screen.queryByText('Elbil')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'Vis grundlag'}));
    expect(screen.getByText('Elbil')).toBeTruthy();
  });

  it('shows the question first, the answer once and the next question below the graphic', () => {
    const a = text('Hvorfor falder Månen ikke ned?', 'Månen falder hele tiden mod Jorden.');
    const {container} = render(<AnswerCard connected answer={a} footer={<p>Næste spørgsmål</p>} />);
    expect(screen.getByRole('heading').textContent).toBe(a.title);
    expect(screen.getByText('Månen falder hele tiden mod Jorden.')).toBeTruthy();
    expect(container.querySelector('[data-answer-art]')?.parentElement?.nextElementSibling?.textContent)
      .toBe('Næste spørgsmål');
  });

  it('does not make up numbers or display invalid data', () => {
    const {container, rerender} = render(
      <AnswerCard connected answer={text('Hvad er klokken?', 'Et sted efter frokost.')} />,
    );
    for (const a of [
      text('Månens faser', 'Der er fuldmåne på onsdag.'),
      text('Erstat fløde?', 'Brug mælk og smør.'),
      text('Hvad er klokken?', 'Klokken er 25.30.'),
      text('Hvornår går toget?', 'Klokken 06.45 eller 07.00.'),
      text('Hvad med elbilen?', 'Bilen brugte 4 kWh.'),
      {
        ...text('Hvorfor falder Månen ikke ned?', 'Tyngdekraft'),
        content: {summary: 'Månen falder mod Jorden', sources: []},
      },
    ]) {
      rerender(<AnswerCard connected answer={a} />);
      expect(container.querySelector('[data-answer-art]')).toBeNull();
    }
  });
});

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';
import type {Interaction} from '../../lib/answers/content';
import type {Answer} from '../../screens/answers/types';
import {AnswerCard} from './AnswerCard';
import {answerArtKind, AnswerThumbnail} from './AnswerArt';

const sources = [{id: 's', label: 'Beskrivelse', url: 'https://example.org/', scope: 'Forklaring'}];
const text = (title: string, summary: string, interaction?: Interaction): Answer => ({
  id: 'a',
  provenance: {kind: 'ai_explanation'},
  kind: 'concise',
  title,
  content: {summary, sources, ...(interaction ? {interaction} : {})},
});
const orbit = text('Hvorfor falder Månen ikke ned?', 'Månen falder hele tiden mod Jorden.',
  {kind: 'orbit', gravity: true});

describe('Svar illustrations', () => {
  it('lets a reader remove and restore gravity without changing the saved answer', async () => {
    const {rerender} = render(<AnswerCard connected answer={orbit} />);
    await userEvent.click(screen.getByRole('button', {name: 'Fjern tyngdekraften'}));
    rerender(<AnswerCard connected answer={{...orbit, historical: true}} />);
    expect(screen.getByText('Lige frem')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: 'Genskab tyngdekraften'}));
    expect(screen.getByText('Fart fremad')).toBeTruthy();
    rerender(<AnswerCard connected answer={text('Og hvis vi fjernede den?', 'Så ville den fortsætte lige frem.',
      {kind: 'orbit', gravity: false})} />);
    expect(screen.getByText('Lige frem')).toBeTruthy();
  });

  it('teaches the supplied time, wraps at midnight and resets on a new value', async () => {
    const first = text('Can you show me?', 'Just before midnight.', {kind: 'clock', hour: 23, minute: 45});
    const {rerender} = render(<AnswerCard connected answer={first} />);
    await userEvent.click(screen.getByRole('button', {name: '+15 min.'}));
    expect(screen.getByText('00.00')).toBeTruthy();
    rerender(<AnswerCard connected answer={text('Og om morgenen?', 'Sådan ser det ud.',
      {kind: 'clock', hour: 8, minute: 15})} />);
    expect(screen.getByText('08.15')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: '−15 min.'}));
    expect(screen.getByText('08.00')).toBeTruthy();
  });

  it('scales arbitrary supplied items in their own units and honours the portion limits', async () => {
    const interaction = {kind: 'quantity', portions: 3, items: [
      {label: 'Blå maling', amount: 150, unit: 'ml'},
      {label: 'Gul maling', amount: 45, unit: 'g'},
    ]} satisfies Interaction;
    const paint = (portions: number) => text('Hvordan blandes farven?', 'Bland disse mængder.',
      {...interaction, portions});
    const {rerender} = render(<AnswerCard connected answer={paint(3)} />);
    await userEvent.click(screen.getByRole('button', {name: 'Øg antal'}));
    expect(screen.getByText('200 ml')).toBeTruthy();
    expect(screen.getByText('60 g')).toBeTruthy();
    expect(screen.getByText('Blå maling')).toBeTruthy();
    rerender(<AnswerCard connected answer={paint(1)} />);
    expect(screen.getByRole('button', {name: 'Sænk antal'}).hasAttribute('disabled')).toBe(true);
    rerender(<AnswerCard connected answer={paint(24)} />);
    expect(screen.getByRole('button', {name: 'Øg antal'}).hasAttribute('disabled')).toBe(true);
  });

  it('toggles a labelled share and restores the total without assuming a domain', async () => {
    const a = text('Hvad koster det?', 'Her er beløbet.', {
      kind: 'breakdown', unit: 'kr.', label: 'fragt', total: 130.75, part: 31.25,
    });
    render(<AnswerCard connected answer={a} />);
    await userEvent.click(screen.getByRole('button', {name: 'Vis uden fragt'}));
    expect(screen.getByText('99,5 kr.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', {name: 'Vis med fragt'}));
    expect(screen.getByText('130,75 kr.')).toBeTruthy();
  });

  it('compares rows to the selected baseline and deselects on a second tap', async () => {
    const a = text('Hvor langt gik vi?', 'Det blev til to ture.', {
      kind: 'bars', unit: 'km', items: [{label: 'Mandag', value: 5}, {label: 'Tirsdag', value: 8}],
    });
    render(<AnswerCard connected answer={a} />);
    const monday = screen.getByRole('button', {name: 'Mandag'});
    const tuesday = screen.getByRole('button', {name: 'Tirsdag'});
    await userEvent.click(monday);
    expect(monday.getAttribute('aria-pressed')).toBe('true');
    expect(tuesday.textContent).toContain('(+3)');
    await userEvent.click(tuesday);
    expect(monday.textContent).toContain('(-3)');
    await userEvent.click(tuesday);
    expect(tuesday.getAttribute('aria-pressed')).toBe('false');
    expect(monday.textContent).not.toContain('(-3)');
  });

  it('shows the question first, the answer once and the next question below the graphic', () => {
    const {container} = render(<AnswerCard connected answer={orbit} footer={<p>Næste spørgsmål</p>} />);
    expect(screen.getByRole('heading').textContent).toBe(orbit.title);
    expect(screen.getByText('Månen falder hele tiden mod Jorden.')).toBeTruthy();
    expect(container.querySelector('[data-answer-art]')?.parentElement?.nextElementSibling?.textContent)
      .toBe('Næste spørgsmål');
  });

  it('never infers an illustration from the wording or chart labels, including in history', () => {
    const {container, rerender} = render(<AnswerThumbnail answer={orbit} />);
    expect(container.querySelector('svg')).toBeTruthy();
    for (const a of [
      text('Hvorfor falder Månen ikke ned?', 'Månen falder hele tiden mod Jorden.'),
      text('Hvad kan erstatte fløde?', 'Til 3 personer kan du bruge 1,5 dl mælk og 45 g smør.'),
      text('Hvad er klokken?', 'Klokken er 23.45.'),
      {id: 'c', kind: 'chart', title: 'Hvad brugte vi?', content: {
        summary: 'Dagens strøm', unit: 'kWh', unitSingular: 'kWh', sources, items: [
          {id: 'a', label: 'Elbil', value: 1.9, sourceId: 's'}, {id: 'b', label: 'I alt', value: 7.6, sourceId: 's'},
        ],
      }},
      {...orbit, provenance: {kind: 'other'}},
      {...orbit, exampleOnly: true},
      {...orbit, hidden: true},
      {...orbit, content: {...orbit.content, sources: []}},
      text('Ugyldig tid', 'Ukendt.', {kind: 'clock', hour: 25, minute: 15}),
    ]) {
      expect(answerArtKind(a)).toBeNull();
      rerender(<AnswerThumbnail answer={a} />);
      expect(container.querySelector('svg')).toBeNull();
    }
  });
});

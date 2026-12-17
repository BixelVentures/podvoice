import {fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {expect, it, vi} from 'vitest';
import {AnswerHistory, matchingAnswer} from './AnswerHistory';
import {svarThreads} from './svar-model';

const today = new Date();
today.setHours(9, 15, 0, 0);
const at = (days: number) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() - days, 9, 15).getTime() / 1000;
const threads = svarThreads([
  {kind: 'concise', title: 'Hvorfor falder Månen ikke ned?', id: 'm', sessionId: 'space', observedAt: at(1),
    content: {summary: 'Månen falder hele tiden mod Jorden.',
      sources: [{id: 's', label: 'Beskrivelse', url: 'https://example.org/', scope: 'Forklaring'}]}},
  {kind: 'concise', title: 'Og uden tyngdekraft?', id: 'm2', sessionId: 'space', observedAt: at(0),
    content: {summary: 'Så fortsætter den lige frem.'}},
  {kind: 'fact-card', title: 'Hvor meget brugte vi?', id: 'e', observedAt: at(1),
    content: {facts: [{id: 'internal-id', label: 'Bilens forbrug', value: '14,8 kWh'}]}},
  {kind: 'steps', title: 'Et papirfly', id: 'p', observedAt: at(4)},
  {kind: 'concise', title: 'Mangler tidspunkt', id: 'u'},
]);

function mount(scrollTop = 0) {
  const onOpen = vi.fn();
  const onScrollTop = vi.fn();
  function View() {
    const [query, onQuery] = useState('');
    return <AnswerHistory {...{threads, query, onQuery, onOpen, scrollTop, onScrollTop, building: true}} />;
  }
  const {container} = render(<View />);
  return {onOpen, onScrollTop, container};
}

it('groups by last activity and keeps one press target per conversation, including undated answers', async () => {
  const user = userEvent.setup();
  const {onOpen} = mount();
  const now = within(screen.getByRole('region', {name: 'I dag'}));
  expect(now.getAllByRole('button')).toHaveLength(1);
  expect(now.getByText('09.15')).toBeTruthy();
  expect(now.getByText('2 svar · Rummet')).toBeTruthy();
  expect(now.getByRole('button').querySelector('svg[viewBox="0 0 76 76"]')).toBeTruthy();
  expect(screen.getByRole('region', {name: 'I går'}).textContent).toContain('Hvor meget');
  expect(screen.getByRole('region', {name: 'Uden dato'}).querySelector('time')).toBeNull();
  expect(screen.getByText('Svarer…')).toBeTruthy();
  await user.click(now.getByRole('button', {name: /Månen/}));
  expect(onOpen).toHaveBeenCalledWith('m');
});

it('searches questions, follow-up text and visible facts, never internal identifiers', async () => {
  const user = userEvent.setup();
  const {onOpen} = mount();
  const input = screen.getByRole('searchbox', {name: 'Søg i tidligere svar'});
  await user.type(input, ' FORTSÆTTER ');
  expect(screen.queryByText('I går')).toBeNull();
  await user.click(screen.getByRole('button', {name: /Månen/}));
  expect(onOpen).toHaveBeenCalledWith('m');
  expect(threads[0] && matchingAnswer(threads[0], 'FORTSÆTTER')?.id).toBe('m2');
  await user.clear(input);
  await user.type(input, '14,8');
  expect(screen.getByText('Hvor meget brugte vi?')).toBeTruthy();
  await user.clear(input);
  await user.type(input, 'internal-id');
  expect(screen.getByText('Ingen svar fundet')).toBeTruthy();
  await user.click(screen.getByRole('button', {name: 'Vis alle svar'}));
  expect(screen.getByText('I går')).toBeTruthy();
});

it('restores the list offset on return and resets it for a new search', async () => {
  const {container, onScrollTop} = mount(214);
  const list = container.querySelector<HTMLElement>('[data-answer-list]');
  if (!list) throw new Error('Missing answer list');
  expect(list.scrollTop).toBe(214);
  fireEvent.scroll(list, {target: {scrollTop: 311}});
  expect(onScrollTop).toHaveBeenCalledWith(311);
  await userEvent.type(screen.getByRole('searchbox'), 'm');
  expect(list.scrollTop).toBe(0);
  expect(onScrollTop).toHaveBeenLastCalledWith(0);
});

import {fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it, vi} from 'vitest';
import {AnswerHistory} from './AnswerHistory';
import {svarThreads} from './svar-model';

const today = new Date();
today.setHours(9, 15, 0, 0);
const at = (days: number) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() - days, 9, 15).getTime() / 1000;
const threads = svarThreads([
  {kind: 'concise', title: 'Hvorfor falder Månen ikke ned?', id: 'm', sessionId: 'space', observedAt: at(1),
    provenance: {kind: 'ai_explanation'},
    content: {summary: 'Månen falder hele tiden mod Jorden.', interaction: {kind: 'orbit', gravity: true},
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
  render(<AnswerHistory {...{threads, onOpen, scrollTop, onScrollTop, building: true}} />);
  return {onOpen, onScrollTop};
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

it('shows all conversations grouped by day without a search field', () => {
  mount();
  expect(screen.queryByRole('searchbox')).toBeNull();
  const list = screen.getByRole('region', {name: 'Tidligere svar'});
  expect(within(list).getAllByRole('button')).toHaveLength(threads.length);
  expect(within(list).getAllByRole('heading')[0]?.textContent).toBe('I dag');
});

it('restores the list offset on return and reports subsequent scrolling', () => {
  const {onScrollTop} = mount(214);
  const list = screen.getByRole('region', {name: 'Tidligere svar'});
  expect(list.scrollTop).toBe(214);
  fireEvent.scroll(list, {target: {scrollTop: 311}});
  expect(onScrollTop).toHaveBeenLastCalledWith(311);
});

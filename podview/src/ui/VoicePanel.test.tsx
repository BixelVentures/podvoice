import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it, vi} from 'vitest';
import {Button} from './Button';
import type {ChadPhase} from './Chad';
import {VoicePanel} from './VoicePanel';

it('keeps a single accessible Chad target including the text and stop key, separate from music', async () => {
  const voice = vi.fn(), music = vi.fn();
  const panel = (phase: ChadPhase) =>
    <VoicePanel phase={phase} level={null} onPress={voice} error="Mikrofonen er optaget">
      <Button onPress={music}>Vælg musik</Button>
    </VoicePanel>;
  const view = render(panel('ready'));
  const action = screen.getByRole('button', {name: /Tryk for at tale/});
  const face = action.querySelector('canvas');
  expect(action.id).toBe('chad-panel-action');
  expect(action.querySelector('svg')).toBeNull();
  expect(face).toBeTruthy();
  await userEvent.click(screen.getByText('Tryk for at tale'));
  await userEvent.click(screen.getByText('Vælg musik'));
  expect(voice).toHaveBeenCalledTimes(1);
  expect(music).toHaveBeenCalledTimes(1);
  for (const [phase, status] of [['starting', 'Starter …'], ['listening', 'Jeg lytter'],
    ['thinking', 'Jeg tænker'], ['speaking', 'Jeg svarer'], ['interrupted', 'Jeg lytter igen']] as const) {
    view.rerender(panel(phase));
    expect(screen.getByRole('button', {name: 'Stop samtalen med Chad'})).toBe(action);
    expect(action.textContent).toContain(status);
    expect(action.querySelector('canvas')).toBe(face);
    await userEvent.click(screen.getByText('Stop'));
  }
  view.rerender(panel('error'));
  expect(action.textContent).toContain('Mikrofonen er optaget');
  await userEvent.click(screen.getByText('Prøv igen'));
  expect(voice).toHaveBeenCalledTimes(7);
  expect(music).toHaveBeenCalledTimes(1);
});

it('never invents a microphone level and distinguishes measured silence from absent samples', () => {
  const panel = (phase: ChadPhase, level: number | null) =>
    <VoicePanel phase={phase} level={level} onPress={vi.fn()}>{null}</VoicePanel>;
  const {container, rerender} = render(panel('listening', null));
  const meter = () => container.querySelector('[data-mic-level]');
  expect(meter()).toBeNull();
  rerender(panel('listening', 0));
  expect(meter()?.getAttribute('data-mic-level')).toBe('0');
  rerender(panel('listening', .5));
  expect(meter()?.getAttribute('data-mic-level')).toBe('0.5');
  for (const phase of ['ready', 'starting', 'error'] as const) {
    rerender(panel(phase, .4));
    expect(meter()).toBeNull();
  }
  for (const invalid of [-1, 2, NaN, Infinity, null]) {
    rerender(panel('speaking', invalid));
    expect(meter()).toBeNull();
  }
});

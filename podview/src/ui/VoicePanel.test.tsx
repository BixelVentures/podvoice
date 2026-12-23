import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MotionGlobalConfig} from 'motion/react';
import {expect, it, vi} from 'vitest';
import {Button} from './Button';
import type {ChadPhase} from './Chad';
import {VoicePanel} from './VoicePanel';

// The outgoing caption can still be fading. Exactly one phrase must be announced.
function announced(status = screen.getByRole('status')) {
  const current = status.querySelectorAll(':scope > span:not([aria-hidden="true"])');
  expect(current.length).toBe(1);
  return current[0]?.textContent;
}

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
  for (const [phase, status] of [['starting', 'Starter …'], ['listening', 'Tal nu'],
    ['thinking', 'Jeg tænker'], ['speaking', 'Jeg svarer'], ['interrupted', 'Jeg lytter igen']] as const) {
    view.rerender(panel(phase));
    expect(screen.getByRole('button', {name: 'Stop samtalen med Chad'})).toBe(action);
    expect(action.textContent).toContain(status);
    expect(action.querySelector('canvas')).toBe(face);
    await userEvent.click(screen.getByText('Tryk på Chad for at stoppe'));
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

it('waits for the gate, then gives a visual and verbal cue. A follow-up stays open without the interruption nod', () => {
  const panel = (phase: ChadPhase) =>
    <VoicePanel phase={phase} level={.7} outputLevel={.2} onPress={vi.fn()}>{null}</VoicePanel>;
  const view = render(panel('starting'));
  const status = screen.getByRole('status');
  expect(announced(status)).toBe('Starter …');
  expect(view.queryByText('Vent et øjeblik')).toBeNull();
  expect(view.container.querySelector('[data-mic-level]')).toBeNull();
  const face = view.container.querySelector('canvas');
  view.rerender(panel('listening'));
  expect(announced(status)).toBe('Tal nu');
  expect(status.querySelector('svg')).toBeTruthy();
  expect(view.container.querySelector('[data-mic-level]')).toBeTruthy();
  view.rerender(panel('followup'));
  expect(announced(status)).toBe('Jeg lytter igen');
  expect(view.container.querySelector('[data-chad-phase="followup"]')).toBeTruthy();
  view.rerender(panel('ready'));
  expect(view.container.querySelector('canvas')).toBe(face);
  expect(announced(status)).toBe('Tryk for at tale');
  expect(view.container.querySelector('[data-mic-level]')).toBeNull();
});

it('keeps mic mute separate from stop and hides listening prompts and levels until unmuted', async () => {
  const toggle = vi.fn(), stop = vi.fn();
  const panel = (phase: ChadPhase, muted: boolean) =>
    <VoicePanel phase={phase} level={.7} microphone={{muted, toggle}} onPress={stop}>{null}</VoicePanel>;
  const view = render(panel('starting', false));
  const key = screen.getByRole('button', {name: 'Slå mikrofon fra'});
  await userEvent.click(key);
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();
  for (const phase of ['listening', 'interrupted', 'followup'] as const) {
    view.rerender(panel(phase, true));
    expect(announced()).toBe('Mikrofon slukket');
    expect(view.container.querySelector('[data-mic-level]')).toBeNull();
    expect(key.getAttribute('aria-pressed')).toBe('true');
  }
  view.rerender(panel('speaking', true));
  expect(announced()).toBe('Jeg svarer');
  await userEvent.click(screen.getByRole('button', {name: 'Slå mikrofon til'}));
  expect(toggle).toHaveBeenCalledTimes(2);
  expect(stop).not.toHaveBeenCalled();
  view.rerender(panel('listening', false));
  expect(announced()).toBe('Tal nu');
  view.rerender(panel('ready', false));
  expect(screen.queryByRole('button', {name: /Slå mikrofon/})).toBeNull();
  expect(!key.isConnected || !!key.closest('[inert]')).toBe(true);
});

it('keeps one fixed status above the face across a quick cancellation and restart', () => {
  const renderPhase = (phase: ChadPhase) =>
    <VoicePanel phase={phase} level={null} onPress={vi.fn()}>{null}</VoicePanel>;
  const view = render(renderPhase('ready'));
  const status = screen.getByRole('status');
  const face = view.container.querySelector('canvas');
  for (const phase of ['starting', 'ready', 'starting', 'listening', 'ready'] as const) {
    view.rerender(renderPhase(phase));
    expect(screen.getByRole('status') === status).toBe(true);
    expect(status.classList.contains('h-14')).toBe(true);
    expect(status.nextElementSibling?.querySelector('canvas') === face).toBe(true);
    expect(announced(status)).toBe(phase === 'ready' ? 'Tryk for at tale' : phase === 'starting' ? 'Starter …' : 'Tal nu');
    // A closed microphone does not invite speech: what is left of the words is on its way out, and no longer said.
    if (phase === 'ready') {
      const left = view.queryByText('Tal nu');
      expect(left === null || (left.getAttribute('aria-hidden') === 'true' && left.style.opacity === '0')).toBe(true);
    }
  }
});

it('never cuts anything off: what gives way fades under what takes its place', () => {
  MotionGlobalConfig.skipAnimations = false;
  try {
    const panel = (phase: ChadPhase, muted = false) => <VoicePanel phase={phase} level={.4} onPress={vi.fn()}
      microphone={{muted, toggle: vi.fn()}} error="Mikrofonen er optaget">{null}</VoicePanel>;
    const view = render(panel('listening'));
    const left = (text: string) => view.queryByText(text)?.closest('[aria-hidden="true"]');
    const bars = () => view.container.querySelectorAll('.bg-current').length;
    view.rerender(panel('listening', true));
    expect(left('Tal nu')).toBeTruthy();
    expect(bars()).toBe(29);
    expect(view.container.querySelector('[data-mic-level]')).toBeNull();
    view.rerender(panel('error'));
    expect(left('Mikrofon slukket')).toBeTruthy();
    view.rerender(panel('starting'));
    expect(left('Prøv igen')).toBeTruthy();
    expect(announced()).toBe('Starter …');
  } finally {
    MotionGlobalConfig.skipAnimations = true;
  }
});

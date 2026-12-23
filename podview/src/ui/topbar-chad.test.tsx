import {MotionGlobalConfig} from 'motion/react';
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {expect, it, vi} from 'vitest';
import {Topbar} from './Topbar';
import type {TopbarProps} from './Topbar';

const base = {heading: 'Burgerboller', clock: '15.15', date: 'Tors. 17. dec.', onRest: () => undefined};
const history = () => screen.getByRole('button', {name: /^Se tidligere svar/});

it('gives Chad and history separate taps without a hold, alongside a timer and a mini player', async () => {
  const talk = vi.fn(), open = vi.fn(), timer = vi.fn(), hold = vi.fn();
  render(<Topbar {...base} svar={{current: false, onPress: open, onHold: hold}} svarState="hvile"
    chad={{phase: 'ready', inPanel: false, onPress: talk}} mini={<button>Musik</button>}
    timer={{name: 'Hævning', count: '30:00', left: 1, onPress: timer}} />);
  const action = screen.getByRole('button', {name: 'Tal med Chad'});
  expect(action.textContent).toBe('Chad');
  expect(action.querySelector('canvas')).toBeTruthy();
  expect(history().id).toBe('open-history');
  expect(history().hasAttribute('data-svar-hold')).toBe(false);
  expect(history().dataset.opens).toBe('answers');
  expect(history().dataset.svarState).toBe('hvile');
  const chip = screen.getByRole('button', {name: 'Timer 30:00, Hævning'});
  expect(chip.closest('[data-topbar="right"]')).toBeNull();
  expect(screen.getByText('Musik').closest('[data-topbar="right"]')).toBeTruthy();
  await userEvent.click(action);
  await userEvent.click(history());
  await userEvent.click(chip);
  expect([talk, open, timer, hold].map(fn => fn.mock.calls.length)).toEqual([1, 1, 1, 0]);
});

it('keeps the same talk target for stop, retry and interruption', async () => {
  const onPress = vi.fn();
  const bar = (phase: NonNullable<TopbarProps['chad']>['phase']) => (
    <Topbar {...base} svar={{current: false, onPress: vi.fn()}} chad={{phase, inPanel: false, onPress}} />
  );
  const {rerender} = render(bar('starting'));
  const action = screen.getByRole('button', {name: 'Stop samtalen med Chad'});
  for (const phase of ['listening', 'thinking', 'speaking', 'interrupted'] as const) {
    rerender(bar(phase));
    expect(action.textContent).toBe('Stop');
    expect(action.dataset.chadPhase).toBe(phase);
    await userEvent.click(action);
  }
  for (const phase of ['error', 'ready'] as const) {
    rerender(bar(phase));
    expect(screen.getByRole('button', {name: 'Tal med Chad'})).toBe(action);
    await userEvent.click(action);
  }
  expect(onPress).toHaveBeenCalledTimes(6);
});

it('keeps the active topbar to Stop and Svar even when a microphone is available', () => {
  const chad = {phase: 'listening' as const, inPanel: false, onPress: vi.fn(),
    microphone: {muted: false, toggle: vi.fn()}};
  const bar = () => <Topbar {...base} svar={{current: false, onPress: vi.fn()}} chad={chad} />;
  const {rerender} = render(bar());
  for (const muted of [false, true]) {
    chad.microphone.muted = muted;
    rerender(bar());
    const stop = screen.getByRole('button', {name: 'Stop samtalen med Chad'});
    const field = stop.closest<HTMLElement>('[data-topbar="chad"]');
    expect(field && within(field).getAllByRole('button')).toEqual([stop, history()]);
    expect(screen.queryByRole('button', {name: /mikrofon/i})).toBeNull();
  }
});

it('shows only history for the large Chad panel and preserves the HA connection status', async () => {
  const open = vi.fn();
  const props = {...base, svar: {current: true, onPress: open},
    chad: {phase: 'listening' as const, inPanel: true, onPress: vi.fn()}};
  const {rerender} = render(<Topbar {...props} svarState="hvile" />);
  expect(screen.queryByRole('button', {name: /Chad/})).toBeNull();
  expect(history().getAttribute('aria-current')).toBe('page');
  expect(history().querySelector('[data-svar-footnote="voice-offline"]')).toBeNull();
  expect(history().getAttribute('aria-label')).toBe('Se tidligere svar');
  await userEvent.click(history());
  expect(open).toHaveBeenCalledTimes(1);
  rerender(<Topbar {...props} svarState="lytter" />);
  expect(history().dataset.svarState).toBe('lytter');
  expect(history().textContent).toContain('Lytter…');
  rerender(<Topbar {...props} svarState="offline" />);
  expect(history().textContent).toContain('Forbinder til Home Assistant …');
});

it('lets the player and the weather trade places in the bar, one fading as the other comes', () => {
  MotionGlobalConfig.skipAnimations = false;
  try {
    const bar = (mini: boolean) => <Topbar {...base}
      weather={{glyph: 'cloud', temperature: '7°', condition: 'Let skyet'}} onWeather={vi.fn()}
      svar={{current: false, onPress: vi.fn(), onHold: vi.fn()}}
      chad={{phase: 'ready', inPanel: !mini, onPress: vi.fn()}} mini={mini ? <button>Musik</button> : null} />;
    const view = render(bar(true));
    view.rerender(bar(false));
    expect(screen.getByRole('button', {name: /^Vejr/})).toBeTruthy();
    // Still seen, and no longer a key.
    expect(screen.getByText('Musik').closest('[inert]')).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Musik'})).toBeNull();
  } finally {
    MotionGlobalConfig.skipAnimations = true;
  }
});

it('keeps the grey field behind Chad: a field over him left the bar empty (23 Dec 2026)', () => {
  render(<Topbar {...base} svar={{current: false, onPress: vi.fn()}}
    chad={{phase: 'ready', inPanel: false, onPress: vi.fn()}} />);
  const bar = screen.getByRole('button', {name: 'Tal med Chad'}).closest('[data-topbar="chad"]');
  const field = bar?.querySelector(':scope > .bg-pv-line');
  expect(field?.classList.contains('-z-1')).toBe(true);
  // … and in front of the bar's own ground.
  expect(bar?.classList.contains('isolate')).toBe(true);
});

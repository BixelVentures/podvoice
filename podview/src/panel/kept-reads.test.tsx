// A read that fails or never answers, seen on the wall: what Home Assistant said last stands, the read is tried again
// by itself, and a screen with nothing to stand on says so.
import {act, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {robotVehicleFake} from '../lib/ha/fixtures/robot-vehicle';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {READ_RETRY_MS, READ_TIMEOUT_MS, transport} from '../lib/ha/transport';
import {queryClient} from '../lib/query/client';
import {resetNav, useNav} from './nav';
import {useRest} from './Rest';
import {Shell} from './Shell';
import {UNKNOWN_TEXT} from '../lib/ha/outcome';

let fake: FakeHass;
const advance = async (ms: number) => {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
};
const hanging = () => new Promise<never>(() => undefined);

async function mount(setup?: (own: FakeHass) => void) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => { transport.setHass(hass); });
  }});
  fake = own;
  setup?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  await advance(1000);
}
async function reconnect() {
  act(() => { fake.setConnected(false); });
  await advance(60_000);
  act(() => { fake.setConnected(true); });
  await advance(1000);
}
const home = () => within(document.querySelector<HTMLElement>('[data-screen="home"]') ?? document.body);
const recipes = () => home().queryByRole('button', {name: /^Opskrifter/});

describe('reads that fail', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
    queryClient.clear();
    resetNav();
    commands.store.setState({wishes: {}});
  });
  afterEach(() => { vi.useRealTimers(); });

  it('Opskrifter stays on Hjem after one failed read, which is tried again within half a minute', async () => {
    await mount();
    expect(recipes()).toBeTruthy();
    let reads = 0;
    const answer = fake.handlerOf('podvoice.recipes_snapshot');
    fake.handle('podvoice.recipes_snapshot', (...call) => {
      reads += 1;
      if (reads === 1) throw Object.assign(new Error('busy'), {code: 'home_assistant_error'});
      return answer?.(...call);
    });
    await reconnect();
    expect(reads).toBe(1);
    expect(recipes()).toBeTruthy();
    await advance(READ_RETRY_MS);
    expect(reads).toBe(2);
    expect(recipes()).toBeTruthy();
  });

  it('Opskrifter comes to Hjem by itself when only the first read failed', async () => {
    let reads = 0;
    await mount(own => {
      const answer = own.handlerOf('podvoice.recipes_snapshot');
      own.handle('podvoice.recipes_snapshot', (...call) => {
        reads += 1;
        if (reads === 1) throw Object.assign(new Error('busy'), {code: 'home_assistant_error'});
        return answer?.(...call);
      });
    });
    expect(recipes()).toBeNull();
    await advance(READ_RETRY_MS);
    expect(recipes()).toBeTruthy();
  });

  it('the robot and the car keep what they said last while a new link has not answered', async () => {
    await mount(own => { robotVehicleFake(own); });
    const robot = () => home().queryAllByRole('button', {name: /robot|støvsuger/i}).length;
    const car = () => home().queryAllByRole('button', {name: /Tesla|Model Y|bil/i}).length;
    const before = [robot(), car()];
    expect(before.every(Boolean)).toBe(true);
    for (const service of ['podvoice.robot_panel_state', 'podvoice.vehicle_panel_state']) fake.handle(service, hanging);
    if (fake.hass.connection) fake.hass.connection.subscribeMessage = hanging;
    await reconnect();
    expect([robot(), car()]).toEqual(before);
    await advance(3 * READ_TIMEOUT_MS);
    expect([robot(), car()]).toEqual(before);
  });

  it('a robot whose rooms never come says so instead of »Henter« for ever, and gets them by itself', async () => {
    let silent = true;
    await mount(own => {
      robotVehicleFake(own);
      const answer = own.handlerOf('podvoice.robot_cleaning_state');
      own.handle('podvoice.robot_cleaning_state', (...call) => silent ? hanging() : answer?.(...call));
    });
    act(() => { useNav.getState().push('robot'); });
    await advance(1000);
    expect(screen.getByText('Henter aktuel betjening…')).toBeTruthy();
    await advance(READ_TIMEOUT_MS);
    expect(screen.getByText('Rum og indstillinger kunne ikke hentes. Skærmen prøver igen.')).toBeTruthy();
    silent = false;
    await advance(READ_RETRY_MS + 1000);
    expect(screen.getByRole('group', {name: 'Vælg rum'})).toBeTruthy();
  });
});

describe('robot and car at work', () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']});
    vi.setSystemTime(new Date('2026-11-23T11:04:00Z'));
    queryClient.clear();
    resetNav();
    commands.store.setState({wishes: {}});
  });
  afterEach(() => { vi.useRealTimers(); });
  const touch = () => { fireEvent.pointerDown(document.body); fireEvent.pointerUp(document.body); };

  it('Start says »Starter robotten …« at once; an answer that never comes stands until the wall is touched', async () => {
    await mount(own => { robotVehicleFake(own); });
    act(() => { useNav.getState().push('robot'); });
    await advance(1000);
    fake.handle('podvoice.robot_start', () => ({response: {outcome: 'accepted'}}));
    const hero = () => document.getElementById('robot-hero')?.textContent ?? '';
    const start = document.querySelector<HTMLElement>('#robot-hero [data-action-id="start"]');
    if (!start) throw new Error('no start key');
    fireEvent.click(start);
    await advance(50);
    expect(hero()).toContain('Starter robotten …');
    await advance(200_000);
    expect(hero()).not.toContain('Starter robotten …');
    expect(hero()).toContain(UNKNOWN_TEXT);
    // The wall has gone home meanwhile. The touch that opens Robot again only uncovers the message.
    await advance(3_600_000);
    act(() => { resetNav(); useRest.setState({active: false}); });
    touch();
    act(() => { useNav.getState().push('robot'); });
    await advance(5000);
    expect(hero()).toContain(UNKNOWN_TEXT);
    touch();
    await advance(1500);
    expect(hero()).not.toContain(UNKNOWN_TEXT);
  });

  it('the climate card says that the sleeping car is being woken, and keeps the failure for whoever comes back',
    async () => {
      await mount(own => { robotVehicleFake(own); });
      act(() => { useNav.getState().push('vehicle'); });
      await advance(1000);
      fake.mode = 'silent';
      const card = () => document.querySelector('[aria-label="Klimaindstillinger"]')?.parentElement?.textContent ?? '';
      fireEvent.click(screen.getByRole('switch', {name: 'Tænd klima'}));
      await advance(300);
      const ask = screen.getByRole('alertdialog');
      for (const key of within(ask).getAllByRole('button').slice(-1)) fireEvent.click(key);
      await advance(300);
      expect(card()).toContain('Vækker bilen …');
      await advance(90_000);
      expect(card()).not.toContain('Vækker bilen …');
      expect(card()).toContain('kontrollér bilen');
      await advance(20_000);
      expect(card()).toContain('kontrollér bilen');
      touch();
      await advance(1500);
      expect(card()).not.toContain('kontrollér bilen');
    });
});

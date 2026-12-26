// A read that fails or never answers, seen on the wall: what Home Assistant said last stands, the read is tried again
// by itself, and a screen with nothing to stand on says so.
import {act, fireEvent, render, screen, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {robotVehicleFake} from '../lib/ha/fixtures/robot-vehicle';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {findKey} from '../lib/ha/find-music';
import {photosKey} from '../lib/ha/photos';
import {recipesKeyAll} from '../lib/ha/recipes';
import {READ_RETRY_MS, READ_TIMEOUT_MS, transport} from '../lib/ha/transport';
import {queryClient} from '../lib/query/client';
import {resetNav, useNav} from './nav';
import {enterRest, useRest} from './Rest';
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

  it('keeps the photo album while offline and refreshes it when HA returns', async () => {
    await mount();
    const reads = () => fake.calls.filter(call => call.service === 'photos').length;
    act(() => { enterRest(); });
    await advance(1000);
    const before = reads();
    expect(before).toBeGreaterThan(0);
    act(() => { fake.setConnected(false); });
    await advance(1000);
    await act(async () => { await queryClient.invalidateQueries({queryKey: photosKey}); });
    expect(queryClient.getQueryState(photosKey)?.status).toBe('success');
    act(() => { fake.setConnected(true); });
    await advance(1000);
    expect(reads()).toBe(before + 1);
    act(() => { useRest.getState().wake(); });
    await advance(1000);
  });

  it('opening Find musik offline waits for HA before reading picks or shelves', async () => {
    await mount(own => { own.setConnected(false); });
    act(() => { useNav.getState().push('find'); });
    await advance(1000);
    const failed = () => queryClient.getQueryCache().findAll({queryKey: findKey()})
      .filter(query => query.state.status === 'error').map(query => query.queryKey[3]);
    expect(failed()).toEqual([]);
    act(() => { fake.setConnected(true); });
    await advance(1500);
    expect(fake.calls.filter(call => call.service === 'music_picks')).toHaveLength(1);
    expect(failed()).toEqual([]);
  });

  it('pauses offline catalogue refreshes, keeps the Home tile and fetches once on reconnect', async () => {
    await mount();
    const reads = () => fake.calls.filter(call => call.service === 'recipes_snapshot').length;
    const cached = () => queryClient.getQueriesData({queryKey: recipesKeyAll}).map(([, data]) => data);
    expect(reads()).toBe(1);
    expect(cached()).toMatchObject([{ok: true}]);
    act(() => { fake.setConnected(false); });
    await advance(10 * 60_000);
    expect(cached()).toMatchObject([{ok: true}]);
    // Force the same refresh a catalogue change requests. Unsent reads never reach fake.calls.
    await act(async () => { await queryClient.invalidateQueries({queryKey: recipesKeyAll}); });
    expect(cached()).toMatchObject([{ok: true}]);
    expect(recipes()).toBeTruthy();
    act(() => { fake.setConnected(true); });
    await advance(1000);
    expect(reads()).toBe(2);
    expect(recipes()).toBeTruthy();
  });

  it('a cold offline Home does not attempt a catalogue read or show an empty tile, then loads on reconnect', async () => {
    await mount(own => { own.setConnected(false); });
    expect(queryClient.getQueriesData({queryKey: recipesKeyAll}).map(([, data]) => data)).toEqual([undefined]);
    expect(recipes()).toBeNull();
    act(() => { fake.setConnected(true); });
    await advance(1000);
    expect(fake.calls.filter(call => call.service === 'recipes_snapshot')).toHaveLength(1);
    expect(recipes()).toBeTruthy();
  });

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

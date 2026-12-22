import {act, fireEvent, render, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {FAKE_STATIONS} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {resetLastStation} from './radio-now';

let fake: FakeHass;

// Speakers' radio state as the integration pushes it (podvoice/radio_subscribe), with the parts a test sets.
function radioState(patch: Record<string, unknown>) {
  return {
    ok: true, available: true, enabled: true, blocked: [], state: 'idle', station_id: null, target_id: 'kitchen',
    source_kind: 'none', volume_percent: null, actions: ['start'], stations: FAKE_STATIONS,
    targets: [{id: 'kitchen', name: 'Køkkenalrum HomePod', available: true, selectable: true, default: true,
      entity_id: 'media_player.kokkenalrum'}],
    ...patch,
  };
}

function mount(state: Record<string, unknown>) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  fake.handle('podvoice.radio_state', () => ({response: radioState(state)}));
  fake.subscribers.set('podvoice/radio_subscribe', () => radioState(state));
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(
    <Providers>
      <Shell />
    </Providers>,
  );
  act(() => {
    useNav.getState().push('radio');
  });
  return () => document.getElementById('radio-view') ?? document.body;
}

describe('Radio: the hero and »Spiller på« say the same thing', () => {
  beforeEach(() => {
    resetNav();
    resetLastStation();
    commands.store.setState({wishes: {}});
  });

  for (const [name, state] of [
    // Spotify plays in the room (the radio is not the source), while Speakers' radio state still says playing.
    ['Spotify plays in the room', {state: 'playing', source_kind: 'spotify', station_id: 'p3',
      actions: ['start', 'stop', 'move']}],
    // The radio plays a station this page does not know.
    ['an unknown station plays', {state: 'playing', source_kind: 'radio', station_id: 'ukendt',
      actions: ['start', 'stop', 'move']}],
  ] as const) {
    it(`never »Spiller på« under »Ingen station valgt«: ${name}`, async () => {
      const view = mount(state);
      await waitFor(() => {
        expect(within(view()).getByRole('group', {name: 'Stationer'})).toBeTruthy();
        expect(view().textContent).toContain('Køkkenalrum');
      });
      await new Promise(resolve => setTimeout(resolve, 100));
      const text = view().textContent;
      expect(text).toContain('Ingen station valgt');
      expect(text).not.toContain('Spiller på');
      expect(within(view()).getByRole('button', {name: 'Afspil på Køkkenalrum'})).toBeTruthy();
    });
  }

  it('P3 plays, the switch to P1 is refused: the word stands when the speaker reports its volume', async () => {
    const view = mount({state: 'playing', source_kind: 'radio', station_id: 'p3',
      actions: ['start', 'stop', 'move']});
    act(() => {
      fake.patch('media_player.kokkenalrum', 'playing', {podconnect_source: 'radio', media_title: 'P3',
        volume_level: 0.2});
    });
    fake.handle('podvoice.radio_command', () => ({response: {ok: false, outcome: 'rejected', reason: 'pending'}}));
    const tile = await within(view()).findByRole('button', {name: /^P1/});
    await waitFor(() => { expect(tile.hasAttribute('data-disabled')).toBe(false); });
    fireEvent.click(tile);
    const hero = () => view().querySelector('[data-radio-phase]')?.textContent ?? '';
    await waitFor(() => { expect(hero()).toContain('P1 startede ikke'); });
    act(() => { fake.patch('media_player.kokkenalrum', 'playing', {volume_level: 0.21}); });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(hero()).toContain('P1 startede ikke');
  });

  it('says what plays now, once another radio start succeeds after the one that failed', async () => {
    const view = mount({});
    fake.handle('podvoice.radio_command', () => ({response: {ok: false, outcome: 'rejected', reason: 'pending'}}));
    const tile = await within(view()).findByRole('button', {name: /^P1/});
    await waitFor(() => { expect(tile.hasAttribute('data-disabled')).toBe(false); });
    fireEvent.click(tile);
    const hero = () => view().querySelector('[data-radio-phase]')?.textContent ?? '';
    await waitFor(() => { expect(hero()).toContain('P1 startede ikke'); });
    act(() => {
      for (const entry of fake.subscriptions.values()) {
        if (entry.message.type === 'podvoice/radio_subscribe') {
          entry.push(radioState({state: 'playing', source_kind: 'radio', station_id: 'p3',
            target_id: 'stue', actions: ['start', 'stop', 'move'], targets: [
              {id: 'kitchen', name: 'Køkkenalrum HomePod', available: true, selectable: true, default: true,
                entity_id: 'media_player.kokkenalrum'},
              {id: 'stue', name: 'Stue HomePod', available: true, selectable: true, default: false,
                entity_id: 'media_player.stue'}]}));
        }
      }
    });
    await waitFor(() => { expect(hero()).toContain('P3'); });
    expect(hero()).not.toContain('P1 startede ikke');
  });

  it.each([
    [{ok: false, outcome: 'rejected', reason: 'pending'}, 'P1 startede ikke', 'Radioen er i gang med noget andet'],
    [{ok: false, outcome: 'rejected', reason: 'some_new_code'}, 'P1 startede ikke', 'Blev afvist'],
    [{ok: false, outcome: 'unknown', reason: 'unreachable'}, 'P1 svarede ikke', ''],
  ])('a start that fails is told in the hero, in Danish, until the wall is touched (%o)', async (reply, status, why) => {
    const view = mount({});
    fake.handle('podvoice.radio_command', () => ({response: reply}));
    const tile = await within(view()).findByRole('button', {name: /^P1/});
    await waitFor(() => { expect(tile.hasAttribute('data-disabled')).toBe(false); });
    vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
    try {
      const later = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
      fireEvent.click(tile);
      await later(200);
      const hero = () => view().querySelector('[data-radio-phase]')?.textContent ?? '';
      expect(hero()).toContain(status);
      expect(hero()).toContain(why);
      expect(view().textContent).not.toMatch(/pending|unreachable|some_new_code/);
      await later(60_000);
      expect(hero()).toContain(status);
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
      expect(hero()).toContain(status);
      await later(1100);
      expect(hero()).not.toContain(status);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the radio as the source: the station in the hero and »Spiller på« beside the stations', async () => {
    const view = mount({state: 'playing', source_kind: 'radio', station_id: 'p3', actions: ['start', 'stop', 'move']});
    await waitFor(() => {
      expect(within(view()).getByRole('button', {name: 'Spiller på Køkkenalrum'})).toBeTruthy();
    });
    expect(view().textContent).not.toContain('Ingen station valgt');
  });
});

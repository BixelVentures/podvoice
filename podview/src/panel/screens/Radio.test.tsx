import {act, render, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it} from 'vitest';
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

  it('the radio as the source: the station in the hero and »Spiller på« beside the stations', async () => {
    const view = mount({state: 'playing', source_kind: 'radio', station_id: 'p3', actions: ['start', 'stop', 'move']});
    await waitFor(() => {
      expect(within(view()).getByRole('button', {name: 'Spiller på Køkkenalrum'})).toBeTruthy();
    });
    expect(view().textContent).not.toContain('Ingen station valgt');
  });
});

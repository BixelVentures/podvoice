// The owner, 23 Dec: the car stood charging and the wall said »ikke tilsluttet«, because Home Assistant reads Tesla only
// every ten minutes. Someone looking at the car reads it now, but only a car that is awake.
import {act, render, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {CAR_READ_MS} from '../../lib/ha/vehicle';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {greenAfterRestart} from './VehicleRestart.test';

let fake: FakeHass;
let state: 'online' | 'asleep';
let plug: string;
const reads = () => fake.calls.filter(call => call.service === 'vehicle_refresh');

function mount() {
  fake = createFakeHass({confirmMs: 50});
  fake.handle('podvoice.vehicle_panel_state', () => {
    const at = Date.now() / 1000;
    const row = greenAfterRestart(at);
    return {response: {schema: 'podvoice.vehicle_panel.v1', vehicles: [{...row, status: 'observed', observedAt: at,
      fieldObservedAt: {'charging.status': at - 480}, connection: {state, since: null},
      data: {...row.data, batteryPercent: 3, rangeKm: 10, charging: {status: plug}}}]}};
  });
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
}

beforeEach(() => { resetNav(); state = 'online'; plug = 'disconnected'; });
afterEach(() => { vi.useRealTimers(); });

it('reads an awake car when Hjem is seen, and every minute while its page is open', async () => {
  mount();
  await waitFor(() => { expect(reads()).toHaveLength(1); });
  expect(reads()[0]?.data).toEqual({device_id: 'device-car'});
  vi.useFakeTimers({shouldAdvanceTime: true});
  act(() => { useNav.getState().push('vehicle'); });
  await waitFor(() => { expect(document.querySelector('#vehicle-view')?.textContent).toContain('ikke tilsluttet'); });
  await waitFor(() => { expect(reads().length).toBeGreaterThanOrEqual(2); });
  const opened = reads().length;
  await act(async () => { await vi.advanceTimersByTimeAsync(CAR_READ_MS * 2 + 100); });
  expect(reads()).toHaveLength(opened + 2);
});

it('never asks for a car that sleeps', async () => {
  state = 'asleep';
  mount();
  act(() => { useNav.getState().push('vehicle'); });
  await waitFor(() => { expect(document.querySelector('#vehicle-view')?.textContent).toContain('Sover'); });
  expect(reads()).toHaveLength(0);
});

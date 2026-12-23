// Green, 30 Nov 22.15: HA restarted while the car slept. Tesla Fleet then says »offline«, the lock, climate, defrost,
// seats, gear and status sensor are »unknown« until the car reports again, the battery sensor restored 28 % and the
// rear cover renders the missing reading as »open«. The integration fills what is unknown from HA's recorder
// (vehicle_control.last_known): the row below is what it reads from Green's own recorder rows. Every control must
// stay usable (a tap sends; the car may wake for it, as in the Tesla app); only a lost link greys them.
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {useVehicleConfirm} from '../../lib/ha/vehicle';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {useVehicleChoice} from './Vehicle';

const CAR = {
  locked: 'lock.model_y_lock',
  climate: 'climate.model_y_climate',
  defrost: 'switch.model_y_defrost',
  driverSeat: 'select.model_y_seat_heater_left',
  passengerSeat: 'select.model_y_seat_heater_right',
  trunk: 'cover.model_y_trunk',
  status: 'binary_sensor.model_y_status',
  batteryPercent: 'sensor.model_y_battery_level',
};

// The integration's row for Green's car after the restart (podvoice.vehicle_panel_state), times relative to now.
export function greenAfterRestart(now: number, connection: 'offline' | 'unavailable' = 'offline') {
  const wentToSleep = now - 4 * 3600;
  return {
    deviceId: 'device-car',
    name: 'Fam. Bach',
    modelName: 'Model Y',
    status: 'stale',
    observedAt: wentToSleep,
    entities: CAR,
    controls: ['climateOff', 'climateOn', 'defrostOff', 'defrostOn', 'driverSeatHeat', 'lock', 'passengerSeatHeat',
      'rearTrunkToggle', 'temperature', 'unlock'],
    fieldObservedAt: {batteryPercent: wentToSleep, 'charging.status': wentToSleep, locked: wentToSleep - 1200,
      'climate.status': wentToSleep - 600, 'climate.targetTemperatureC': wentToSleep - 600,
      'climate.defrost': wentToSleep - 600, 'climate.driverSeatHeat': wentToSleep - 600,
      'climate.passengerSeatHeat': wentToSleep - 1800, trunk: wentToSleep - 1800},
    reportedAt: {},
    data: {
      batteryPercent: 28,
      locked: true,
      trunk: 'closed',
      charging: {status: 'disconnected'},
      climate: {temperatureC: 11.9, status: 'off', targetTemperatureC: 20.5, defrost: false, driverSeatHeat: 'off',
        passengerSeatHeat: 'off'},
    },
    risk: {revision: 8, unresolved: {access: [], climate: []}, pending: false},
    connection: connection === 'offline' ? {state: 'offline', since: wentToSleep} : {state: 'unavailable', since: null},
    temperatureRange: {min: 15, max: 28, step: 0.5},
  };
}

// HA's live states on Green after the restart.
export function patchGreenStates(fake: FakeHass) {
  for (const id of [CAR.locked, CAR.defrost, CAR.status]) fake.patch(id, 'unknown');
  fake.patch(CAR.climate, 'unknown', {hvac_modes: ['heat_cool', 'off'], min_temp: 15, max_temp: 28,
    temperature: null, current_temperature: null});
  for (const id of [CAR.driverSeat, CAR.passengerSeat]) {
    fake.patch(id, 'unknown', {options: ['off', 'low', 'medium', 'high']});
  }
  fake.patch(CAR.trunk, 'open');
  fake.patch(CAR.batteryPercent, '28', {unit_of_measurement: '%'});
}

let fake: FakeHass;

type Row = ReturnType<typeof greenAfterRestart>;

function mount(connection: 'offline' | 'unavailable' = 'offline', edit: (row: Row) => Row = row => row) {
  let own: FakeHass | null = null;
  own = createFakeHass({
    confirmMs: 30,
    onChange: hass => {
      if (!own || fake !== own) return;
      act(() => {
        transport.setHass(hass);
      });
    },
  });
  fake = own;
  patchGreenStates(fake);
  fake.handle('podvoice.vehicle_panel_state', () => ({
    response: {schema: 'podvoice.vehicle_panel.v1', vehicles: [edit(greenAfterRestart(Date.now() / 1000, connection))]},
  }));
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(
    <Providers>
      <Shell />
    </Providers>,
  );
  act(() => {
    useNav.getState().push('vehicle');
  });
}

const view = () => document.getElementById('vehicle-view') ?? document.body;
const climateCard = () => within(view()).getByRole('region', {name: 'Klima'});
const key = (id: 'door' | 'trunk') => {
  const found = view().querySelector<HTMLElement>(`section[aria-label="Bilens status"] [data-car-key=${id}]`);
  if (!found) throw new Error(`no ${id} key`);
  return found;
};
// A key as VoiceOver says it: its name, state and action (»Døre: Låst. Lås op.«).
// The key as the eye reads it: the state its glyph shows and its words (»Låst · Lås op«).
const said = (id: 'door' | 'trunk') =>
  `${key(id).getAttribute('data-state') ?? ''} · ${key(id).getAttribute('data-label') ?? ''}`;
const power = () => within(climateCard()).getByRole('switch');
const disabled = (element: HTMLElement) =>
  element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true';

describe('Tesla after an HA restart while the car sleeps (Green, 30 Nov)', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    useVehicleConfirm.setState({pending: null});
    useVehicleChoice.setState({deviceId: null});
  });

  it('shows the last known values with one »Opdateret« line, and every control is usable', async () => {
    mount();
    const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
    expect(within(hero).getByRole('heading', {name: 'Parkeret'})).toBeTruthy();
    expect(hero.textContent).toContain('28');
    expect(hero.textContent).toMatch(/Opdateret (\d\d\.\d\d|for \d+ timer? siden|i går \d\d\.\d\d)/);
    // The keys: the doors' and the trunk's last known state, never the cover's »open« render, never »Ukendt«, and
    // no time of their own (the owner, 2 Dec v3: the corner's one »Opdateret« says how old).
    expect(said('door')).toBe('Låst · Lås op');
    expect(said('trunk')).toBe('Lukket · Åbn bagagerum');
    expect(disabled(key('door'))).toBe(false);
    expect(disabled(key('trunk'))).toBe(false);
    expect(view().textContent).not.toContain('Ukendt');
    expect(view().textContent).not.toMatch(/bagagerum åbent/i);
    // Klima: the switch off and usable; HA not yet knowing the climate after the restart shows none of what depends
    // on it (the owner, 3 Dec: hidden until it is turned on, never greyed).
    const climate = climateCard();
    expect((power() as HTMLInputElement).checked).toBe(false);
    expect(disabled(power())).toBe(false);
    expect(climate.textContent).toContain('Slukket');
    expect(within(climate).queryByRole('button', {name: 'Hæv temperatur'})).toBeNull();
    expect(within(climate).queryAllByRole('radio')).toHaveLength(0);
    expect(climate.textContent).not.toMatch(/Afrim ruder|20,5°/);
    // Nothing was sent by opening the screen.
    expect(fake.calls.filter(call => call.service === 'vehicle_command')).toHaveLength(0);
  });

  it('a climate last on is »Sidst tændt«, never »Tændt«, and shows nothing that depends on it while the car does '
    + 'not report (Green, 3 Dec 08.22)', async () => {
    // Green's recorder after the restart: the climate last on at 22 °C, its entity unknown, the car asleep.
    mount('offline', row => ({...row, connection: {state: 'asleep', since: row.observedAt},
      data: {...row.data, climate: {...row.data.climate, status: 'heat_cool', targetTemperatureC: 22,
        driverSeatHeat: 'low'}}}));
    const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
    expect(hero.textContent).toMatch(/Opdateret (\d\d\.\d\d|for \d+ timer? siden|i går \d\d\.\d\d)/);
    expect(view().textContent).not.toMatch(/Ukendt|Tændt|Klima tændt|Ikke meldt/);
    const climate = climateCard();
    expect(climate.textContent).toContain('Sidst tændt');
    // No second age: the hero's »Opdateret« line has it.
    expect(climate.textContent).not.toMatch(/siden|kl\.|Opdateret/);
    expect((power() as HTMLInputElement).checked).toBe(false);
    expect(disabled(power())).toBe(false);
    expect(within(climate).queryByRole('button', {name: 'Hæv temperatur'})).toBeNull();
    expect(within(climate).queryAllByRole('radio')).toHaveLength(0);
    expect(climate.textContent).not.toMatch(/22°|Afrim ruder/);
    expect(fake.calls.filter(call => call.service === 'vehicle_command')).toHaveLength(0);
  });

  it('a climate reported off is »Slukket«, with nothing that depends on it', async () => {
    mount('offline', row => (({...row, status: 'observed', observedAt: Date.now() / 1000,
      connection: {state: 'online', since: null}})));
    fake.patch(CAR.climate, 'off', {hvac_modes: ['heat_cool', 'off'], min_temp: 15, max_temp: 28, temperature: 20.5});
    const climate = await waitFor(() => climateCard());
    await waitFor(() => {
      expect(climate.textContent).toContain('Slukket');
    });
    expect(within(climate).queryByRole('button', {name: 'Hæv temperatur'})).toBeNull();
    expect(within(climate).queryAllByRole('radio')).toHaveLength(0);
  });

  // The owner's case (Green, 3 Dec 08.22): HA restarted while the car slept; the covers render »open«, the lock is
  // unknown, and the integration says no open car from the recorder (vehicle_control.RECORDED_ALARMS): the row
  // has no lock and no trunk. No amber dot, and the keys say plainly that they are not known.
  it('an asleep car after a restart with the covers »open« and the lock unknown shows no open car', async () => {
    mount('offline', row => {
      const data: Partial<Row['data']> = {...row.data};
      delete data.locked;
      delete data.trunk;
      const fields: Partial<Row['fieldObservedAt']> = {...row.fieldObservedAt};
      delete fields.locked;
      delete fields.trunk;
      return {...row, connection: {state: 'asleep', since: row.observedAt}, data, fieldObservedAt: fields} as Row;
    });
    const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
    expect(view().textContent).not.toMatch(/Ulåst|bagagerum åbent|Åbent/i);
    expect(hero.querySelector('[data-alert]')).toBeNull();
    expect(said('door')).toBe('Ukendt · Lås');
    expect(said('trunk')).toBe('Ikke meldt · Åbn bagagerum');
  });

  // Locking is safe and idempotent: a lock HA does not know still offers »Lås« (the owner, 3 Dec), never »Lås op«;
  // the key keeps the unknown state and no amber dot, and a tap sends lock at once (no confirmation).
  it('a lock state not known still offers »Lås«, and a tap locks', async () => {
    const user = userEvent.setup();
    mount('offline', row => {
      const data: Partial<Row['data']> = {...row.data};
      delete data.locked;
      return {...row, connection: {state: 'asleep', since: row.observedAt}, data} as Row;
    });
    const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
    expect(said('door')).toBe('Ukendt · Lås');
    expect(key('door').getAttribute('data-vehicle-action')).toBe('lock');
    expect(disabled(key('door'))).toBe(false);
    expect(hero.querySelector('[data-alert]')).toBeNull();
    await user.click(key('door'));
    await waitFor(() => {
      const sent = fake.calls.filter(call => call.service === 'vehicle_command');
      expect(sent.map(call => call.data.action)).toEqual(['lock']);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('with HA\'s link to the car lost, an unknown lock offers nothing', async () => {
    mount('unavailable', row => {
      const data: Partial<Row['data']> = {...row.data};
      delete data.locked;
      return {...row, data} as Row;
    });
    await within(view()).findByRole('region', {name: 'Bilens status'});
    expect(disabled(key('door'))).toBe(true);
  });

  it('a keyboard or VoiceOver press on »Lås op« asks first', async () => {
    const user = userEvent.setup();
    mount();
    await within(view()).findByRole('region', {name: 'Bilens status'});
    // A finger holds this key (VehicleHold.test.tsx); a keyboard or VoiceOver presses it and is asked.
    act(() => {
      key('door').focus();
    });
    await user.keyboard('{Enter}');
    await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    const sent = fake.calls.filter(call => call.service === 'vehicle_command');
    expect(sent.map(call => call.data.action)).toEqual(['unlock']);
  });

  it('a climate the car reports on now shows the temperature, the seats and defrost; + sends', async () => {
    const user = userEvent.setup();
    mount('offline', row => (({...row, status: 'observed', observedAt: Date.now() / 1000,
      connection: {state: 'online', since: null}})));
    fake.patch(CAR.climate, 'heat_cool', {hvac_modes: ['heat_cool', 'off'], min_temp: 15, max_temp: 28,
      temperature: 20.5});
    await waitFor(() => {
      expect(climateCard().textContent).toContain('Tændt');
    });
    const climate = climateCard();
    expect(within(climate).getAllByRole('radio').length).toBeGreaterThan(0);
    expect(climate.textContent).toContain('Afrim ruder');
    await user.click(within(climate).getByRole('button', {name: 'Hæv temperatur'}));
    await waitFor(() => {
      const sent = fake.calls.filter(call => call.service === 'vehicle_command');
      expect(sent.map(call => [call.data.action, call.data.args])).toEqual([['temperature', {temperature: 21}]]);
    }, {timeout: 3000});
  });

  it('only HA losing the car (its status sensor unavailable) takes the keys’ actions, over the same values',
    async () => {
      mount('unavailable');
      await within(view()).findByRole('region', {name: 'Bilens status'});
      for (const id of ['door', 'trunk'] as const) {
        expect(disabled(key(id))).toBe(true);
        // The same key over the same state, a solid grey key (never the .4 fade).
        expect(key(id).className).toContain('data-[disabled]:opacity-100');
      }
      expect(said('door')).toBe('Låst · Lås op');
      expect(disabled(power())).toBe(true);
    });

  it('driving (a gear while online): no keys, the foot says why', async () => {
    mount('offline', row => ({...row, status: 'observed', connection: {state: 'online', since: null},
      data: {...row.data, shiftState: 'd'}} as unknown as Row));
    const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
    await waitFor(() => {
      expect(within(hero).getByRole('heading', {name: 'Kører'})).toBeTruthy();
    });
    expect(hero.querySelector('[data-car-key]')).toBeNull();
    expect(within(hero).getByText('Kan ikke betjenes mens bilen kører.')).toBeTruthy();
    expect(hero.textContent).toMatch(/Ikke tilsluttet|km/);
  });
});

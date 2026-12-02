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
const metric = (label: string) => view().querySelector(`[data-metric="${label}"] dd`)?.textContent ?? '';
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
    expect(hero.textContent).toMatch(/Opdateret \d\d\.\d\d/);
    // The foot: the doors' and the trunk's last known state, never the cover's »open« render, never »Ukendt«; each
    // older than the corner's »Opdateret« line carries its own time (Proposal v2).
    expect(metric('adgang')).toMatch(/^Låst · \d\d\.\d\d$/);
    expect(metric('bagagerum')).toMatch(/^Lukket · \d\d\.\d\d$/);
    expect(key('door').textContent).toBe('Lås op');
    expect(key('trunk').textContent).toBe('Åbn bagagerum');
    expect(disabled(key('door'))).toBe(false);
    expect(disabled(key('trunk'))).toBe(false);
    expect(view().textContent).not.toContain('Ukendt');
    expect(view().textContent).not.toContain('Bagagerum åbent');
    // Klima: »Fra«, and (HA not yet knowing the climate after the restart) the last known target 20,5° with −/+,
    // the seats and »Afrim ruder«.
    const climate = climateCard();
    const klima = within(climate).getByRole('radiogroup', {name: 'Til og fra'});
    expect(within(klima).getByRole('radio', {name: 'Fra'}).getAttribute('aria-checked')).toBe('true');
    expect(disabled(within(klima).getByRole('radio', {name: 'Til'}))).toBe(false);
    expect(climate.textContent).toContain('20,5°');
    expect(climate.textContent).not.toContain('—');
    expect(disabled(within(climate).getByRole('button', {name: 'Hæv temperatur'}))).toBe(false);
    expect(disabled(within(climate).getByRole('button', {name: 'Sænk temperatur'}))).toBe(false);
    for (const radio of within(climate).getAllByRole('radio')) expect(disabled(radio)).toBe(false);
    // Nothing was sent by opening the screen.
    expect(fake.calls.filter(call => call.service === 'vehicle_command')).toHaveLength(0);
  });

  it('a climate last on is »Ikke meldt«, never »Tændt«, while the car does not report (Green, 1 Dec 13.10)',
    async () => {
      // Green's recorder after the restart: the climate last on (08.25) at 22 °C, then the car went offline.
      mount('offline', row => ({...row, data: {...row.data, climate: {...row.data.climate, status: 'heat_cool',
        targetTemperatureC: 22, driverSeatHeat: 'low'}}}));
      const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
      expect(hero.textContent).toMatch(/Opdateret \d\d\.\d\d/);
      expect(view().textContent).not.toMatch(/Ukendt|Tændt|Klima tændt/);
      const climate = climateCard();
      expect(climate.textContent).toContain('Ikke meldt');
      const klima = within(climate).getByRole('radiogroup', {name: 'Til og fra'});
      expect(within(klima).getAllByRole('radio').map(radio => radio.getAttribute('aria-checked')))
        .toEqual(['false', 'false']);
      expect(disabled(within(klima).getByRole('radio', {name: 'Til'}))).toBe(false);
      // The stepper keeps the last target.
      expect(climate.textContent).toContain('22°');
      expect(fake.calls.filter(call => call.service === 'vehicle_command')).toHaveLength(0);
    });

  it('a tap sends the command: »Lås op« asks first', async () => {
    const user = userEvent.setup();
    mount();
    await within(view()).findByRole('region', {name: 'Bilens status'});
    await user.click(key('door'));
    await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    const sent = fake.calls.filter(call => call.service === 'vehicle_command');
    expect(sent.map(call => call.data.action)).toEqual(['unlock']);
  });

  it('+ sends the new target from the last known one', async () => {
    const user = userEvent.setup();
    mount();
    await within(view()).findByRole('region', {name: 'Bilens status'});
    await user.click(within(climateCard()).getByRole('button', {name: 'Hæv temperatur'}));
    await waitFor(() => {
      const sent = fake.calls.filter(call => call.service === 'vehicle_command');
      expect(sent.map(call => [call.data.action, call.data.args])).toEqual([['temperature', {temperature: 21}]]);
    }, {timeout: 3000});
  });

  it('only HA losing the car (its status sensor unavailable) greys the controls: solid keys, over the same values',
    async () => {
      mount('unavailable');
      await within(view()).findByRole('region', {name: 'Bilens status'});
      for (const id of ['door', 'trunk'] as const) {
        expect(disabled(key(id))).toBe(true);
        // A solid grey key (never the .4 fade), its words readable.
        expect(key(id).className).toContain('data-[disabled]:bg-pv-surface-2');
      }
      expect(metric('adgang')).toMatch(/^Låst/);
      expect(disabled(within(within(climateCard()).getByRole('radiogroup', {name: 'Til og fra'}))
        .getByRole('radio', {name: 'Til'}))).toBe(true);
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
    expect(metric('adgang')).toMatch(/^Låst/);
  });
});

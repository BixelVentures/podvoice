import {act, render, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {robotVehicleFake} from '../../lib/ha/fixtures/robot-vehicle';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {useVehicleConfirm} from '../../lib/ha/vehicle';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {
  accessShown, awayAt, climateLastKnown, climateNotice, DOOR_WORDS, wishOutcome, eventText, reachable, reportsNow, useVehicleChoice, vehicleHeadline, vehicleStatus,
  vehicleWidgetContent,
} from './Vehicle';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import type {VehicleRow} from '../../lib/ha/vehicle';

let fake: FakeHass;

function mount(setup?: (fake: FakeHass) => void) {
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
  setup?.(fake);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  const result = render(
    <Providers>
      <Shell />
    </Providers>,
  );
  act(() => {
    useNav.getState().push('vehicle');
  });
  return result;
}

const view = () => document.getElementById('vehicle-view') ?? document.body;
const hero = () => within(view()).findByRole('region', {name: 'Bilens status'});

describe('Tesla on HA: the hero, history and several cars', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    useVehicleConfirm.setState({pending: null});
    useVehicleChoice.setState({deviceId: null});
  });

  it('a car not reported for a while says when on the Hjem widget, in K-Fresh’s words (G7 #8)', async () => {
    mount(fake => {
      fake.patch('sensor.model_y_fleet_status', 'stale');
    });
    act(() => {
      useNav.getState().back();
    });
    await waitFor(() => {
      expect(document.querySelector('[data-kind=tesla]')?.textContent).toMatch(/Opdateret \d\d\.\d\d/);
    });
    expect(document.querySelector('[data-kind=tesla]')?.textContent).not.toMatch(/Ikke opdateret/);
  });

  it('an offline car is »Ikke forbundet« over its last known values: one age, no live climate, controls off',
    async () => {
    mount(fake => {
      fake.patch('sensor.model_y_fleet_status', 'offline');
      fake.patch('climate.model_y_climate', 'heat_cool');
      // Tesla Fleet's null-rendered rear cover: no fact, so never »Bagagerum åbent«.
      fake.patch('cover.model_y_trunk', 'open');
    });
    const section = await hero();
    await waitFor(() => {
      expect(within(section).getByRole('heading', {name: 'Ikke forbundet'})).toBeTruthy();
    });
    expect(section.textContent).toMatch(/Opdateret (i går )?\d\d\.\d\d/);
    expect(section.textContent).toContain('71');
    expect(view().textContent).not.toContain('Bagagerum åbent');
    expect(within(view()).getByRole('button', {name: /^Bagagerum: Ukendt/})).toBeTruthy();
    const climate = within(view()).getByRole('region', {name: 'Klima'});
    expect(climate.textContent).toMatch(/Sidst: tændt (i går )?kl\. \d\d\.\d\d/);
    expect(climate.textContent).not.toContain('Tændt ·');
    const toggle = within(view()).getByRole<HTMLInputElement>('switch', {name: 'Klima'});
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(within(view()).getByRole('button', {name: /^Døre: Låst/}).hasAttribute('disabled')).toBe(true);
    expect(section.getAttribute('data-car-tone')).toBe('unknown');
  });

  it('draws the dot car filled to the battery level, in the parked tone, with the model', async () => {
    mount();
    const section = await hero();
    expect(section.getAttribute('data-car-tone')).toBe('parked');
    expect(section.getAttribute('data-car-level')).toBe('0.71');
    expect(section.querySelectorAll('svg circle').length).toBeGreaterThan(100);
    // Not charging: nothing flows.
    expect(section.querySelectorAll('.animate-pv-flow')).toHaveLength(0);
    expect(within(section).getByText('Model Y')).toBeTruthy();
  });

  it('the tone follows the car: climate on shows the warm cabin; charging flows only then', async () => {
    mount(hass => {
      hass.patch('climate.model_y_climate', 'heat_cool');
    });
    await waitFor(async () => {
      expect((await hero()).getAttribute('data-car-tone')).toBe('climate');
    });
    expect((await hero()).querySelectorAll('.animate-pv-warm').length).toBeGreaterThan(0);
    act(() => {
      fake.patch('climate.model_y_climate', 'off');
      fake.patch('sensor.model_y_charging', 'charging');
    });
    await waitFor(async () => {
      expect((await hero()).getAttribute('data-car-tone')).toBe('charging');
    });
    const section = await hero();
    expect(section.querySelectorAll('.animate-pv-flow').length).toBeGreaterThan(0);
    expect(section.querySelectorAll('.animate-pv-warm')).toHaveLength(0);
    expect(within(section).getByRole('heading', {name: 'Lader'})).toBeTruthy();
    expect(within(section).getByText('11 kW')).toBeTruthy();
  });

  it('with two cars a segmented choice shows the chosen one', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).secondCar = true;
    });
    const choice = await within(view()).findByRole('radiogroup', {name: 'Tesla'});
    // Sorted by name as the integration does: Model 3 first.
    expect(within(choice).getByRole('radio', {name: 'Model 3'}).getAttribute('aria-checked')).toBe('true');
    expect((await hero()).getAttribute('data-car-tone')).toBe('charging');
    expect(within(await hero()).getByRole('heading', {name: 'Lader'})).toBeTruthy();
    expect(within(await hero()).getByText('11 kW')).toBeTruthy();
    await user.click(within(choice).getByRole('radio', {name: 'Model Y'}));
    await waitFor(async () => {
      expect((await hero()).getAttribute('data-car-tone')).toBe('parked');
    });
  });

  it('with one car there is no choice', async () => {
    mount();
    await hero();
    expect(within(view()).queryByRole('radiogroup', {name: 'Tesla'})).toBeNull();
  });

  it('Seneste hændelser lists the car’s recorded changes in the old words, newest first', async () => {
    const at = Date.now() / 1000;
    mount(hass => {
      robotVehicleFake(hass).history = [
        {at: at - 3600, field: 'locked', value: 'unlocked'},
        {at: at - 1800, field: 'locked', value: 'locked'},
        {at: at - 600, field: 'charging', value: 'charging'},
        {at: at - 300, field: 'charging', value: 'disconnected'},
      ];
    });
    const history = await within(view()).findByRole('region', {name: 'Seneste hændelser'});
    expect([...history.querySelectorAll('.font-bold')].map(item => item.textContent)).toEqual([
      'Lader',
      'Låst',
      'Ulåst',
    ]);
  });

  it('an empty history says so; without HA’s recorder the section is not shown', async () => {
    const first = mount();
    const history = await within(view()).findByRole('region', {name: 'Seneste hændelser'});
    expect(within(history).getByText('Ingen hændelser at vise endnu.')).toBeTruthy();
    first.unmount();
    mount(hass => {
      robotVehicleFake(hass).history = null;
    });
    await hero();
    await waitFor(() => {
      expect(fake.calls.some(call => call.service === 'vehicle_history')).toBe(true);
    });
    expect(within(view()).queryByRole('region', {name: 'Seneste hændelser'})).toBeNull();
  });
});

describe('the rules the screen shows', () => {
  it('the status is the Tesla app’s headline, with Tesla’s own sleep beside it; never the lock', () => {
    const car = {
      deviceId: 'car',
      name: 'Model Y',
      status: 'observed' as const,
      entities: {},
      controls: [],
      fieldObservedAt: {},
      data: {locked: true},
    };
    const since = new Date(2026, 10, 23, 9, 44).getTime() / 1000;
    const now = new Date(2026, 10, 23, 12, 0).getTime();
    expect(vehicleStatus({...car, connection: {state: 'online'}}, {now})).toBe('Parkeret');
    expect(vehicleStatus({...car, connection: {state: 'offline'}}, {now})).toBe('Ikke forbundet');
    expect(vehicleStatus({...car, connection: {state: 'asleep', since}}, {now})).toBe(
      'Parkeret · I dvale siden 09.44');
    expect(vehicleStatus({...car, connection: {state: 'asleep', since}}, {now, short: true})).toBe(
      'Parkeret · I dvale');
    expect(vehicleStatus({...car, data: {locked: true, charging: {status: 'stopped'}}}, {now})).toBe('Tilsluttet');
    expect(eventText('trunk', 'open')).toBe('Bagagerum · Åbent');
    expect(eventText('charging', 'disconnected')).toBe('');
  });
});

// The Hjem widget in each W-tesla state, in canvas copy, and the amber dot only beside the words that explain it.
describe('the Tesla widget on Hjem', () => {
  // 12.00 in Copenhagen, whatever the machine's own zone (K-Fresh speaks Copenhagen time).
  const now = Date.parse('2026-11-23T12:00:00+01:00');
  const base: VehicleRow = {deviceId: 'car', name: 'Model Y', status: 'observed', entities: {}, controls: [],
    fieldObservedAt: {}, observedAt: now / 1000, connection: {state: 'online'},
    data: {locked: true, batteryPercent: 81}};
  const widget = (patch: Partial<VehicleRow>, connected = true) => vehicleWidgetContent({...base, ...patch}, connected,
    now);

  it('a car with no known value at all is »Ikke forbundet« · »Kræver tilslutning« with no dot (W-tesla-ikkeforbundet)', () => {
    const noData: VehicleRow = {...base};
    delete noData.data;
    const cars: VehicleRow[] = [
      {...base, status: 'unavailable'},
      noData,
      // On Green: no battery, no lock, no charge, but the trunk open: was »Status ukend…« and a lone amber dot.
      {...base, data: {trunk: 'open'}},
    ];
    for (const car of cars) {
      expect(vehicleWidgetContent(car, true, now)).toEqual({state: 'ikkeforbundet', prim: 'Ikke forbundet', ctx: 'Kræver tilslutning',
        level: 0, open: false});
    }
  });

  it('data that is not current is sidstkendt: the battery, what is open with the dot, else how old', () => {
    const at = (now - 3 * 3_600_000) / 1000;
    const stale = {status: 'stale' as const, observedAt: at};
    expect(widget({...stale, data: {locked: false, trunk: 'open', batteryPercent: 81}})).toMatchObject({
      state: 'sidstkendt', prim: '81 %', ctx: 'Ulåst', open: true});
    expect(widget(stale)).toMatchObject({state: 'sidstkendt', prim: '81 %', ctx: 'Opdateret 09.00', open: false});
    // An offline car with known values is sidstkendt: its last battery, and that it is not connected.
    expect(widget({connection: {state: 'offline'}})).toMatchObject({state: 'sidstkendt', prim: '81 %',
      ctx: 'Ikke forbundet'});
    // After an HA restart while the car sleeps: the recorder's last known values, marked stale with their time.
    expect(widget({status: 'stale', observedAt: (now - 5 * 3_600_000) / 1000,
      connection: {state: 'asleep', since: (now - 5 * 3_600_000) / 1000},
      data: {batteryPercent: 37, locked: true, climate: {status: 'off'}}})).toMatchObject({state: 'sidstkendt',
      prim: '37 %', ctx: 'Opdateret 07.00', open: false});
    // HA's link lost: the last known values, under them the status.
    expect(widget({}, false)).toMatchObject({state: 'sidstkendt', prim: '81 %', ctx: 'Parkeret', open: false});
  });

  it('live states: the battery and the car’s own status; an open trunk is said beside the dot', () => {
    expect(widget({})).toMatchObject({state: 'laast', prim: '81 %', ctx: 'Parkeret', open: false});
    expect(widget({data: {locked: true, batteryPercent: 81, charging: {status: 'charging'}}})).toMatchObject({
      state: 'lader', ctx: 'Lader'});
    expect(widget({data: {locked: true, batteryPercent: 81, climate: {status: 'heat_cool'}}})).toMatchObject({
      state: 'klima', ctx: 'Parkeret'});
    expect(widget({data: {locked: true, trunk: 'open', batteryPercent: 81}})).toMatchObject({
      ctx: 'Bagagerum åbent', open: true});
  });

  it('without a battery level the status leads, and a dot comes only with words', () => {
    expect(widget({data: {locked: false}})).toMatchObject({prim: 'Parkeret', ctx: 'Ulåst', open: true});
    expect(widget({data: {locked: true, trunk: 'open'}})).toMatchObject({prim: 'Parkeret', ctx: 'Bagagerum åbent',
      open: true});
  });

  it('the headline follows the Tesla app: Kører, Lader, Tilsluttet, Parkeret, Ikke forbundet', () => {
    const data = {locked: true, batteryPercent: 72};
    const car = (patch: Partial<VehicleRow>) => ({...base, ...patch});
    expect(vehicleHeadline(car({data: {...data, shiftState: 'd', charging: {status: 'disconnected'}}}))).toBe('Kører');
    expect(vehicleHeadline(car({data: {...data, shiftState: 'r'}}))).toBe('Kører');
    // A gear from a car that is not online is no drive.
    expect(vehicleHeadline(car({connection: {state: 'asleep'}, data: {...data, shiftState: 'd'}}))).toBe('Parkeret');
    expect(vehicleHeadline(car({data: {...data, shiftState: 'p', charging: {status: 'charging'}}}))).toBe('Lader');
    expect(vehicleHeadline(car({data: {...data, charging: {status: 'complete'}}}))).toBe('Tilsluttet');
    // The cable out is never the headline (at most the hero's eyebrow).
    expect(vehicleHeadline(car({data: {...data, charging: {status: 'disconnected'}}}))).toBe('Parkeret');
    expect(vehicleHeadline(car({connection: {state: 'asleep'}, data}))).toBe('Parkeret');
    // Without the gear role everything else still works.
    expect(vehicleHeadline(car({data}))).toBe('Parkeret');
    expect(vehicleHeadline(car({connection: {state: 'offline'}, data: {...data, charging: {status: 'charging'}}})))
      .toBe('Ikke forbundet');
    // Charging, the widget's ctx says so beside the battery.
    expect(widget({data: {...data, charging: {status: 'charging'}}})).toMatchObject({prim: '72 %', ctx: 'Lader'});
  });

  it('an offline car is last known: one age, and its climate never as on (Green, 29 Nov)', () => {
    const since = (now - 11 * 3_600_000) / 1000;
    const climateAt = Date.parse('2026-11-22T18:40:00+01:00') / 1000;
    const offline: VehicleRow = {...base, status: 'stale', observedAt: since,
      connection: {state: 'offline', since}, fieldObservedAt: {'climate.status': climateAt, locked: since},
      data: {locked: true, batteryPercent: 72, charging: {status: 'disconnected'},
        climate: {status: 'heat_cool', temperatureC: 22}}};
    expect(awayAt(offline, now)).toBe(since);
    expect(climateLastKnown(offline, true, now)).toBe('Sidst: tændt i går kl. 18.40');
    expect(climateLastKnown({...offline, fieldObservedAt: {}}, true, now)).toBe('Sidst: tændt kl. 01.00');
    expect(reportsNow(offline, true)).toBe(false);
    expect(reachable(offline, true)).toBe(false);
    // An asleep car is last known too (its climate is not live), but an explicit tap may wake it.
    const asleep: VehicleRow = {...offline, status: 'observed', connection: {state: 'asleep', since}};
    expect(climateLastKnown(asleep, true, now)).toMatch(/^Sidst: tændt/);
    expect(climateLastKnown({...asleep, data: {climate: {status: 'off'}}}, true, now)).toBe('');
    expect(reachable(asleep, true)).toBe(true);
    // Online it is live: no »Sidst«.
    const online: VehicleRow = {...offline, status: 'observed', connection: {state: 'online'}};
    expect(climateLastKnown(online, true, now)).toBe('');
    expect(widget(offline)).toMatchObject({state: 'sidstkendt', prim: '72 %', ctx: 'Ikke forbundet', open: false});
  });
});

describe('what the car did not do (the old Bil screen’s vehicleNotDone)', () => {
  const car: VehicleRow = {deviceId: 'car', name: 'Model Y', status: 'observed', entities: {locked: 'lock.y'},
    controls: [], fieldObservedAt: {}, connection: {state: 'online'}, data: {locked: true}};
  const answeredAt = Date.parse('2026-11-29T12:00:00Z');
  const wish = (phase: Wish['phase']): Wish => ({key: 'vehicle:car:lock', entityId: 'lock.y', phase, seq: 1,
    reason: 'timeout', answeredAt, sentAt: answeredAt, value: {action: 'lock', args: {}}});
  const lock = (state: string, at: number): HassEntityState => ({entity_id: 'lock.y', state, attributes: {},
    last_changed: new Date(at).toISOString(), last_updated: new Date(at).toISOString()});

  it('a refusal is »did not«; a timeout is unknown unless a fresh observation contradicts it', () => {
    expect(wishOutcome(wish('rejected'), null, car, true)).toBe('notDone');
    // No new observation since HA answered: unknown.
    expect(wishOutcome(wish('unknown'), lock('unlocked', answeredAt - 5000), car, true)).toBe('unknown');
    // The car reported its lock anew after the answer, still unlocked: it did not lock.
    expect(wishOutcome(wish('unknown'), lock('unlocked', answeredAt + 5000), car, true)).toBe('notDone');
    // Not while the car is asleep or HA is away: then it is unknown.
    expect(wishOutcome(wish('unknown'), lock('unlocked', answeredAt + 5000),
      {...car, connection: {state: 'asleep'}}, true)).toBe('unknown');
    expect(wishOutcome(wish('unknown'), lock('unlocked', answeredAt + 5000), car, false)).toBe('unknown');
    expect(wishOutcome(undefined, null, car, true)).toBeNull();
  });

  it('the tile says the outcome honestly', () => {
    const shown = (outcome: 'notDone' | 'unknown') => accessShown({observed: true, wish: wish('unknown'), outcome,
      done: false, offer: 'Lås', age: '', words: DOOR_WORDS}).detail;
    expect(shown('unknown')).toBe('Udfald ukendt · kontrollér bilen');
    expect(shown('notDone')).toBe('Bilen låste ikke');
  });

  it('Klima: the old texts, the battery beside a refusal, and the ✓ confirmation', () => {
    const climate: Wish = {...wish('rejected'), key: 'vehicle:car:climate', reason: 'rejected',
      value: {action: 'climateOn', args: {}}};
    expect(climateNotice({wish: climate, outcome: 'notDone', done: null, battery: 12})?.title)
      .toBe('Bilen tændte ikke klimaet · batteri 12 %');
    expect(climateNotice({wish: {...climate, value: {action: 'temperature', args: {temperature: 21}}},
      outcome: 'notDone', done: null, battery: null})?.title).toBe('Bilen ændrede ikke temperaturen');
    expect(climateNotice({wish: undefined, outcome: null, done: {action: 'temperature', args: {temperature: 21.5}},
      battery: null})).toMatchObject({level: 'ok', title: 'Måltemperaturen er 21,5 °C.'});
  });
});

import {act, render, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';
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
  awayAt, carState, chargeLine, climateNotice, climateWords, eventText, reachable, reportsNow,
  useVehicleChoice, vehicleFresh, vehicleHeadline, vehicleStatus, vehicleWidgetContent, wishOutcome,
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

  it.each([
    ['12:00', 'Opdateret 10.00'],
    ['00:00', 'Opdateret i går 22.00'],
  ] as const)('a car not reported for two hours: K-Fresh on Hjem at %s (G7 #8)', async (time, expected) => {
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(new Date(`2026-12-17T${time}:00+01:00`));
    mount(fake => {
      fake.patch('sensor.model_y_fleet_status', 'stale');
    });
    act(() => {
      useNav.getState().back();
    });
    await waitFor(() => {
      expect(document.querySelector('[data-kind=tesla]')?.textContent).toContain(expected);
    });
    expect(document.querySelector('[data-kind=tesla]')?.textContent).not.toMatch(/Ikke opdateret/);
  });

  it('a car unreachable for long is »Offline« over its last known values: one age, no live climate, controls on',
    async () => {
    mount(fake => {
      fake.patch('sensor.model_y_fleet_status', 'offline');
      fake.patch('climate.model_y_climate', 'heat_cool');
      // Tesla Fleet's null-rendered rear cover: no fact, so never »Bagagerum åbent«.
      fake.patch('cover.model_y_trunk', 'open');
    });
    const section = await hero();
    await waitFor(() => {
      expect(within(section).getByRole('heading', {name: 'Offline'})).toBeTruthy();
    });
    // The age in hours (the owner, 2 Dec v4), or the day before's time.
    expect(section.textContent).toMatch(/Opdateret (for \d+ timer siden|i går \d\d\.\d\d)/);
    expect(section.textContent).toContain('71');
    expect(view().textContent).not.toMatch(/bagagerum åbent/i);
    expect(section.querySelector('[data-car-key=trunk]')?.getAttribute('data-state')).toBe('Ikke meldt');
    expect(section.querySelector('[data-car-key=trunk]')?.getAttribute('data-label')).toBe('Åbn bagagerum');
    const climate = within(view()).getByRole('region', {name: 'Klima'});
    // The climate in the app's plain words, no time (the hero's one »Opdateret« line has it): a climate seen on
    // by a car that does not report now is not said as on: »Sidst tændt«, the switch off, nothing depending on it.
    expect(climate.textContent).toContain('Sidst tændt');
    expect(climate.textContent).not.toMatch(/kl\.|Tændt/);
    expect(within(climate).queryAllByRole('radio')).toHaveLength(0);
    const power = within(climate).getByRole('switch');
    expect((power as HTMLInputElement).checked).toBe(false);
    // A tap may still wake it, as in the Tesla app; only a lost link greys them (the owner's rules, 30 Nov).
    expect(power.hasAttribute('disabled')).toBe(false);
    for (const key of section.querySelectorAll('[data-car-key]')) expect(key.hasAttribute('disabled')).toBe(false);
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
    // Charging is a status under the title, never the title (the owner, 2 Dec v3): the car itself is parked.
    expect(within(section).getByRole('heading', {name: 'Parkeret'})).toBeTruthy();
    expect([...section.querySelectorAll('[data-hero-sub]')].map(line => line.textContent)).toEqual([
      expect.stringMatching(/^Lader · 11 kW · færdig \d\d\.\d\d · 320 km$/)]);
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
    expect(within(await hero()).getByRole('heading', {name: 'Parkeret'})).toBeTruthy();
    expect(within(await hero()).getByText('Lader · 11 kW · 210 km')).toBeTruthy();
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

  it('an empty history is not shown (only with events); without HA’s recorder neither', async () => {
    const first = mount();
    await hero();
    await waitFor(() => {
      expect(fake.calls.some(call => call.service === 'vehicle_history')).toBe(true);
    });
    expect(within(view()).queryByRole('region', {name: 'Seneste hændelser'})).toBeNull();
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
    // Away for a short while: the last known state (the hero's »Opdateret« line has the age); long: »Offline«.
    expect(vehicleStatus({...car, connection: {state: 'offline', since: now / 1000 - 600}}, {now})).toBe('Parkeret');
    expect(vehicleStatus({...car, connection: {state: 'offline', since: now / 1000 - 7 * 3600}}, {now})).toBe(
      'Offline');
    expect(vehicleStatus({...car, connection: {state: 'asleep', since}}, {now})).toBe('Sover');
    expect(vehicleStatus({...car, data: {locked: true, charging: {status: 'stopped'}}}, {now})).toBe('Tilsluttet');
    expect(vehicleStatus({...car, data: {locked: true, charging: {status: 'complete'}}}, {now})).toBe('Opladet');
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
    // An offline car with known values is sidstkendt: its last battery and its last known state (»Offline« only
    // once it has been unreachable for long).
    expect(widget({connection: {state: 'offline'}})).toMatchObject({state: 'sidstkendt', prim: '81 %',
      ctx: 'Parkeret'});
    expect(widget({connection: {state: 'offline', since: (now - 7 * 3_600_000) / 1000}})).toMatchObject({
      state: 'sidstkendt', prim: '81 %', ctx: 'Offline'});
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
      state: 'klima', ctx: 'Klima tændt'});
    expect(widget({data: {locked: true, trunk: 'open', batteryPercent: 81}})).toMatchObject({
      ctx: 'Bagagerum åbent', open: true});
  });

  it('without a battery level the status leads, and a dot comes only with words', () => {
    expect(widget({data: {locked: false}})).toMatchObject({prim: 'Parkeret', ctx: 'Ulåst', open: true});
    expect(widget({data: {locked: true, trunk: 'open'}})).toMatchObject({prim: 'Parkeret', ctx: 'Bagagerum åbent',
      open: true});
  });

  it('the headline follows the Tesla app: Kører, Lader, Tilsluttet, Opladet, Klima tændt, Sover, Parkeret, Offline',
    () => {
    const data = {locked: true, batteryPercent: 72};
    const car = (patch: Partial<VehicleRow>) => ({...base, ...patch});
    expect(vehicleHeadline(car({data: {...data, shiftState: 'd', charging: {status: 'disconnected'}}}))).toBe('Kører');
    expect(vehicleHeadline(car({data: {...data, shiftState: 'r'}}))).toBe('Kører');
    // A gear from a car that is not online is no drive.
    expect(vehicleHeadline(car({connection: {state: 'asleep'}, data: {...data, shiftState: 'd'}}))).toBe('Sover');
    expect(vehicleHeadline(car({data: {...data, shiftState: 'p', charging: {status: 'charging'}}}))).toBe('Lader');
    expect(vehicleHeadline(car({data: {...data, charging: {status: 'complete'}}}))).toBe('Opladet');
    // The cable out is never the headline (at most the hero's eyebrow).
    expect(vehicleHeadline(car({data: {...data, charging: {status: 'disconnected'}}}))).toBe('Parkeret');
    expect(vehicleHeadline(car({connection: {state: 'asleep'}, data}))).toBe('Sover');
    expect(vehicleHeadline(car({data: {...data, climate: {status: 'heat_cool'}}}))).toBe('Klima tændt');
    // Without the gear role everything else still works.
    expect(vehicleHeadline(car({data}))).toBe('Parkeret');
    // Connectivity is never the headline: offline a short while, the last known state; long, »Offline«.
    expect(vehicleHeadline(car({connection: {state: 'offline'}, data: {...data, charging: {status: 'charging'}}}),
      now)).toBe('Lader');
    expect(vehicleHeadline(car({connection: {state: 'offline', since: (now - 7 * 3_600_000) / 1000}, data}), now))
      .toBe('Offline');
    // The Tesla screen's title is the car's own state: charging is its status line, never the title (owner, v3).
    expect(carState(car({data: {...data, charging: {status: 'charging'}}}))).toBe('Parkeret');
    expect(carState(car({connection: {state: 'asleep'}, data: {...data, charging: {status: 'stopped'}}})))
      .toBe('Sover');
    expect(carState(car({data: {...data, charging: {status: 'charging'}, climate: {status: 'heat_cool'}}})))
      .toBe('Klima tændt');
    expect(carState(car({data: {...data, shiftState: 'd', charging: {status: 'charging'}}}))).toBe('Kører');
    // Charging, the widget's ctx says so beside the battery.
    expect(widget({data: {...data, charging: {status: 'charging'}}})).toMatchObject({prim: '72 %', ctx: 'Lader'});
  });

  it('an old read keeps the last known state as the headline; the age is the hero’s one line', () => {
    const at = Date.parse('2026-11-23T08:10:00+01:00') / 1000;
    const stale: VehicleRow = {...base, status: 'stale', observedAt: at, connection: {state: 'asleep', since: at},
      fieldObservedAt: {'charging.status': at}, data: {locked: true, charging: {status: 'stopped'}}};
    expect(vehicleHeadline(stale, now)).toBe('Tilsluttet');
    // The age in hours from an hour on (the owner, 2 Dec v4); under an hour its time; another day as K-Fresh.
    expect(vehicleFresh(stale, true, now)).toBe('Opdateret for 3 timer siden');
    expect(vehicleFresh({...stale, observedAt: now / 1000 - 40 * 60, fieldObservedAt: {}}, true, now))
      .toMatch(/^Opdateret \d\d\.\d\d$/);
    expect(vehicleFresh({...stale, observedAt: now / 1000 - 70 * 60, fieldObservedAt: {}}, true, now))
      .toBe('Opdateret for 1 time siden');
    expect(vehicleFresh({...stale, observedAt: now / 1000 - 30 * 3600, fieldObservedAt: {}}, true, now))
      .toMatch(/^Opdateret i går \d\d\.\d\d$/);
    // The charge is as old as the car's own charge report, whatever else it has said since (owner, 23 Dec).
    expect(vehicleFresh({...base, observedAt: now / 1000 - 60, fieldObservedAt: {'charging.status': now / 1000 - 540,
      'climate.status': now / 1000 - 60}}, true, now)).toMatch(/^Opdateret \d\d\.\d\d$/);
    // A car reporting now carries no age line (K-Fresh: only after 30 minutes).
    expect(vehicleFresh({...base, observedAt: now / 1000 - 60}, true, now)).toBeNull();
  });

  it('an offline car is last known: one age, and its climate never as on (Green, 29 Nov)', () => {
    const since = (now - 11 * 3_600_000) / 1000;
    const offline: VehicleRow = {...base, status: 'stale', observedAt: since,
      connection: {state: 'offline', since}, fieldObservedAt: {locked: since},
      data: {locked: true, batteryPercent: 72, charging: {status: 'disconnected'},
        climate: {status: 'heat_cool', temperatureC: 22, targetTemperatureC: 21}}};
    expect(awayAt(offline, now)).toBe(since);
    expect(climateWords(offline, true)).toBe('Sidst tændt');
    expect(climateWords({...offline, data: {climate: {status: 'off'}}}, true)).toBe('Slukket');
    expect(climateWords({...offline, data: {locked: true}}, true)).toBe('Ukendt');
    expect(vehicleFresh(offline, true, now)).toBe('Opdateret for 11 timer siden');
    expect(reportsNow(offline, true)).toBe(false);
    expect(reachable(offline, true)).toBe(true);
    expect(reachable({...offline, connection: {state: 'unavailable', since: null}}, true)).toBe(false);
    expect(reachable(offline, false)).toBe(false);
    // An asleep car is last known too (its climate is not live), but an explicit tap may wake it.
    const asleep: VehicleRow = {...offline, status: 'observed', connection: {state: 'asleep', since}};
    expect(climateWords(asleep, true)).toBe('Sidst tændt');
    expect(reachable(asleep, true)).toBe(true);
    // Online it is live, in the app's words: no time.
    const online: VehicleRow = {...offline, status: 'observed', connection: {state: 'online'}};
    expect(climateWords(online, true)).toBe('Tændt · 21 °C');
    expect(widget(offline)).toMatchObject({state: 'sidstkendt', prim: '72 %', ctx: 'Offline', open: false});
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

  it('the hero\'s status line is the charge and the range (the keys carry the access); no time', () => {
    const now = Date.parse('2026-11-29T12:00:00Z');
    const sleeping: VehicleRow = {...car, status: 'stale', observedAt: now / 1000 - 3600,
      connection: {state: 'asleep'}, entities: {locked: 'lock.y', trunk: 'cover.y'},
      fieldObservedAt: {locked: now / 1000 - 3 * 3600}, data: {locked: true, rangeKm: 320.4}};
    // The lock and the trunk are their keys', never said twice; no value carries a time of its own.
    expect(chargeLine(sleeping)).toBe('320 km rækkevidde');
    const withTrunk = (data: VehicleRow['data']): VehicleRow => ({...sleeping, data});
    // The integration's charge states (vehicle_snapshot.py), never the cabin.
    const charge = (charging: NonNullable<VehicleRow['data']>['charging']) =>
      chargeLine(withTrunk({rangeKm: 320.4, charging, climate: {temperatureC: 9.5}}));
    const ends = new Date(now + 2 * 3_600_000);
    expect(charge({status: 'charging', powerKw: 11, endsAt: ends.getTime() / 1000})).toBe(
      `Lader · 11 kW · færdig ${ends.toLocaleTimeString('da-DK', {hour: '2-digit', minute: '2-digit'})} · 320 km`);
    expect(charge({status: 'starting'})).toBe('Starter opladning · 320 km');
    expect(charge({status: 'stopped'})).toBe('Tilsluttet · lader ikke · 320 km');
    expect(charge({status: 'complete'})).toBe('Opladet · 320 km');
    expect(charge({status: 'disconnected'})).toBe('Ikke tilsluttet · 320 km');
    expect(charge(undefined)).toBe('320 km rækkevidde');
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

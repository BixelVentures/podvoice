import {act, render, screen, waitFor, within} from '@testing-library/react';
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
import {confirmContent, PRIOR_TEXT, TEMPERATURE_SETTLE_MS, VehicleTile} from './Vehicle';
import type {PendingConfirmation, VehicleAction, VehicleArgs} from '../../lib/ha/vehicle';

let fake: FakeHass;

function mount(setup?: (fake: FakeHass) => void, extra?: React.ReactNode) {
  // Only this test's fake feeds the transport (an earlier test's fake may still publish late effects).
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
      {extra}
    </Providers>,
  );
  act(() => {
    useNav.getState().push('vehicle');
  });
  return result;
}

const view = () => document.getElementById('vehicle-view') ?? document.body;
const commandCalls = () => fake.calls.filter(call => call.service === 'vehicle_command');

describe('Bil on HA', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    useVehicleConfirm.setState({pending: null});
  });

  it('shows what the car reported: the state as the title, range, battery, Adgang and Klima', async () => {
    mount();
    const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
    // The Tesla app's word for an asleep car; the eyebrow is the model in every state (the owner's ruling, 30 Nov).
    expect(within(hero).getByRole('heading', {name: 'Sover'})).toBeTruthy();
    expect(within(hero).getByText('Model Y')).toBeTruthy();
    expect(within(hero).queryByText('Ikke tilsluttet')).toBeNull();
    // The range and the cabin under the car.
    expect(within(hero).getByText('320 km rækkevidde · kabine 9,5°')).toBeTruthy();
    expect(hero.textContent).toContain('71 %');
    // Parked: the metrics are the access and the climate, never a 0 kW charge.
    expect(within(hero).getByText('adgang')).toBeTruthy();
    expect(hero.textContent).not.toContain('kW');
    expect(within(view()).getByRole('button', {name: 'Døre: Låst. Lås op.'})).toBeTruthy();
    expect(within(view()).getByRole('button', {name: 'Bagagerum: Lukket. Åbn.'})).toBeTruthy();
    expect(within(view()).getByRole<HTMLInputElement>('switch', {name: 'Klima'}).checked).toBe(false);
  });

  it('Lås op asks first: the question, one short line and a red »Lås op«, then sends once with the token',
    async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await within(view()).findByRole('button', {name: /^Døre: Låst/}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    // The owner, 2 Dec: far too much text. The question, one line, the action; the key in the kit's warning colour.
    expect(dialog.querySelector('p')?.textContent).toBe('Den låses ikke automatisk igen herfra.');
    expect(dialog.textContent).not.toMatch(/vække|Tidligere|Handlingen/);
    expect(within(dialog).getByRole('button', {name: 'Lås op'}).className).toContain('text-pv-danger');
    // Only the integration's prepare step so far: nothing reached the car.
    expect(commandCalls()).toHaveLength(1);
    expect(commandCalls()[0]?.data.confirmation).toBeUndefined();
    expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
    // The car answers when the test says so: the surface's busy state is seen before HA's next state.
    fake.mode = 'silent';
    await user.click(within(dialog).getByRole('button', {name: 'Lås op'}));
    expect(commandCalls()).toHaveLength(2);
    expect(commandCalls()[1]?.data).toMatchObject({action: 'unlock', confirmation: '1'.padStart(32, '0'),
      acknowledge_prior_unresolved: false});
    // The feedback is in the surface itself: a spinner while it waits, then ✓ »Ulåst · Bekræftet af bilen«.
    const busy = within(view()).getByRole('button', {name: /^Døre: Låser op…\. (Sender til|Venter på) bilen\.$/});
    expect(busy.querySelector('[data-spinner]')).toBeTruthy();
    act(() => {
      fake.patch('lock.model_y_lock', 'unlocked');
    });
    // Answered, the dialog leaves nothing inert behind (the answer card's hidden parts are inert by design).
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    // Hidden stack screens are inert (G7 #19); nothing else is.
    expect([...document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center]))')]).toEqual([]);
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('unlocked');
    });
    expect(await within(view()).findByRole('button', {name: 'Døre: Ulåst. Bekræftet af bilen.'})).toBeTruthy();
    expect(commandCalls()).toHaveLength(2);
  });

  it('cancel sends nothing to the car', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await within(view()).findByRole('button', {name: /^Døre: Låst/}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    await user.click(within(dialog).getByRole('button', {name: 'Annuller'}));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(commandCalls()).toHaveLength(1);
    expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
  });

  it('locking needs no confirmation (the owner’s rule); after an unresolved unlock the integration asks', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('lock.model_y_lock', 'unlocked');
    });
    await user.click(await within(view()).findByRole('button', {name: 'Døre: Ulåst. Lås.'}));
    // Sent at once, once: no dialog.
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(commandCalls()).toHaveLength(1);
    expect(commandCalls()[0]?.data).toMatchObject({action: 'lock'});
    expect(commandCalls()[0]?.data.confirmation).toBeUndefined();
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
    });
    expect(await within(view()).findByRole('button', {name: 'Døre: Låst. Bekræftet af bilen.'})).toBeTruthy();
    // Now unlock (confirmed) and lock again: the earlier unlock is unresolved, so lock needs the override.
    await user.click(await within(view()).findByRole('button', {name: /^Døre: Låst/}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('unlocked');
    });
    await user.click(await within(view()).findByRole('button', {name: /^Døre: Ulåst/}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Lås bilen?'});
    // Locking asks only for the earlier unconfirmed request: that is its one line; the key is not red.
    expect(dialog.querySelector('p')?.textContent).toBe(PRIOR_TEXT);
    expect(within(dialog).getByRole('button', {name: 'Lås bilen'}).className).not.toContain('text-pv-danger');
    await user.click(within(dialog).getByRole('button', {name: 'Lås bilen'}));
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'lock', acknowledge_prior_unresolved: true});
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
    });
  });

  it('an unknown outcome is said honestly in the surface and the hero, and never resent', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'unknown', vehicleError: 'wake_failed'};
    });
    await user.click(await within(view()).findByRole('button', {name: /^Døre: Låst/}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    // Unknown is not »did not«: the surface says the outcome is unknown beside the state it still shows (never
    // resent). The old Bil screen said »Bilen låste ikke op« only on a refusal or a contradicting observation.
    expect(await within(view()).findByRole('button', {name: 'Døre: Låst. Udfald ukendt · kontrollér bilen. Lås op.'}))
      .toBeTruthy();
    expect(within(view()).queryByText(/låste ikke/)).toBeNull();
    const hero = within(view()).getByRole('region', {name: 'Bilens status'});
    expect(within(hero).getByText('Udfald ukendt · kontrollér bilen.')).toBeTruthy();
    expect(hero.textContent).toContain('Bilen kunne ikke vækkes.');
    expect(commandCalls()).toHaveLength(2);
  });

  it('Bagagerum: a known trunk opens and closes with a confirmation, pending → ✓ from the cover', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await within(view()).findByRole('button', {name: 'Bagagerum: Lukket. Åbn.'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: /^Åbn/}));
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'rearTrunkToggle', args: {direction: 'open'}});
    expect(await within(view()).findByRole('button', {name: 'Bagagerum: Åbent. Bekræftet af bilen.'})).toBeTruthy();
    expect(fake.hass.states['cover.model_y_trunk']?.state).toBe('open');
    await waitFor(() => {
      expect(within(view()).getByRole('button', {name: 'Bagagerum: Åbent. Luk.'})).toBeTruthy();
    }, {timeout: 4000});
    await user.click(within(view()).getByRole('button', {name: 'Bagagerum: Åbent. Luk.'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: /^Luk/}));
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'rearTrunkToggle', args: {direction: 'close'}});
    await waitFor(() => {
      expect(fake.hass.states['cover.model_y_trunk']?.state).toBe('closed');
    });
  }, 15_000);

  it('Bagagerum: an unknown trunk on a sleeping car offers »Åbn«; the confirmed tap may wake it', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('cover.model_y_trunk', 'unknown');
    });
    // Asleep (the fake's car): the owner's tap may wake it, so »Åbn« is offered (was: nothing, and on Green after a
    // restart a last known »Lukket« offered »Åbn« the integration could never send).
    await user.click(await within(view()).findByRole('button', {name: 'Bagagerum: Ukendt. Åbn.'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Åbn bagagerum?'});
    expect(dialog.querySelector('p')).toBeNull();
    await user.click(within(dialog).getByRole('button', {name: 'Åbn bagagerum'}));
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'rearTrunkToggle', args: {direction: 'open'}});
    expect(await within(view()).findByRole('button', {name: 'Bagagerum: Åbent. Bekræftet af bilen.'})).toBeTruthy();
  });

  it('a refusal says what the car did not do', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'rejected', vehicleError: 'refused'};
    });
    await user.click(await within(view()).findByRole('button', {name: /^Døre: Låst/}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    expect(await within(view()).findByRole('button', {name: 'Døre: Låst. Bilen låste ikke op. Lås op.'}))
      .toBeTruthy();
    expect(commandCalls()).toHaveLength(2);
  });

  it('Klima: a refusal says »Bilen tændte ikke klimaet«', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'rejected', vehicleError: 'refused'};
    });
    await user.click(await within(view()).findByRole('switch', {name: 'Klima'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Tænd klima'}));
    expect(await within(view()).findByText(/^Bilen tændte ikke klimaet/)).toBeTruthy();
    expect(commandCalls().map(call => call.data.action)).toEqual(['climateOn', 'climateOn']);
  });

  it('Klima: an unknown outcome is said as unknown, never as »tændte ikke«', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'unknown'};
    });
    await user.click(await within(view()).findByRole('switch', {name: 'Klima'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Tænd klima'}));
    const climate = within(view()).getByRole('region', {name: 'Klima'});
    expect(await within(climate).findByText('Udfald ukendt · kontrollér bilen.')).toBeTruthy();
    expect(within(view()).queryByText(/tændte ikke/)).toBeNull();
  });

  it('Klima: the car’s confirmation shows ✓ »Klimaet er tændt.« for 3 s', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(await within(view()).findByRole('switch', {name: 'Klima'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Tænd klima'}));
    const climate = within(view()).getByRole('region', {name: 'Klima'});
    expect(await within(climate).findByText('Klimaet er tændt.')).toBeTruthy();
    await waitFor(() => {
      expect(within(climate).queryByText('Klimaet er tændt.')).toBeNull();
    }, {timeout: 4000});
  });

  it('nothing on the screen wakes the car: no »Opdater«; an offline car keeps Adgang usable, with its age', async () => {
    // The owner's ruling (29 Nov): PodView reflects Tesla Fleet's own polling with the honest age.
    mount();
    const hero = await within(view()).findByRole('region', {name: 'Bilens status'});
    await within(view()).findByRole('button', {name: /^Døre: Låst/});
    // Asleep: no wake key, and opening the screen sends nothing.
    expect(within(hero).queryByRole('button', {name: /Opdater|Vækker/})).toBeNull();
    expect(commandCalls()).toHaveLength(0);
    act(() => {
      fake.patch('sensor.model_y_fleet_status', 'offline');
    });
    // No time per tile: the hero's one »Opdateret« line has it.
    // Offline is Tesla's word for a car in deep sleep too: a tap may still wake it (the owner's rules, 30 Nov).
    const door = await within(view()).findByRole('button', {name: 'Døre: Låst. Lås op.'});
    expect(door.hasAttribute('disabled')).toBe(false);
    expect(within(hero).queryByRole('button', {name: /Opdater|Vækker/})).toBeNull();
    expect(within(hero).getByText(/^Opdateret /)).toBeTruthy();
    expect(commandCalls()).toHaveLength(0);
  });

  it('»Seneste hændelser« shows 5, »Vis flere« reads 5 more from the integration, and hides at the end', async () => {
    const user = userEvent.setup();
    mount(hass => {
      const at = Date.now() / 1000;
      robotVehicleFake(hass).history = Array.from({length: 12}, (_, index) => ({
        at: at - 600 * (index + 1), field: 'locked', value: index % 2 ? 'unlocked' : 'locked'}));
    });
    const list = await within(view()).findByRole('region', {name: 'Seneste hændelser'});
    const rows = () => list.querySelectorAll('[data-event-list] > div').length;
    await waitFor(() => {
      expect(rows()).toBe(5);
    });
    const limits = () => fake.calls.filter(call => call.service === 'vehicle_history').map(call => call.data.limit);
    expect(limits()).toEqual([5]);
    await user.click(within(list).getByRole('button', {name: 'Vis flere'}));
    await waitFor(() => {
      expect(rows()).toBe(10);
    });
    await user.click(within(list).getByRole('button', {name: 'Vis flere'}));
    await waitFor(() => {
      expect(rows()).toBe(12);
    });
    expect(within(list).queryByRole('button', {name: 'Vis flere'})).toBeNull();
    expect(limits()).toEqual([5, 10, 15]);
  });

  it('Klima: on is confirmed; then −/+ (one command per run), seats, defrost and off go without a dialog',
    async () => {
    const user = userEvent.setup();
    mount();
    // With the climate off, what depends on it is shown but disabled (B6).
    expect((await within(view()).findByRole('button', {name: 'Hæv temperatur'})).hasAttribute('disabled'))
      .toBe(true);
    expect((within(view()).getByRole('button', {name: 'Sænk temperatur'})).hasAttribute('disabled')).toBe(true);
    for (const name of ['Førersæde', 'Afrim ruder']) {
      for (const radio of within(within(view()).getByRole('radiogroup', {name})).getAllByRole('radio'))
        expect(radio.hasAttribute('disabled')).toBe(true);
    }
    // Turning it on asks first (the owner's rule).
    await user.click(await within(view()).findByRole('switch', {name: 'Klima'}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Tænd klima?'});
    await user.click(within(dialog).getByRole('button', {name: 'Tænd klima'}));
    await waitFor(() => {
      expect(within(view()).getByRole<HTMLInputElement>('switch', {name: 'Klima'}).checked).toBe(true);
    });
    expect(commandCalls().map(call => call.data.action)).toEqual(['climateOn', 'climateOn']);
    expect(commandCalls()[1]?.data.confirmation).toBeTruthy();
    expect(await within(view()).findByText('Tændt · 21 °C')).toBeTruthy();
    // The cabin glows while the climate heats (the hero's tone).
    expect(within(view()).getByRole('region', {name: 'Bilens status'}).getAttribute('data-car-tone')).toBe('climate');
    // −/+: each tap moves the shown target at once; the run is sent once, after the last tap.
    const raise = within(view()).getByRole('button', {name: 'Hæv temperatur'});
    await user.click(raise);
    expect(within(view()).getByText('21,5°')).toBeTruthy();
    await user.click(raise);
    await user.click(raise);
    expect(within(view()).getByText('22,5°')).toBeTruthy();
    await user.click(within(view()).getByRole('button', {name: 'Sænk temperatur'}));
    expect(within(view()).getByText('22°')).toBeTruthy();
    expect(commandCalls()).toHaveLength(2);
    await waitFor(() => {
      expect(commandCalls()).toHaveLength(3);
    }, {timeout: TEMPERATURE_SETTLE_MS + 1000});
    expect(commandCalls()[2]?.data).toMatchObject({action: 'temperature', args: {temperature: 22}});
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await within(view()).findByText('Tændt · 22 °C')).toBeTruthy();
    await new Promise(resolve => setTimeout(resolve, TEMPERATURE_SETTLE_MS + 100));
    expect(commandCalls()).toHaveLength(3);
    // Seats and defrost go at once too.
    const seat = within(view()).getByRole('radiogroup', {name: 'Førersæde'});
    await user.click(within(seat).getByRole('radio', {name: 'Høj'}));
    await waitFor(() => {
      expect(commandCalls().at(-1)?.data).toMatchObject({action: 'driverSeatHeat', args: {option: 'high'}});
    });
    const defrost = within(view()).getByRole('radiogroup', {name: 'Afrim ruder'});
    expect(within(defrost).getByRole('radio', {name: 'Fra'}).getAttribute('aria-checked')).toBe('true');
    await user.click(within(defrost).getByRole('radio', {name: 'Til'}));
    await waitFor(() => {
      expect(commandCalls().at(-1)?.data).toMatchObject({action: 'defrostOn'});
    });
    // Off goes at once too.
    await user.click(within(view()).getByRole('switch', {name: 'Klima'}));
    await waitFor(() => {
      expect(commandCalls().at(-1)?.data).toMatchObject({action: 'climateOff'});
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(commandCalls().slice(2).every(call => call.data.confirmation === undefined)).toBe(true);
  });

  it('a −/+ run not yet sent is sent at once when the screen goes away', async () => {
    const user = userEvent.setup();
    const {unmount} = mount(hass => {
      hass.patch('climate.model_y_climate', 'heat_cool');
    });
    const raise = await within(view()).findByRole('button', {name: 'Hæv temperatur'});
    await waitFor(() => {
      expect(raise.hasAttribute('disabled')).toBe(false);
    });
    await user.click(raise);
    const result = commandCalls().length;
    unmount();
    await waitFor(() => {
      expect(commandCalls()).toHaveLength(result + 1);
    }, {timeout: TEMPERATURE_SETTLE_MS / 2});
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'temperature', args: {temperature: 21.5}});
  });

  it('a car whose read is old (asleep for hours) can still be unlocked: the dialog’s confirm is live', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('sensor.model_y_fleet_status', 'stale');
    });
    await user.click(await within(view()).findByRole('button', {name: /^Døre: Låst/}));
    const dialog = await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    const confirm = within(dialog).getByRole('button', {name: 'Lås op'});
    expect(confirm.hasAttribute('disabled')).toBe(false);
    await user.click(confirm);
    expect(commandCalls()).toHaveLength(2);
    expect(commandCalls()[1]?.data).toMatchObject({action: 'unlock'});
  });

  it('HA’s optimistic state is »Sendt«, never ✓; ✓ »Bekræftet af bilen« only once the car itself reports',
    async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('lock.model_y_lock', 'unlocked');
      robotVehicleFake(hass).carReportedAt = Date.now() / 1000 - 600;
    });
    await user.click(await within(view()).findByRole('button', {name: 'Døre: Ulåst. Lås.'}));
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
    });
    expect(await within(view()).findByRole('button', {name: 'Døre: Låst. Sendt · venter på bilen. Lås op.'}))
      .toBeTruthy();
    expect(within(view()).queryByText('Bekræftet af bilen')).toBeNull();
    act(() => {
      robotVehicleFake(fake).carReportedAt = Date.now() / 1000;
      fake.publish();
    });
    expect(await within(view()).findByRole('button', {name: 'Døre: Låst. Bekræftet af bilen.'})).toBeTruthy();
  });

  it('without a Tesla in HA the screen says so and the Home tile hides', async () => {
    mount(
      hass => {
        robotVehicleFake(hass).vehicle = false;
      },
      <VehicleTile />,
    );
    expect(await within(view()).findByText('Forbind bilen i Home Assistant for at se status her.')).toBeTruthy();
    expect(document.getElementById('home-vehicle')).toBeNull();
  });

  it('the Home tile line is the status and the battery', async () => {
    mount(undefined, <VehicleTile />);
    await waitFor(() => {
      expect(document.getElementById('home-vehicle')?.textContent).toContain('71 %Sover');
    });
  });
});

describe('the confirmation dialog’s words', () => {
  const pending = (action: VehicleAction, label: string, args: VehicleArgs = {}): PendingConfirmation => ({
    deviceId: 'car', action, args, receivedAt: 0,
    // Green's risk rows never clear (no physical proof): every earlier unlock, lock and trunk stays unresolved.
    confirmation: {token: '0'.repeat(32), expiresAt: 0, action, label, args: {...args}, effects: [],
      nativeWakePossible: true,
      priorUnresolved: {access: ['locked', 'unlocked'], climate: ['on', 'off'], trunk: ['actuate']},
      requiresOverride: action !== 'climateOn'},
  });

  it('one rule: the question, at most one short line, the action; red only when it opens the car', () => {
    expect(confirmContent(pending('unlock', 'Lås op'), true)).toEqual({title: 'Lås bilen op?',
      description: 'Den låses ikke automatisk igen herfra.', cancelLabel: 'Annuller', acceptLabel: 'Lås op',
      acceptVariant: 'fare', acceptDisabled: false});
    expect(confirmContent(pending('rearTrunkToggle', 'Åbn bagagerum', {direction: 'open'}), true)).toMatchObject(
      {title: 'Åbn bagagerum?', description: '', acceptLabel: 'Åbn bagagerum', acceptVariant: 'fare'});
    expect(confirmContent(pending('rearTrunkToggle', 'Luk bagagerum', {direction: 'close'}), true)).toMatchObject(
      {title: 'Luk bagagerum?', description: '', acceptVariant: 'primaer'});
    expect(confirmContent(pending('climateOn', 'Tænd klima'), false)).toMatchObject(
      {title: 'Tænd klima?', description: '', acceptVariant: 'primaer', acceptDisabled: true});
    // A usually direct action asks only for the earlier request: that is its one line.
    expect(confirmContent(pending('lock', 'Lås bilen'), true)).toMatchObject(
      {title: 'Lås bilen?', description: PRIOR_TEXT, acceptVariant: 'primaer'});
  });
});

import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {robotVehicleFake} from '../../lib/ha/fixtures/robot-vehicle';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {useVehicleAlready, useVehicleConfirm} from '../../lib/ha/vehicle';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {
  batteryNotice, batteryWarning, carKeys, confirmContent, DRIVING_TEXT, LOW_CLIMATE_TEXT, OFFLINE_LINE, PRIOR_TEXT,
  TEMPERATURE_SETTLE_MS, TRUNK_CLOSE_LINE, VehicleTile,
} from './Vehicle';
import type {VehicleRow} from '../../lib/ha/vehicle';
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
const hero = () => within(view()).findByRole('region', {name: 'Bilens status'});
// The hero's two keys (the sticky line repeats them only once the hero has scrolled away).
const heroSection = () => view().querySelector<HTMLElement>('section[aria-label="Bilens status"]');
const key = (id: 'door' | 'trunk') => {
  const found = heroSection()?.querySelector<HTMLElement>(`[data-car-key=${id}]`);
  if (!found) throw new Error(`no ${id} key`);
  return found;
};
// The hero's status line under its title: the charge and the range (the lock and the trunk are the foot's).
const lines = () => [...view().querySelectorAll('section[aria-label="Bilens status"] [data-hero-sub]')]
  .map(line => line.textContent);
// The foot as the eye reads it: the fact at the left and the key's words beside it (»Låst · Lås op«), the key's tone,
// and its glyph.
// The state the key's glyph shows (the keys carry it; the lead, 2 Dec v4c).
const metric = (id: 'door' | 'trunk') => key(id).getAttribute('data-state') ?? '';
const said = (id: 'door' | 'trunk') => `${metric(id)} · ${key(id).getAttribute('data-label') ?? ''}`;
const dot = (id: 'door' | 'trunk') => !!key(id).querySelector('[data-alert]');
const tone = (id: 'door' | 'trunk') => key(id).getAttribute('data-tone');
// What the key looks like: rest (its one variant), busy (dark), done (green), error (red).
const look = (id: 'door' | 'trunk') => key(id).getAttribute('data-look');
const glyph = (id: 'door' | 'trunk') => key(id).querySelector('[data-glyph]')?.getAttribute('data-glyph');
// The keys that open the car, and the lid's, are held by a finger (VehicleHold.test.tsx). A keyboard or VoiceOver
// presses them, and gets the integration's question.
const question = async (user: ReturnType<typeof userEvent.setup>, id: 'door' | 'trunk') => {
  act(() => {
    key(id).focus();
  });
  await user.keyboard('{Enter}');
};
const climateCard = () => within(view()).getByRole('region', {name: 'Klima'});
const climateSwitch = () => within(climateCard()).getByRole('switch');

describe('Bil on HA', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    useVehicleConfirm.setState({pending: null});
    useVehicleAlready.setState({last: null});
  });

  it('the hero: the car\'s state, the charge line; the foot the facts and two keys (Robot\'s); Klima before '
    + 'the events', async () => {
    mount();
    const section = await hero();
    // The Tesla app's word for an asleep car; the eyebrow is the model in every state (the owner's ruling, 30 Nov).
    expect(within(section).getByRole('heading', {name: 'Sover'})).toBeTruthy();
    expect(within(section).getByText('Model Y')).toBeTruthy();
    // The status line under the title is the charge and the range only (the owner, 2 Dec v3): no cabin, no access
    // said twice, no per-value time.
    expect(lines()).toEqual(['Ikke tilsluttet · 320 km']);
    expect(section.textContent).not.toContain('kabine');
    expect(section.textContent).toContain('71 %');
    expect(section.textContent).not.toContain('kW');
    // The foot (v4c): nothing at the left; the keys at the right carry the state (the glyph) and the action (the
    // words), K-Btn 56, the trunk's outline key first and the lock's primary last; VoiceOver says both.
    expect(section.querySelector('[data-metric]')).toBeNull();
    expect(section.querySelector('[data-hero-footer] > div:first-child')?.childElementCount).toBe(0);
    expect(key('door').getAttribute('aria-label')).toBe('Bilen er låst. Lås op');
    expect(key('trunk').getAttribute('aria-label')).toBe('Bagagerummet er lukket. Åbn bagagerum');
    expect([...section.querySelectorAll('[data-car-key]')].map(item => item.getAttribute('data-car-key')))
      .toEqual(['trunk', 'door']);
    expect(said('door')).toBe('Låst · Lås op');
    expect(tone('door')).toBe('calm');
    expect(key('door').className).toContain('bg-pv-ink');
    expect(key('door').className).toContain('w-[168px]');
    expect(glyph('door')).toBe('lock-closed');
    expect(said('trunk')).toBe('Lukket · Åbn bagagerum');
    expect(tone('trunk')).toBe('calm');
    expect(key('trunk').className).toContain('bg-transparent');
    expect(key('trunk').className).toContain('shadow-[inset_0_0_0_1.5px');
    expect(key('trunk').className).toContain('w-[208px]');
    expect(glyph('trunk')).toBe('trunk-closed');
    expect(dot('door') || dot('trunk')).toBe(false);
    for (const id of ['door', 'trunk'] as const) expect(key(id).hasAttribute('disabled')).toBe(false);
    // No Adgang card; Klima comes before »Seneste hændelser«. Its head: the title, the state and the switch; while
    // off nothing depends on it.
    expect(within(view()).queryByRole('region', {name: 'Adgang'})).toBeNull();
    expect(within(climateCard()).queryByRole('radiogroup', {name: 'Til og fra'})).toBeNull();
    expect(within(climateCard()).getByRole('heading', {name: 'Klima'})).toBeTruthy();
    expect(within(climateCard()).getByRole('status').textContent).toBe('Slukket · kabine 9,5°');
    expect(climateSwitch().getAttribute('aria-label')).toBe('Tænd klima');
    expect((climateSwitch() as HTMLInputElement).checked).toBe(false);
    expect(within(climateCard()).queryByRole('button', {name: 'Hæv temperatur'})).toBeNull();
    expect(within(climateCard()).queryByRole('radiogroup', {name: 'Førersæde'})).toBeNull();
  });

  it('Lås op by a keyboard or VoiceOver asks first, '
    + 'then the key itself carries it: »Låser op…«, ✓ »Ulåst«, then »Ulåst · Lås«; '
    + 'the hero says that the car is being woken, nothing else in it moves', async () => {
    const user = userEvent.setup();
    mount();
    const section = await hero();
    const still = () => ({title: within(section).getByRole('heading').textContent, lines: lines(),
      trunk: said('trunk'), trunkKey: key('trunk').className, notice: section.querySelector('[role=alert]')});
    const before = still();
    await question(user, 'door');
    const dialog = await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    // The question, one line, the action; the kit's outline warning key (the owner's decision, 2 Dec).
    expect(dialog.querySelector('p')?.textContent).toBe('Den låses ikke automatisk igen herfra.');
    const confirm = within(dialog).getByRole('button', {name: 'Lås op'});
    expect(confirm.className).toContain('text-pv-danger');
    expect(confirm.className).not.toContain('bg-pv-danger');
    // Only the integration's prepare step so far: nothing reached (or woke) the car.
    expect(commandCalls()).toHaveLength(1);
    expect(commandCalls()[0]?.data.confirmation).toBeUndefined();
    fake.mode = 'silent';
    await user.click(confirm);
    expect(commandCalls()).toHaveLength(2);
    expect(commandCalls()[1]?.data).toMatchObject({action: 'unlock', confirmation: '1'.padStart(32, '0'),
      acknowledge_prior_unresolved: false});
    // The car slept: the confirmed tap wakes it. The key carries it: the spinner and »Låser op…«; the fact beside it
    // stays what the car reports; no pulse.
    await waitFor(() => {
      expect(said('door')).toBe('Låst · Låser op…');
    });
    expect(tone('door')).toBe('busy');
    expect(look('door')).toBe('busy');
    expect(key('door').className).toContain('bg-pv-ink');
    expect(key('door').querySelector('[data-spinner]')).toBeTruthy();
    expect(key('door').hasAttribute('data-busy')).toBe(false);
    // One command at a time: the trunk key waits, unchanged (a press does nothing); the hero says nothing else.
    expect(key('trunk').hasAttribute('disabled')).toBe(false);
    await user.click(key('trunk'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(commandCalls()).toHaveLength(2);
    // What takes the time is said at once where the answer comes (the owner, 22 Dec), in place of the hero's line.
    expect(still()).toEqual({...before, lines: []});
    expect(section.textContent).toContain('Vækker bilen …');
    act(() => {
      fake.patch('sensor.model_y_fleet_status', 'online');
    });
    expect(said('door')).toBe('Låst · Låser op…');
    act(() => {
      fake.patch('lock.model_y_lock', 'unlocked');
    });
    await waitFor(() => {
      expect(said('door')).toBe('Ulåst · Ulåst');
    });
    // Done: green with the ✓; the trunk key untouched.
    expect(look('door')).toBe('done');
    expect(key('door').className).toContain('bg-pv-ok');
    expect(look('trunk')).toBe('rest');
    expect(tone('door')).toBe('done');
    expect(key('door').querySelector('svg path')?.getAttribute('d')).toBe('M5 12.5l4.5 4.5L19 7.5');
    expect(key('trunk').hasAttribute('disabled')).toBe(false);
    // Hidden stack screens are inert (G7 #19); nothing else is.
    expect([...document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center]))')]).toEqual([]);
    // After the ✓: the new state and its action, the same key look (the amber dot on the fact only, no notice; the
    // trunk untouched).
    await waitFor(() => {
      expect(said('door')).toBe('Ulåst · Lås');
    }, {timeout: 4000});
    expect(tone('door')).toBe('calm');
    expect(look('door')).toBe('rest');
    expect(key('door').className).toContain('bg-pv-ink');
    expect(key('door').className).not.toContain('bg-pv-ok');
    expect(glyph('door')).toBe('lock-open');
    expect(dot('door')).toBe(true);
    expect(dot('trunk')).toBe(false);
    expect(within(section).queryByText(/Bilen er ulåst|Sendt/)).toBeNull();
    expect(still()).toEqual({...before, title: within(section).getByRole('heading').textContent});
    expect(commandCalls()).toHaveLength(2);
  }, 10_000);

  it('cancel sends nothing to the car', async () => {
    const user = userEvent.setup();
    mount();
    await hero();
    await question(user, 'door');
    const dialog = await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    await user.click(within(dialog).getByRole('button', {name: 'Annuller'}));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(commandCalls()).toHaveLength(1);
    expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
  });

  it('locking never asks (the owner’s rule), also right after an unlock the car has reported', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('lock.model_y_lock', 'unlocked');
    });
    await hero();
    await waitFor(() => {
      expect(said('door')).toBe('Ulåst · Lås');
    });
    await user.click(key('door'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(commandCalls()).toHaveLength(1);
    expect(commandCalls()[0]?.data).toMatchObject({action: 'lock'});
    expect(commandCalls()[0]?.data.confirmation).toBeUndefined();
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
    });
    await waitFor(() => {
      expect(said('door')).toBe('Låst · Låst');
    });
    // Green 2 Dec: unlock (confirmed), the car reports it, and lock again: the lock asks nothing (it used to ask
    // for an override forever, since the unlock never stopped counting as unresolved).
    await question(user, 'door');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('unlocked');
    });
    await waitFor(() => {
      expect(said('door')).toBe('Ulåst · Lås');
    }, {timeout: 4000});
    await user.click(key('door'));
    await waitFor(() => {
      expect(commandCalls().at(-1)?.data).toMatchObject({action: 'lock'});
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(commandCalls().at(-1)?.data.confirmation).toBeUndefined();
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
    });
  }, 10_000);

  it('an unknown outcome is said honestly in the hero, the key is live again, and nothing is resent', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'unknown', vehicleError: 'wake_failed'};
    });
    await hero();
    await question(user, 'door');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    const section = await hero();
    expect(await within(section).findByText('Ikke bekræftet · kontrollér bilen.')).toBeTruthy();
    expect(section.textContent).toContain('Bilen kunne ikke vækkes.');
    // Unknown is not »did not«: the notice says it whole; the key says it short in red for DONE_MS, live, then
    // offers its action again in its resting look.
    expect(within(view()).queryByText(/låste ikke/i)).toBeNull();
    expect(said('door')).toBe('Låst · Ikke bekræftet');
    expect(look('door')).toBe('error');
    expect(key('door').className).toContain('bg-pv-danger-tint');
    expect(key('door').hasAttribute('disabled')).toBe(false);
    expect(look('trunk')).toBe('rest');
    await waitFor(() => {
      expect(said('door')).toBe('Låst · Lås op');
    }, {timeout: 4000});
    expect(look('door')).toBe('rest');
    expect(key('door').className).toContain('bg-pv-ink');
    expect(key('door').className).not.toContain('bg-pv-danger-tint');
    expect(key('door').hasAttribute('data-busy')).toBe(false);
    expect(commandCalls()).toHaveLength(2);
  });

  it('no answer at all: »Svar mangler · Kontrollér bilen før en ny kommando.«', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'unknown'};
    });
    await hero();
    await question(user, 'door');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    expect(await within(await hero()).findByText('Svar mangler · Kontrollér bilen før en ny kommando.'))
      .toBeTruthy();
  });

  it('Bagagerum: opens and closes with a confirmation; the key keeps its outline look and the lock is untouched',
    async () => {
    const user = userEvent.setup();
    mount();
    const section = await hero();
    await question(user, 'trunk');
    const ask = await screen.findByRole('alertdialog', {name: 'Åbn bagagerummet?'});
    expect(ask.querySelector('p')).toBeNull();
    expect(within(ask).getByRole('button', {name: 'Åbn bagagerum'}).className).toContain('text-pv-danger');
    await user.click(within(ask).getByRole('button', {name: 'Åbn bagagerum'}));
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'rearTrunkToggle', args: {direction: 'open'}});
    await waitFor(() => {
      expect(said('trunk')).toBe('Åbent · Åbent');
    });
    expect(tone('trunk')).toBe('done');
    expect(key('trunk').className).toContain('bg-pv-ok');
    // The lock's key never changes while only the trunk does.
    expect(look('door')).toBe('rest');
    expect(key('door').className).toContain('bg-pv-ink');
    expect(fake.hass.states['cover.model_y_trunk']?.state).toBe('open');
    await waitFor(() => {
      expect(said('trunk')).toBe('Åbent · Luk bagagerum');
    }, {timeout: 4000});
    expect(key('trunk').className).toContain('bg-transparent');
    expect(glyph('trunk')).toBe('trunk-open');
    expect(dot('trunk')).toBe(true);
    expect(said('door')).toBe('Låst · Lås op');
    expect(key('door').className).toContain('bg-pv-ink');
    expect(within(section).queryByText(/Bagagerum åbent/)).toBeNull();
    await question(user, 'trunk');
    const close = await screen.findByRole('alertdialog', {name: 'Luk bagagerummet?'});
    expect(close.querySelector('p')?.textContent).toBe(TRUNK_CLOSE_LINE);
    expect(within(close).getByRole('button', {name: 'Luk bagagerum'}).className).not.toContain('text-pv-danger');
    await user.click(within(close).getByRole('button', {name: 'Luk bagagerum'}));
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'rearTrunkToggle', args: {direction: 'close'}});
    await waitFor(() => {
      expect(fake.hass.states['cover.model_y_trunk']?.state).toBe('closed');
    });
  }, 15_000);

  it('Bagagerum: an unknown trunk on a sleeping car is »ikke meldt« and offers »Åbn«; the confirmed tap may wake it',
    async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('cover.model_y_trunk', 'unknown');
    });
    await hero();
    expect(said('trunk')).toBe('Ikke meldt · Åbn bagagerum');
    await question(user, 'trunk');
    const dialog = await screen.findByRole('alertdialog', {name: 'Åbn bagagerummet?'});
    await user.click(within(dialog).getByRole('button', {name: 'Åbn bagagerum'}));
    expect(commandCalls().at(-1)?.data).toMatchObject({action: 'rearTrunkToggle', args: {direction: 'open'}});
    await waitFor(() => {
      expect(metric('trunk')).toBe('Åbent');
    });
  });

  it('Bagagerum: a trunk the integration found open already says so, and nothing waits', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('cover.model_y_trunk', 'unknown');
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'accepted', alreadyAsWished: true};
    });
    await hero();
    await question(user, 'trunk');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Åbn bagagerum'}));
    await waitFor(() => {
      expect(said('trunk')).toBe('Åbent · Åbent');
    });
    // The ✓ and the state the integration found, in the key; nothing waits.
    expect(tone('trunk')).toBe('done');
    expect(key('trunk').querySelector('[data-spinner]')).toBeNull();
    expect(key('door').hasAttribute('disabled')).toBe(false);
  });

  it('a refusal says what the car did not do, and the key is live again', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'rejected', vehicleError: 'refused'};
    });
    await hero();
    await question(user, 'door');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    expect(await within(await hero()).findByText(/^Bilen låste ikke op/)).toBeTruthy();
    expect(said('door')).toBe('Låst · Låste ikke op');
    expect(look('door')).toBe('error');
    await waitFor(() => {
      expect(said('door')).toBe('Låst · Lås op');
    }, {timeout: 4000});
    expect(look('door')).toBe('rest');
    expect(commandCalls()).toHaveLength(2);
  }, 10_000);

  it('Klima: a refusal says »Bilen tændte ikke klimaet«', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'rejected', vehicleError: 'refused'};
    });
    await hero();
    await user.click(climateSwitch());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Tænd klima'}));
    expect(await within(climateCard()).findByText(/^Bilen tændte ikke klimaet/)).toBeTruthy();
    expect(commandCalls().map(call => call.data.action)).toEqual(['climateOn', 'climateOn']);
  });

  it('Klima: low power explains the unconfirmed climate start, without assuming refusal or retrying', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'unknown', vehicleError: 'low_power_mode_low_soc'};
    });
    await hero();
    await user.click(climateSwitch());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Tænd klima'}));
    expect(await within(climateCard()).findByText('Klimastart er ikke bekræftet')).toBeTruthy();
    expect(climateCard().textContent).toContain(
      'Klimastart er ikke bekræftet · Lavt batteri. Bilen er i strømsparetilstand.',
    );
    expect(within(view()).queryByText(/tændte ikke|afviste|low_power_mode/)).toBeNull();
    expect(commandCalls().map(call => !!call.data.confirmation)).toEqual([false, true]);
  });

  it('Klima: a low-power response to a direct stop never calls it a failed start', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('climate.model_y_climate', 'heat_cool');
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'unknown', vehicleError: 'low_power_mode_low_soc'};
    });
    await hero();
    await user.click(climateSwitch());
    expect(await within(climateCard()).findByText('Ikke bekræftet · kontrollér bilen.')).toBeTruthy();
    expect(climateCard().textContent).toContain('Lavt batteri. Bilen er i strømsparetilstand.');
    expect(climateCard().textContent).not.toContain('Klimastart');
    expect(commandCalls().map(call => call.data.action)).toEqual(['climateOff']);
  });

  it('Klima: an unknown outcome is said as unknown, never as »tændte ikke«', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'unknown'};
    });
    await hero();
    await user.click(climateSwitch());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Tænd klima'}));
    expect(await within(climateCard()).findByText('Ikke bekræftet · kontrollér bilen.')).toBeTruthy();
    expect(within(view()).queryByText(/tændte ikke/)).toBeNull();
  });

  it('Klima: the car’s confirmation shows ✓ »Klimaet er tændt.« for 3 s', async () => {
    const user = userEvent.setup();
    mount();
    await hero();
    await user.click(climateSwitch());
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Tænd klima'}));
    expect(await within(climateCard()).findByText('Klimaet er tændt.')).toBeTruthy();
    await waitFor(() => {
      expect(within(climateCard()).queryByText('Klimaet er tændt.')).toBeNull();
    }, {timeout: 4000});
  });

  it('nothing on the screen wakes the car: no »Opdater«; an offline car keeps its keys usable, with its age',
    async () => {
    // The owner's ruling (29 Nov): PodView reflects Tesla Fleet's own polling with the honest age.
    mount();
    const section = await hero();
    expect(within(section).queryByRole('button', {name: /Opdater|Vækker/})).toBeNull();
    expect(commandCalls()).toHaveLength(0);
    act(() => {
      fake.patch('sensor.model_y_fleet_status', 'offline');
    });
    // Offline is Tesla's word for a car in deep sleep too: a tap may still wake it (the owner's rules, 30 Nov).
    await waitFor(() => {
      expect(within(section).getByText(/^Opdateret /)).toBeTruthy();
    });
    expect(key('door').hasAttribute('disabled')).toBe(false);
    expect(commandCalls()).toHaveLength(0);
  });

  it('an offline car’s dialog says it may not work (its one line)', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('sensor.model_y_fleet_status', 'offline');
    });
    await hero();
    await waitFor(() => {
      expect(said('trunk')).toMatch(/Åbn bagagerum$/);
    });
    await question(user, 'trunk');
    const dialog = await screen.findByRole('alertdialog', {name: 'Åbn bagagerummet?'});
    expect(dialog.querySelector('p')?.textContent).toBe(OFFLINE_LINE);
  });

  it('»Seneste hændelser« only with events: at most 3 rows, no »Vis flere«', async () => {
    const first = mount();
    await hero();
    await waitFor(() => {
      expect(fake.calls.some(call => call.service === 'vehicle_history')).toBe(true);
    });
    expect(within(view()).queryByRole('region', {name: 'Seneste hændelser'})).toBeNull();
    first.unmount();
    mount(hass => {
      const at = Date.now() / 1000;
      robotVehicleFake(hass).history = Array.from({length: 12}, (_, index) => ({
        at: at - 600 * (index + 1), field: 'locked', value: index % 2 ? 'unlocked' : 'locked'}));
    });
    const list = await within(view()).findByRole('region', {name: 'Seneste hændelser'});
    await waitFor(() => {
      expect(list.querySelectorAll('[data-event-list] > div')).toHaveLength(3);
    });
    expect(within(list).queryByRole('button', {name: 'Vis flere'})).toBeNull();
    // The events come last, after Klima (the owner, 2 Dec v3).
    const sections = [...view().querySelectorAll('section[aria-labelledby]')];
    expect(sections.at(-1)).toBe(list);
    expect(sections.indexOf(climateCard())).toBe(sections.length - 2);
  });

  it('Klima: the switch on is confirmed and opens what depends on it; −/+ (one command per run), seats, defrost and '
    + 'off go without a dialog', async () => {
    const user = userEvent.setup();
    mount();
    await hero();
    // Turning it on asks first (the owner's rule); the knob moves only when the car shows it, pulsing meanwhile.
    await user.click(climateSwitch());
    const dialog = await screen.findByRole('alertdialog', {name: 'Tænd klima?'});
    expect((climateSwitch() as HTMLInputElement).checked).toBe(false);
    await user.click(within(dialog).getByRole('button', {name: 'Tænd klima'}));
    await waitFor(() => {
      expect((climateSwitch() as HTMLInputElement).checked).toBe(true);
    });
    expect(climateSwitch().getAttribute('aria-label')).toBe('Sluk klima');
    // The cabin is said in Klima's head, not in the hero.
    expect(within(climateCard()).getAllByRole('status')[0]?.textContent).toBe('Tændt · kabine 9,5°');
    expect(commandCalls().map(call => call.data.action)).toEqual(['climateOn', 'climateOn']);
    expect(commandCalls()[1]?.data.confirmation).toBeTruthy();
    // The hero says it and the cabin glows.
    const section = await hero();
    expect(within(section).getByRole('heading', {name: 'Klima tændt'})).toBeTruthy();
    expect(section.getAttribute('data-car-tone')).toBe('climate');
    // −/+: each tap moves the shown target at once; the run is sent once, after the last tap. The stepper is the
    // segments' twin: size 44, two of the card's four slots (as »Afrim ruder«'s Fra/Til).
    const raise = await within(climateCard()).findByRole('button', {name: 'Hæv temperatur'});
    const stepper = climateCard().querySelector<HTMLElement>('[data-stepper-size="44"]');
    expect(stepper?.style.width).toBe('calc((100% - 4px) * 2 / 4 + 4px)');
    expect(within(climateCard()).getByRole('radiogroup', {name: 'Afrim ruder'}).getAttribute('data-slots'))
      .toBe('2/4');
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
    // Off goes at once too, and what depends on the climate closes.
    await user.click(climateSwitch());
    await waitFor(() => {
      expect(commandCalls().at(-1)?.data).toMatchObject({action: 'climateOff'});
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(commandCalls().slice(2).every(call => call.data.confirmation === undefined)).toBe(true);
    await waitFor(() => {
      expect(within(climateCard()).queryByRole('radiogroup', {name: 'Førersæde'})).toBeNull();
    });
  }, 15_000);

  it('two climate choices at once: each keeps its own value on the way, and each one\'s refusal is told', async () => {
    const user = userEvent.setup();
    let refuse: ((answer: unknown) => void) | null = null;
    mount(hass => {
      hass.patch('climate.model_y_climate', 'heat_cool');
      // The car has not shown either yet; the temperature is refused later.
      hass.handle('podvoice.vehicle_command', data => data.action === 'temperature'
        ? new Promise(resolve => {
          refuse = resolve;
        }) : {response: {outcome: 'accepted'}});
    });
    await user.click(await within(view()).findByRole('button', {name: 'Hæv temperatur'}));
    await waitFor(() => {
      expect(commandCalls()).toHaveLength(1);
    }, {timeout: TEMPERATURE_SETTLE_MS + 1000});
    const seat = within(view()).getByRole('radiogroup', {name: 'Førersæde'});
    await user.click(within(seat).getByRole('radio', {name: 'Høj'}));
    expect(commandCalls().map(call => call.data.action)).toEqual(['temperature', 'driverSeatHeat']);
    expect(within(view()).getByText('21,5°')).toBeTruthy();
    expect(within(seat).getByRole('radio', {name: 'Høj'}).getAttribute('aria-checked')).toBe('true');
    act(() => {
      refuse?.({response: {outcome: 'rejected', vehicleError: 'refused'}});
    });
    expect(await within(view()).findByText('Bilen ændrede ikke temperaturen')).toBeTruthy();
    expect(within(view()).getByText('21°')).toBeTruthy();
    expect(within(seat).getByRole('radio', {name: 'Høj'}).getAttribute('aria-checked')).toBe('true');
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
    await hero();
    await question(user, 'door');
    const dialog = await screen.findByRole('alertdialog', {name: 'Lås bilen op?'});
    const confirm = within(dialog).getByRole('button', {name: 'Lås op'});
    expect(confirm.hasAttribute('disabled')).toBe(false);
    await user.click(confirm);
    expect(commandCalls()).toHaveLength(2);
    expect(commandCalls()[1]?.data).toMatchObject({action: 'unlock'});
  });

  it('the car ran the command: ✓ at once, though the parked car falls asleep and never reports again (6 Dec)',
    async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('lock.model_y_lock', 'unlocked');
      robotVehicleFake(hass).carReportedAt = Date.now() / 1000 - 600;
    });
    const section = await hero();
    await waitFor(() => {
      expect(said('door')).toBe('Ulåst · Lås');
    });
    await user.click(key('door'));
    await waitFor(() => {
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
    });
    await waitFor(() => {
      expect(said('door')).toBe('Låst · Låst');
    });
    expect(tone('door')).toBe('done');
    expect(within(section).queryByText(/Sendt/i)).toBeNull();
    // The lock no longer holds the other key: the trunk answers a press (it did nothing while »Låser…« hung).
    await question(user, 'trunk');
    expect(await screen.findByRole('alertdialog', {name: 'Åbn bagagerummet?'})).toBeTruthy();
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

// The hero's states (the Tesla redesign v4), each as the wall shows it: the title, the line under it (the sub, or the
// one notice in its place), the battery figure's colour, the car's tone, the age chip, the facts and the keys.
describe('the hero in every state (v4)', () => {
  const NOW = new Date('2026-11-19T16:24:00+01:00');
  beforeEach(() => {
    vi.useFakeTimers({toFake: ['Date'], now: NOW});
    resetNav();
    commands.store.setState({wishes: {}});
    useVehicleConfirm.setState({pending: null});
    useVehicleAlready.setState({last: null});
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  interface Row {
    name: string;
    fleet: string;
    charge?: string;
    lock?: string;
    trunk?: string;
    override?: Record<string, unknown>;
    title: string;
    line: string | RegExp;
    level: 'fejl' | 'handling' | null;
    big: string;
    bigTone: string;
    car: string;
    fresh: string | null;
    facts: string[];
    keys: string[];
    dots: boolean[];
  }
  const PARKED = {title: 'Parkeret', level: null, big: '71 %', bigTone: 'text-pv-ink', car: 'parked', fresh: null,
    facts: ['Låst', 'Lukket'], keys: ['Åbn bagagerum', 'Lås op'], dots: [false, false]} as const;
  const LOW = {batteryPercent: 15, rangeKm: 68};
  const STATES: Row[] = [
    {...PARKED, name: 'parked', fleet: 'online', line: 'Ikke tilsluttet · 320 km', facts: [...PARKED.facts],
      keys: [...PARKED.keys], dots: [...PARKED.dots]},
    {...PARKED, name: 'low (under 20 %)', fleet: 'online', override: LOW, line: 'Lavt batteri · 68 km · ikke tilsluttet',
      level: 'handling', big: '15 %', car: 'low', facts: [...PARKED.facts], keys: [...PARKED.keys],
      dots: [...PARKED.dots]},
    {...PARKED, name: 'critical (under 10 %)', fleet: 'online', override: {batteryPercent: 7, rangeKm: 26},
      line: 'Meget lavt batteri · 26 km · ikke tilsluttet', level: 'fejl', big: '7 %', bigTone: 'text-pv-danger',
      car: 'critical', facts: [...PARKED.facts], keys: [...PARKED.keys], dots: [...PARKED.dots]},
    {...PARKED, name: 'asleep, read 2 h ago', fleet: 'stale', title: 'Sover', line: 'Ikke tilsluttet · 320 km',
      fresh: 'Opdateret for 2 timer siden', facts: [...PARKED.facts], keys: [...PARKED.keys], dots: [...PARKED.dots]},
    {...PARKED, name: 'the owner\'s photo: asleep 2 h, 7 %, 26 km, not plugged', fleet: 'stale',
      override: {batteryPercent: 7, rangeKm: 26}, title: 'Sover', line: 'Meget lavt batteri · 26 km · ikke tilsluttet',
      level: 'fejl', big: '7 %', bigTone: 'text-pv-danger', car: 'critical', fresh: 'Opdateret for 2 timer siden',
      facts: [...PARKED.facts], keys: [...PARKED.keys], dots: [...PARKED.dots]},
    {...PARKED, name: 'charging (no warning, also at 15 %)', fleet: 'online', charge: 'charging', override: LOW,
      line: /^Lader · 11 kW · færdig \d\d\.\d\d · 68 km$/, big: '15 %', car: 'charging', facts: [...PARKED.facts],
      keys: [...PARKED.keys], dots: [...PARKED.dots]},
    {...PARKED, name: 'plugged, not charging', fleet: 'online', charge: 'stopped', override: LOW,
      line: 'Lavt batteri · 68 km · lader ikke', level: 'handling', big: '15 %', car: 'low', facts: [...PARKED.facts],
      keys: [...PARKED.keys], dots: [...PARKED.dots]},
    {...PARKED, name: 'plugged, not charging, enough battery', fleet: 'online', charge: 'stopped',
      line: 'Tilsluttet · lader ikke · 320 km', facts: [...PARKED.facts], keys: [...PARKED.keys],
      dots: [...PARKED.dots]},
    {...PARKED, name: 'unlocked, the trunk open', fleet: 'online', lock: 'unlocked', trunk: 'open',
      line: 'Ikke tilsluttet · 320 km', facts: ['Ulåst', 'Åbent'], keys: ['Luk bagagerum', 'Lås'], dots: [true, true]},
    {...PARKED, name: 'driving', fleet: 'online', override: {shiftState: 'd'}, title: 'Kører',
      line: 'Ikke tilsluttet · 320 km', facts: [], keys: [], dots: []},
    {name: 'unknown (offline for 11 h)', fleet: 'offline', title: 'Offline', line: 'Ikke tilsluttet · 320 km',
      level: null, big: '71 %', bigTone: 'text-pv-ink-3', car: 'unknown', fresh: 'Opdateret for 11 timer siden',
      facts: ['Låst', 'Ikke meldt'], keys: ['Åbn bagagerum', 'Lås op'], dots: [false, false]},
  ];

  it.each(STATES)('$name', async row => {
    mount(hass => {
      robotVehicleFake(hass).carOverride = row.override ?? {};
      hass.patch('sensor.model_y_fleet_status', row.fleet);
      hass.patch('sensor.model_y_charging', row.charge ?? 'disconnected');
      hass.patch('lock.model_y_lock', row.lock ?? 'locked');
      hass.patch('cover.model_y_trunk', row.trunk ?? 'closed');
    });
    const section = await hero();
    await waitFor(() => {
      expect(within(section).getByRole('heading').textContent).toBe(row.title);
      expect(section.getAttribute('data-car-tone')).toBe(row.car);
    });
    const notice = section.querySelector('[role=status] b');
    const line = row.level ? notice?.textContent : lines()[0];
    if (typeof row.line === 'string') expect(line).toBe(row.line);
    else expect(line).toMatch(row.line);
    // One line: the notice takes the sub's place.
    expect(row.level ? lines() : [notice]).toEqual(row.level ? [] : [null]);
    if (row.level) {
      expect(notice?.closest('[role=status]')?.className)
        .toContain(row.level === 'fejl' ? 'bg-pv-danger-tint' : 'bg-pv-notice-action');
    }
    const big = section.querySelector('[data-hero-big]');
    expect(big?.textContent).toBe(row.big);
    expect(big?.className).toContain(row.bigTone);
    expect(big?.getAttribute('data-hero-big')).toBe('L');
    const chip = [...section.querySelectorAll('span')].find(span => span.textContent.startsWith('Opdateret'));
    expect(chip?.textContent ?? null).toBe(row.fresh);
    const ids = row.keys.length ? (['door', 'trunk'] as const) : [];
    expect(ids.map(id => metric(id))).toEqual(row.facts);
    expect(ids.map(id => dot(id))).toEqual(row.dots);
    expect([...section.querySelectorAll('[data-car-key]')].map(item => item.getAttribute('data-label')))
      .toEqual(row.keys);
    // Driving: no keys, the foot says why and keeps its 56.
    const foot = section.querySelector('[data-hero-footer]');
    if (!row.keys.length) expect(foot?.querySelector('p.h-14')?.textContent).toBe(DRIVING_TEXT);
  });

  it('one notice: a failed command beats the battery', async () => {
    const user = userEvent.setup();
    mount(hass => {
      robotVehicleFake(hass).carOverride = {batteryPercent: 7, rangeKm: 26};
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'rejected', vehicleError: 'refused'};
    });
    const section = await hero();
    await within(section).findByText('Meget lavt batteri · 26 km · ikke tilsluttet');
    await question(user, 'door');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Lås op'}));
    expect(await within(section).findByText(/^Bilen låste ikke op/)).toBeTruthy();
    expect(within(section).queryByText(/lavt batteri/)).toBeNull();
    expect(section.querySelectorAll('[role=status] b')).toHaveLength(1);
    // The battery is still said by its red figure and the car.
    expect(section.querySelector('[data-hero-big]')?.className).toContain('text-pv-danger');
    expect(section.getAttribute('data-car-tone')).toBe('critical');
  });

  it('Klima says the cabin while off, and that a low battery may keep the climate off', async () => {
    mount(hass => {
      robotVehicleFake(hass).carOverride = LOW;
      hass.patch('sensor.model_y_fleet_status', 'online');
    });
    await hero();
    expect(within(climateCard()).getAllByRole('status')[0]?.textContent).toBe('Slukket · kabine 9,5°');
    expect(await within(climateCard().parentElement ?? view()).findByText(LOW_CLIMATE_TEXT)).toBeTruthy();
  });
});

describe('the battery thresholds (the shown, rounded percent)', () => {
  const car = (batteryPercent: number, status?: string, connection = 'asleep'): VehicleRow => ({deviceId: 'car',
    name: 'Model Y', status: 'observed', entities: {}, fieldObservedAt: {}, controls: [],
    connection: {state: connection as 'asleep'}, observedAt: Date.now() / 1000 - 60,
    data: {batteryPercent, rangeKm: 26, ...(status ? {charging: {status: status as 'stopped'}} : {})}});

  it('low under 20, critical under 10, as the figure reads; never while it charges or starts to', () => {
    expect([19.6, 19.4, 10, 9.6, 9.4, 0].map(level => batteryWarning(car(level), true)))
      .toEqual([null, 'low', 'low', 'low', 'critical', 'critical']);
    expect(batteryWarning(car(7, 'charging'), true)).toBeNull();
    expect(batteryWarning(car(7, 'starting'), true)).toBeNull();
    expect(batteryWarning(car(7, 'stopped'), true)).toBe('critical');
    // Nothing is claimed in colour for a car HA cannot reach.
    expect(batteryWarning(car(7, undefined, 'unavailable'), true)).toBeNull();
    expect(batteryWarning(car(7), false)).toBeNull();
  });

  it('the notice\'s words: the range, then the cable as the car reports it', () => {
    expect(batteryNotice(car(15, 'disconnected'), true)).toMatchObject({level: 'handling',
      title: 'Lavt batteri · 26 km · ikke tilsluttet'});
    expect(batteryNotice(car(15, 'stopped'), true)?.title).toBe('Lavt batteri · 26 km · lader ikke');
    expect(batteryNotice(car(15), true)?.title).toBe('Lavt batteri · 26 km');
    expect(batteryNotice(car(4, 'disconnected'), true)).toMatchObject({level: 'fejl',
      title: 'Meget lavt batteri · 26 km · ikke tilsluttet'});
    expect(batteryNotice(car(20), true)).toBeNull();
  });
});

describe('the two keys’ one state rule', () => {
  const car = (patch: Partial<VehicleRow> = {}): VehicleRow => ({deviceId: 'car', name: 'Model Y',
    status: 'observed', entities: {locked: 'lock.y', trunk: 'cover.y'}, fieldObservedAt: {},
    controls: ['lock', 'unlock', 'rearTrunkToggle'], connection: {state: 'asleep'},
    data: {locked: true, trunk: 'closed'}, ...patch});
  const idle = {wish: undefined, done: null};

  it('the lock\'s action is always primaer, the trunk\'s the outline; the state never recolours a key; '
    + 'unreachable: no action; driving: none', () => {
    const asleep = carKeys(car(), true, idle, idle);
    expect(asleep.map(item => [item.name, item.value, item.offer, item.keyVariant, item.tone, item.disabled]))
      .toEqual([['Døre', 'Låst', 'Lås op', 'primaer', 'calm', false],
        ['Bagagerum', 'Lukket', 'Åbn', 'kant', 'calm', false]]);
    const open = carKeys(car({data: {locked: false, trunk: 'open'}}), true, idle, idle);
    expect(open.map(item => [item.value, item.offer, item.keyVariant, item.tone, item.open, item.args])).toEqual([
      ['Ulåst', 'Lås', 'primaer', 'calm', true, {}], ['Åbent', 'Luk', 'kant', 'calm', true, {direction: 'close'}]]);
    expect(open.map(item => item.sticky)).toEqual(['Lås', 'Luk bagagerum']);
    const lost = carKeys(car({connection: {state: 'unavailable'}}), true, idle, idle);
    expect(lost.every(item => item.disabled && item.offer === null)).toBe(true);
    expect(carKeys(car(), false, idle, idle).every(item => item.disabled)).toBe(true);
    expect(carKeys(car({connection: {state: 'online'}, data: {locked: true, shiftState: 'd'}}), true, idle, idle))
      .toEqual([]);
    // A gear from a car that is not online is no drive.
    expect(carKeys(car({data: {locked: true, shiftState: 'd'}}), true, idle, idle)).toHaveLength(2);
    expect(DRIVING_TEXT).toBe('Kan ikke betjenes mens bilen kører.');
  });

  it('a key\'s glyph and its words come from one observation: an open padlock never stands with »Lås op«, an open '
    + 'trunk never with »Åbn«', () => {
    // [glyph, state, words]: the glyph open (true) or closed, the state VoiceOver says, the action.
    const allowed = new Set(['door|false|Låst|Lås op', 'door|true|Ulåst|Lås', 'door|false|Ukendt|Lås',
      'trunk|false|Lukket|Åbn bagagerum', 'trunk|true|Åbent|Luk bagagerum', 'trunk|false|Ikke meldt|Åbn bagagerum']);
    for (const locked of [true, false, undefined]) {
      for (const trunk of ['open', 'closed', undefined] as const) {
        for (const connection of ['asleep', 'online', 'offline', 'unavailable'] as const) {
          const keys = carKeys(car({connection: {state: connection}, data: {
            ...(locked === undefined ? {} : {locked}), ...(trunk ? {trunk} : {})}}), true, idle, idle);
          for (const item of keys) {
            expect(allowed.has(`${item.id}|${String(item.open)}|${item.state}|${item.label}`)).toBe(true);
            // The amber dot only on what is open.
            expect(item.alert).toBe(item.open);
            // A lock HA has not reported offers only »Lås« (the owner, 3 Dec), while the car can be reached.
            if (item.state === 'Ukendt') {
              expect(item.action).toBe(connection === 'unavailable' ? null : 'lock');
              expect(item.label).toBe('Lås');
              expect(item.alert).toBe(false);
            }
          }
        }
      }
    }
  });

});

describe('the confirmation dialog’s words', () => {
  const pending = (action: VehicleAction, label: string, args: VehicleArgs = {}): PendingConfirmation => ({
    deviceId: 'car', action, args, receivedAt: 0,
    // The worst case: every earlier unlock, lock and trunk still unresolved (the car has not reported them yet).
    confirmation: {token: '0'.repeat(32), expiresAt: 0, action, label, args: {...args}, effects: [],
      nativeWakePossible: true,
      priorUnresolved: {access: ['locked', 'unlocked'], climate: ['on', 'off'], trunk: ['actuate']},
      requiresOverride: action !== 'climateOn'},
  });

  it('one rule: the question, at most one short line, the action; the outline red only when it opens the car', () => {
    expect(confirmContent(pending('unlock', 'Lås op'), true)).toEqual({title: 'Lås bilen op?',
      description: 'Den låses ikke automatisk igen herfra.', cancelLabel: 'Annuller', acceptLabel: 'Lås op',
      acceptVariant: 'fare', acceptDisabled: false});
    expect(confirmContent(pending('rearTrunkToggle', 'Åbn bagagerum', {direction: 'open'}), true)).toMatchObject(
      {title: 'Åbn bagagerummet?', description: '', acceptLabel: 'Åbn bagagerum', acceptVariant: 'fare'});
    expect(confirmContent(pending('rearTrunkToggle', 'Luk bagagerum', {direction: 'close'}), true)).toMatchObject(
      {title: 'Luk bagagerummet?', description: 'Sørg for at ingen står ved bilen.', acceptVariant: 'primaer'});
    expect(confirmContent(pending('climateOn', 'Tænd klima'), false)).toMatchObject(
      {title: 'Tænd klima?', description: '', acceptVariant: 'primaer', acceptDisabled: true});
    // A usually direct action asks only for the earlier request: that is its one line.
    expect(confirmContent(pending('lock', 'Lås bilen'), true)).toMatchObject(
      {title: 'Lås bilen?', description: PRIOR_TEXT, acceptVariant: 'primaer'});
    // An offline car says it may not work, unless the action has its own line (still one line at most).
    expect(confirmContent(pending('rearTrunkToggle', 'Åbn bagagerum', {direction: 'open'}), true, true).description)
      .toBe(OFFLINE_LINE);
    expect(confirmContent(pending('climateOn', 'Tænd klima'), true, true).description).toBe(OFFLINE_LINE);
    expect(confirmContent(pending('unlock', 'Lås op'), true, true).description)
      .toBe('Den låses ikke automatisk igen herfra.');
  });
});

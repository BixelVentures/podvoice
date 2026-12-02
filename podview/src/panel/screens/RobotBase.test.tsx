import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {robotVehicleFake} from '../../lib/ha/fixtures/robot-vehicle';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {choiceLabel, visibleSettingChoices} from '../../screens/robot/model';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';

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
  const view = render(
    <Providers>
      <Shell />
    </Providers>,
  );
  act(() => {
    useNav.getState().push('robot');
  });
  return view;
}

const calls = (service: string) => fake.calls.filter(call => call.service === service);
const view = () => document.getElementById('robot-view') ?? document.body;
const drawer = () => document.getElementById('robot-more') ?? document.body;
const groupLabels = () =>
  [...drawer().querySelectorAll('button')].map(button => button.textContent.trim());

async function openMore() {
  const user = userEvent.setup();
  await user.click(await within(view()).findByRole('button', {name: 'Mere'}));
  return user;
}

describe('Robot: the dock’s actions (Basen)', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
  });

  it('docked: Mere holds Basen in the canvas order; opening it sends nothing', async () => {
    mount();
    await openMore();
    expect(await within(drawer()).findByText('Basen')).toBeTruthy();
    expect(groupLabels()).toEqual(['Vælg seneste tur', 'Tøm støvbeholder', 'Vask moppe', 'Tør moppe',
      'Forstyr ikke · 22.00–08.00']);
    expect(calls('robot_dock')).toEqual([]);
  });

  it('a tap is sent once from the state seen; the dock’s switch is its proof, then only its stop', async () => {
    mount();
    const user = await openMore();
    await user.click(await within(drawer()).findByRole('button', {name: 'Vask moppe'}));
    expect(calls('robot_dock')).toHaveLength(1);
    expect(calls('robot_dock')[0]?.data).toEqual({entity_id: 'vacuum.qrevo', operation: 'wash_start',
      expected_state: 'docked'});
    // HA's switch turned on: the dock washes, and one action at a time means only its stop (amber, first).
    await user.click(await within(view()).findByRole('button', {name: 'Mere'}));
    expect(await within(drawer()).findByText('Basen · vasker moppen')).toBeTruthy();
    const stop = within(drawer()).getByRole('button', {name: 'Stop moppevask'});
    expect(stop.className).toContain('bg-pv-notice-action');
    expect(within(drawer()).queryByRole('button', {name: 'Tøm støvbeholder'})).toBeNull();
    await user.click(stop);
    expect(calls('robot_dock').map(call => call.data.operation)).toEqual(['wash_start', 'wash_stop']);
    await waitFor(() => {
      expect(fake.hass.states['switch.qrevo_dock_mop_washing']?.state).toBe('off');
    });
    expect(commands.store.getState().wishes['vacuum.qrevo:dock']).toBeUndefined();
  });

  it('a double tap on a dock action sends it once', async () => {
    mount();
    const user = await openMore();
    fake.mode = 'silent';
    const wash = await within(drawer()).findByRole('button', {name: 'Vask moppe'});
    await user.click(wash);
    if (wash.isConnected) await user.click(wash);
    else {
      await user.click(await within(view()).findByRole('button', {name: 'Mere'}));
      const again = within(drawer()).queryByRole('button', {name: 'Vask moppe'});
      if (again) await user.click(again);
    }
    expect(calls('robot_dock')).toHaveLength(1);
  });

  it('away from the dock, with a dock error, or without HA’s dock switches there is no Basen', async () => {
    mount(hass => {
      hass.patch('vacuum.qrevo', 'cleaning');
    });
    await openMore();
    await within(drawer()).findByText('Rengøring');
    expect(within(drawer()).queryByText('Basen')).toBeNull();
    act(() => {
      fake.patch('vacuum.qrevo', 'docked');
      fake.patch('sensor.qrevo_dock_error', 'duct_blockage');
    });
    await waitFor(() => {
      expect(within(view()).queryByText('Basen')).toBeNull();
    });
    act(() => {
      fake.patch('sensor.qrevo_dock_error', 'ok');
    });
    expect(await within(drawer()).findByText('Basen')).toBeTruthy();
    act(() => {
      robotVehicleFake(fake).dock = false;
      fake.patch('vacuum.qrevo', 'docked', {friendly_name: 'Qrevo'});
    });
    await waitFor(() => {
      expect(within(drawer()).queryByText('Basen')).toBeNull();
    });
    expect(calls('robot_dock')).toEqual([]);
  });

  it('a refusal is said in the hero and never resent', async () => {
    mount();
    const user = await openMore();
    fake.mode = 'refuse';
    await user.click(await within(drawer()).findByRole('button', {name: 'Tøm støvbeholder'}));
    expect(await within(view()).findByText('Home Assistant tillader ikke handlingen')).toBeTruthy();
    expect(calls('robot_dock')).toHaveLength(1);
  });
});

describe('Robot: Forstyr ikke', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
  });

  async function openDnd() {
    const user = await openMore();
    await user.click(await within(drawer()).findByRole('button', {name: 'Forstyr ikke · 22.00–08.00'}));
    return {user, sheet: await screen.findByRole('dialog', {name: 'Forstyr ikke'})};
  }

  it('the sheet shows HA’s switch and times; the switch is sent once from the value seen', async () => {
    mount();
    const {user, sheet} = await openDnd();
    const power = within(sheet).getByRole('switch', {name: 'Slå Forstyr ikke fra'});
    expect((power as HTMLInputElement).checked).toBe(true);
    expect(within(sheet).getByText('22.00')).toBeTruthy();
    expect(within(sheet).getByText('08.00')).toBeTruthy();
    await user.click(power);
    expect(calls('robot_dnd')).toHaveLength(1);
    expect(calls('robot_dnd')[0]?.data).toEqual({entity_id: 'vacuum.qrevo', enabled: false, expected_enabled: true});
    expect(await within(sheet).findByText('Fra', {selector: '[aria-live]'})).toBeTruthy();
    await waitFor(() => {
      expect(fake.hass.states['switch.qrevo_forstyr_ikke']?.state).toBe('off');
    });
  });

  it('the window is stepped in half hours and saved once, start and end together', async () => {
    mount();
    const {user, sheet} = await openDnd();
    const save = within(sheet).getByRole('button', {name: 'Gem tidsrum'});
    expect(save.hasAttribute('disabled')).toBe(true);
    await user.click(within(sheet).getByRole('button', {name: 'Fra en halv time senere'}));
    await user.click(within(sheet).getByRole('button', {name: 'Til en halv time tidligere'}));
    expect(calls('robot_dnd')).toEqual([]);
    expect(within(sheet).getByText('22.30')).toBeTruthy();
    expect(within(sheet).getByText('07.30')).toBeTruthy();
    await user.click(save);
    expect(calls('robot_dnd')).toHaveLength(1);
    expect(calls('robot_dnd')[0]?.data).toEqual({entity_id: 'vacuum.qrevo', start: '22:30', expected_start: '22:00',
      end: '07:30', expected_end: '08:00'});
    await waitFor(() => {
      expect(fake.hass.states['time.qrevo_dnd_end']?.state).toBe('07:30:00');
    });
    expect(within(sheet).getByText('22.30')).toBeTruthy();
    expect(commands.store.getState().wishes['vacuum.qrevo:dnd:window']).toBeUndefined();
  });

  it('without HA’s DND switch Mere offers no Forstyr ikke', async () => {
    mount(hass => {
      robotVehicleFake(hass).dnd = false;
    });
    await openMore();
    await within(drawer()).findByText('Basen');
    expect(within(drawer()).queryByText('Indstillinger')).toBeNull();
  });
});

describe('Robot: Vandmængde', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
  });

  it('shows only the levels the robot reports, as Green’s Qrevo reports them', () => {
    const option = {settingKey: 'mop_intensity'};
    const green = ['off', 'low', 'medium', 'high', 'custom_water_flow', 'custom'].map(id => ({id, label: id}));
    expect(visibleSettingChoices(option, green).map(choice => choiceLabel(option, choice))).toEqual(
      ['Lav', 'Mellem', 'Høj'],
    );
  });

  it('while it cleans, a level is set once on the robot’s own select; Extreme as the old screen sent it', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('vacuum.qrevo', 'cleaning');
    });
    const water = await within(view()).findByRole('radiogroup', {name: 'Vandmængde'});
    expect(within(water).getAllByRole('radio').map(radio => radio.textContent)).toEqual(
      ['Lav', 'Mellem', 'Høj', 'Extreme']);
    expect(within(water).getByRole('radio', {name: 'Mellem'}).getAttribute('aria-checked')).toBe('true');
    await user.click(within(water).getByRole('radio', {name: 'Høj'}));
    expect(calls('robot_setting')).toHaveLength(1);
    expect(calls('robot_setting')[0]?.data).toMatchObject({key: 'mop_intensity', value: 'high',
      setting_entity_id: 'select.qrevo_mop_intensity', expected_current: 'medium'});
    await waitFor(() => {
      expect(within(water).getByRole('radio', {name: 'Høj'}).getAttribute('aria-checked')).toBe('true');
    });
    await waitFor(() => {
      expect(commands.store.getState().wishes['vacuum.qrevo:setting:mop_intensity']).toBeUndefined();
    });
    // Extreme is the integration's (custom water flow, then the robot's distance 60); HA's select then shows
    // custom_water_flow and the read says Extreme.
    await user.click(within(water).getByRole('radio', {name: 'Extreme'}));
    expect(calls('robot_setting')[1]?.data).toMatchObject({key: 'mop_intensity', value: 'extreme',
      expected_current: 'high'});
    await waitFor(() => {
      expect(within(water).getByRole('radio', {name: 'Extreme'}).getAttribute('aria-checked')).toBe('true');
    });
  });
});

describe('Robot: the old screen’s remaining facts', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
  });

  it('Vedligehold has the dock’s brush and filter; what is due is red on its bar, with no count', async () => {
    mount();
    const care = await within(view()).findByRole('region', {name: 'Vedligehold'});
    expect(within(care).getByRole('meter', {name: 'Dockbørste: 250 t'})).toBeTruthy();
    expect(within(care).getByRole('meter', {name: 'Dockfilter: Nu'})).toBeTruthy();
    // Filter (12 of 150 t), Sensorer (2 of 30 t) and Dockfilter are due; the bars say so, no »3 påmindelser«.
    expect(within(care).queryByText(/påmindelse/)).toBeNull();
  });

  it('Seneste hændelser has the robot’s own last start, also one from the Roborock app', async () => {
    mount();
    const events = await within(view()).findByRole('region', {name: 'Seneste hændelser'});
    expect(within(events).getAllByText('Senest startet').length).toBeGreaterThan(0);
    expect(within(events).getByText('Senest afsluttet')).toBeTruthy();
  });

  it('a running trip says its repeat; a fault without a known cause says where to look', async () => {
    mount(hass => {
      hass.patch('vacuum.qrevo', 'cleaning');
    });
    expect(await within(view()).findByText('Stueplan · 2 af 3 valgt · Antal gange · 2 gange')).toBeTruthy();
    act(() => {
      fake.patch('vacuum.qrevo', 'error');
    });
    expect(await within(view()).findByText('Åbn Roborock-appen for at se fejlen og få hjælp.')).toBeTruthy();
  });
});

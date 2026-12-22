import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {robotVehicleFake} from '../../lib/ha/fixtures/robot-vehicle';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {useRobotChoice} from './Robot';
import type {RobotCleaning, SettingKey} from '../../lib/ha/robot';
import {segmentWidth} from '../../ui';
import {choiceSlots, useRobotDraft} from './robot-cleaning';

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

const view = () => document.getElementById('robot-view') ?? document.body;
// A level rail (Type, Sugeevne, Antal gange …): a radiogroup named by its label.
const rail = (name: string) => within(view()).getByRole('radiogroup', {name});
const calls = (service: string) => fake.calls.filter(call => call.service === service);
const rooms = () => within(view()).findByRole('group', {name: 'Vælg rum'});

describe('Robot on HA: rooms, settings, recipes and the journal', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    useRobotDraft.setState({drafts: {}});
    useRobotChoice.setState({entityId: null});
  });

  it('S1: the page reads Robot on start, so the first open shows the robot, never »Henter aktuel betjening…«', async () => {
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
    transport.setPanel(FAKE_PANEL);
    transport.setHass(fake.hass);
    transport.resync();
    render(
      <Providers>
        <Shell />
      </Providers>,
    );
    // Hjem only: both of Robot's reads are made without the screen.
    await waitFor(() => {
      expect(calls('robot_cleaning_state')).toHaveLength(1);
    });
    expect(document.getElementById('robot-view')).toBeNull();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    act(() => {
      useNav.getState().push('robot');
    });
    // The first frame of the screen already has the rooms.
    expect(within(view()).queryByText('Henter aktuel betjening…')).toBeNull();
    expect(within(view()).getByRole('group', {name: 'Vælg rum'})).toBeTruthy();
  });

  it('shows the floor’s rooms and the settings HA has, with the old screen’s words', async () => {
    mount();
    const list = await rooms();
    expect(within(list).getAllByRole('button').map(button => button.textContent)).toEqual([
      'Entré',
      'Køkkenalrum',
      'Stue',
    ]);
    expect(within(view()).getByText('Stueplan · 0 af 3 valgt')).toBeTruthy();
    const type = within(view()).getByRole('group', {name: 'Type'});
    expect(within(type).getByRole('button', {name: 'Støvsug og vask'}).getAttribute('aria-pressed')).toBe('true');
    const suction = within(view()).getByRole('radiogroup', {name: 'Sugeevne'});
    expect(within(suction).getByRole('radio', {name: 'Balanceret'}).getAttribute('aria-checked')).toBe('true');
    expect(within(view()).getByRole('radiogroup', {name: 'Vandmængde'})).toBeTruthy();
    expect(within(view()).getByRole('radiogroup', {name: 'Rute'})).toBeTruthy();
    // G7 ruling: Start is never held back by a choice below the fold. With no room chosen it cleans every room of
    // the floor, Antal gange stands at 1, and choosing a room narrows the offer.
    const start = within(view()).getByRole('button', {name: 'Start · alle rum'});
    expect(start.hasAttribute('disabled')).toBe(false);
    expect(within(rail('Antal gange')).getByRole('radio', {name: '1×'}).getAttribute('aria-checked')).toBe('true');
    await userEvent.setup().click(within(list).getByRole('button', {name: 'Stue'}));
    expect(within(view()).getByText('Stueplan · 1 af 3 valgt')).toBeTruthy();
    await userEvent.setup().click(within(view()).getByRole('button', {name: 'Start i Stue'}));
    expect(calls('robot_start')[0]?.data).toMatchObject({area_ids: ['stue'], repeat: 1});
  });

  it('Start sends the chosen rooms, repeat and settings once, from the offer the user saw', async () => {
    const user = userEvent.setup();
    mount();
    const list = await rooms();
    await user.click(within(list).getByRole('button', {name: 'Køkkenalrum'}));
    await user.click(within(list).getByRole('button', {name: 'Stue'}));
    await user.click(within(rail('Antal gange')).getByRole('radio', {name: '2×'}));
    await user.click(within(rail('Sugeevne')).getByRole('radio', {name: 'Turbo'}));
    // The draft is not sent: nothing reaches HA before Start.
    expect(calls('robot_setting')).toHaveLength(0);
    await user.click(within(view()).getByRole('button', {name: 'Start · 2 rum'}));
    expect(calls('robot_start')).toHaveLength(1);
    expect(calls('robot_start')[0]?.data).toMatchObject({
      entity_id: 'vacuum.qrevo',
      area_ids: ['kokken', 'stue'],
      repeat: 2,
      settings: {cleaning_mode: 'vac_and_mop', mop_intensity: 'medium', mop_mode: 'standard', suction: 'turbo'},
      expected_state: 'docked',
      revision: 'a'.repeat(64),
    });
    expect(calls('robot_start')[0]?.data.recipe_id).toBeUndefined();
    // The integration pushes the robot's room as soon as it cleans (podvoice/robot_subscribe), no poll in between.
    const hero = within(view());
    expect(await hero.findByText(/^I Køkken · /, {}, {timeout: 3000})).toBeTruthy();
    await waitFor(
      () => {
        expect(commands.store.getState().wishes['vacuum.qrevo:start']).toBeUndefined();
      },
      {timeout: 3000},
    );
    expect(calls('robot_start')).toHaveLength(1);
  });

  it('a double tap on Start sends one start: one in flight per robot', async () => {
    const user = userEvent.setup();
    mount();
    const list = await rooms();
    await user.click(within(list).getByRole('button', {name: 'Stue'}));
    fake.mode = 'silent';
    const start = within(view()).getByRole('button', {name: 'Start i Stue'});
    await user.click(start);
    await user.click(start);
    expect(calls('robot_start')).toHaveLength(1);
  });

  it('with nothing chosen, the docked robot’s Start cleans every room once; Mere offers the last trip', async () => {
    const user = userEvent.setup();
    mount();
    await rooms();
    // The docked hero: a primary that starts, and »Mere ▾« beside it (A-Robot oplader).
    const more = within(view()).getByRole('button', {name: 'Mere', expanded: false});
    await user.click(more);
    await user.click(within(view()).getByRole('button', {name: 'Vælg seneste tur'}));
    expect(within(view()).getByText('Stueplan · 2 af 3 valgt')).toBeTruthy();
    expect(within(view()).getByRole('button', {name: 'Start · 2 rum'})).toBeTruthy();
    // »Fravælg alle«: nothing chosen is every room (the trip's 2× stays chosen).
    await user.click(within(view()).getByRole('button', {name: 'Vælg alle'}));
    await user.click(within(view()).getByRole('button', {name: 'Fravælg alle'}));
    await user.click(within(view()).getByRole('button', {name: 'Start · alle rum'}));
    expect(calls('robot_start')).toHaveLength(1);
    expect(calls('robot_start')[0]?.data).toMatchObject({area_ids: ['entre', 'kokken', 'stue'], repeat: 2});
  });

  it('Vælg igen fills the draft from the journal; the start names that recipe', async () => {
    const user = userEvent.setup();
    mount();
    await rooms();
    await user.click(within(view()).getByRole('button', {name: 'Vælg igen'}));
    expect(within(view()).getByRole('button', {name: 'Valgt'})).toBeTruthy();
    expect(within(view()).getByText('Stueplan · 2 af 3 valgt')).toBeTruthy();
    const type = within(view()).getByRole('group', {name: 'Type'});
    expect(within(type).getByRole('button', {name: 'Støvsug'}).getAttribute('aria-pressed')).toBe('true');
    // Vacuum only: water and route do not apply (model.ts irrelevantSetting).
    expect(within(view()).queryByRole('group', {name: 'Vandmængde'})).toBeNull();
    await user.click(within(view()).getByRole('button', {name: 'Start · 2 rum'}));
    expect(calls('robot_start')[0]?.data).toMatchObject({
      area_ids: ['kokken', 'stue'],
      repeat: 2,
      recipe_id: '1'.repeat(32),
    });
    expect((calls('robot_start')[0]?.data.settings as Record<string, string>).suction).toBe('turbo');
  });

  it('Seneste ture has one line per trip; Vælg igen and Start repeat the latest recipe as it was', async () => {
    const user = userEvent.setup();
    mount();
    await rooms();
    const events = within(view()).getByRole('region', {name: 'Seneste ture'});
    // The panel's start, and the robot's own trip that finished later: only that one says its area and its time.
    expect(within(events).getByText('Køkkenalrum og Stue')).toBeTruthy();
    expect(within(events).getByText(/^I (dag|går) \d\d\.\d\d · 2 gange$/)).toBeTruthy();
    expect(within(events).getAllByText(/m²/)).toHaveLength(1);
    expect(events.querySelectorAll('[data-event-row]')).toHaveLength(2);
    await user.click(within(events).getByRole('button', {name: 'Vælg igen'}));
    await user.click(within(view()).getByRole('button', {name: 'Start · 2 rum'}));
    expect(calls('robot_start')).toHaveLength(1);
    expect(calls('robot_start')[0]?.data).toMatchObject({
      area_ids: ['kokken', 'stue'],
      repeat: 2,
      settings: {cleaning_mode: 'vacuum', suction: 'turbo'},
      recipe_id: '1'.repeat(32),
    });
  });

  it('the journal lists the last starts; a recipe from another floor is not offered', async () => {
    mount(hass => {
      hass.patch('select.qrevo_selected_map', '1. sal');
    });
    const journal = await within(view()).findByRole('region', {name: 'Seneste ture'});
    expect(within(journal).getByText('Rummene er ikke oplyst')).toBeTruthy();
    expect(within(journal).getByText(/ · Stueplan · 2 gange$/)).toBeTruthy();
    expect(within(view()).queryByRole('button', {name: 'Vælg igen'})).toBeNull();
    expect(within(await rooms()).getAllByRole('button').map(button => button.textContent)).toEqual(['Kontor']);
  });

  it('Seneste ture shows 5 at first; »Vis flere« adds 5 and hides when there is no more', async () => {
    const user = userEvent.setup();
    mount(hass => {
      const fake = robotVehicleFake(hass);
      for (let index = 2; index <= 11; index++) {
        fake.journal.push({id: index.toString(16).repeat(32), source: 'panel',
          recordedAt: Date.now() / 1000 - 3600 * index, outcome: 'accepted', mapName: 'Stueplan',
          areaIds: ['stue'], repeat: 1, settings: {}});
      }
    });
    const journal = await within(view()).findByRole('region', {name: 'Seneste ture'});
    const rows = () => journal.querySelectorAll('[data-event-list] > div').length;
    await waitFor(() => {
      expect(rows()).toBe(5);
    });
    await user.click(within(journal).getByRole('button', {name: 'Vis flere'}));
    await waitFor(() => {
      expect(rows()).toBe(10);
    });
    await user.click(within(journal).getByRole('button', {name: 'Vis flere'}));
    await waitFor(() => {
      expect(rows()).toBeGreaterThan(10);
    });
    expect(within(journal).queryByRole('button', {name: 'Vis flere'})).toBeNull();
  });

  it('a refusal from the integration is shown honestly and never resent', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.handle('podvoice.robot_start', () => ({response: {outcome: 'rejected', reason: 'changed_observation'}}));
    });
    await user.click(within(await rooms()).getByRole('button', {name: 'Stue'}));
    await user.click(within(rail('Antal gange')).getByRole('radio', {name: '1×'}));
    const start = within(view()).getByRole('button', {name: 'Start i Stue'});
    await user.click(start);
    expect(
      await within(view()).findByText('Blev afvist · Du kan ikke ændre rengøringen her lige nu.'),
    ).toBeTruthy();
    expect(calls('robot_start')).toHaveLength(1);
    expect(start.hasAttribute('disabled')).toBe(false);
  });

  it('an earlier unknown start blocks the next one and says why', async () => {
    mount(hass => {
      robotVehicleFake(hass).journal.push({
        id: '2'.repeat(32),
        source: 'panel',
        recordedAt: Date.now() / 1000 - 60,
        outcome: 'unknown',
        mapName: 'Stueplan',
        areaIds: ['stue'],
        repeat: 1,
        settings: {},
      });
    });
    await rooms();
    // The hero says why, and the trip itself says that its outcome is unknown.
    expect(within(view()).getByText('Tidligere start er uvis; kontrollér robotten, gentag ikke')).toBeTruthy();
    expect(within(view()).getByText(/ · Ikke bekræftet$/)).toBeTruthy();
    expect(within(view()).getByRole('button', {name: 'Start · alle rum'}).hasAttribute('disabled')).toBe(true);
  });

  it('while the robot cleans, a setting is changed directly: one tap, one podvoice.robot_setting', async () => {
    const user = userEvent.setup();
    mount(hass => {
      hass.patch('vacuum.qrevo', 'cleaning');
    });
    const suction = await within(view()).findByRole('radiogroup', {name: 'Sugeevne'});
    expect(within(view()).queryByRole('group', {name: 'Vælg rum'})).toBeNull();
    await user.click(within(suction).getByRole('radio', {name: 'Turbo'}));
    expect(calls('robot_setting')).toHaveLength(1);
    expect(calls('robot_setting')[0]?.data).toMatchObject({
      entity_id: 'vacuum.qrevo',
      key: 'suction',
      setting_entity_id: 'vacuum.qrevo',
      value: 'turbo',
      expected_current: 'balanced',
    });
    await waitFor(() => {
      expect(fake.hass.states['vacuum.qrevo']?.attributes.fan_speed).toBe('turbo');
    });
    await waitFor(() => {
      expect(commands.store.getState().wishes['vacuum.qrevo:setting:suction']).toBeUndefined();
    });
    expect(within(suction).getByRole('radio', {name: 'Turbo'}).getAttribute('aria-checked')).toBe('true');
  });

  it('the floor is chosen while the robot rests; its rooms follow', async () => {
    const user = userEvent.setup();
    mount();
    await rooms();
    await user.click(within(view()).getByRole('button', {name: 'Vælg etage · Stueplan'}));
    const sheet = await screen.findByRole('dialog', {name: 'Vælg etage'});
    await user.click(within(sheet).getByRole('button', {name: /^1\. sal/}));
    expect(calls('robot_setting')[0]?.data).toMatchObject({key: 'map', value: '1. sal', expected_current: 'Stueplan'});
    await waitFor(async () => {
      expect(within(await rooms()).getAllByRole('button').map(button => button.textContent)).toEqual(['Kontor']);
    });
  });

  it('with one vacuum there is no choice; with two a segmented choice shows the chosen one', async () => {
    const user = userEvent.setup();
    const first = mount();
    await rooms();
    expect(within(view()).queryByRole('radiogroup', {name: 'Robotstøvsuger'})).toBeNull();
    first.unmount();
    mount(hass => {
      robotVehicleFake(hass).secondRobot = true;
    });
    const choice = await within(view()).findByRole('radiogroup', {name: 'Robotstøvsuger'});
    expect(within(choice).getByRole('radio', {name: 'Qrevo'}).getAttribute('aria-checked')).toBe('true');
    await user.click(within(choice).getByRole('radio', {name: 'S8'}));
    expect(await within(view()).findByText('Ingen rum at vælge på denne etage.')).toBeTruthy();
    expect(within(view()).getByRole('region', {name: /^S8: /})).toBeTruthy();
  });

  // The pre-React screen's sub-menus, tested on the real robot: per Type the same options, labels and order, as
  // robot-control-panel.js narrowed Green's Qrevo (productModeChoices), and »Antal gange« once or twice.
  it('each Type shows the old screen’s choices; a Type chosen anew starts at Balanceret, Mellem and Standard', async () => {
    const user = userEvent.setup();
    mount();
    await rooms();
    const labels = (name: string) => within(rail(name)).getAllByRole('radio').map(radio => radio.textContent);
    const shown = (name: string) =>
      !within(view()).getByRole('radiogroup', {name, hidden: true}).closest('[hidden]');
    // Type: three tall tiles over the card (the owner, 6 Dec).
    const typeTile = (name: string) => within(within(view()).getByRole('group', {name: 'Type'}))
      .getByRole('button', {name});
    expect(within(within(view()).getByRole('group', {name: 'Type'})).getAllByRole('button')
      .map(tile => tile.textContent)).toEqual(['Støvsug og vask', 'Støvsug', 'Vask']);
    expect(labels('Antal gange')).toEqual(['1×', '2×']);
    // Støvsug og vask: no Maks.+, no Grundig/Grundig+ route.
    expect(labels('Sugeevne')).toEqual(['Stille', 'Balanceret', 'Turbo', 'Maks.']);
    expect(labels('Vandmængde')).toEqual(['Lav', 'Mellem', 'Høj', 'Extreme']);
    expect(labels('Rute')).toEqual(['Standard', 'Hurtig', 'Tilpasset']);
    expect([shown('Sugeevne'), shown('Vandmængde'), shown('Rute')]).toEqual([true, true, true]);
    await user.click(within(rail('Sugeevne')).getByRole('radio', {name: 'Turbo'}));
    await user.click(within(rail('Antal gange')).getByRole('radio', {name: '2×'}));
    // Støvsug: every suction level, no water.
    await user.click(typeTile('Støvsug'));
    expect(labels('Sugeevne')).toEqual(['Stille', 'Balanceret', 'Turbo', 'Maks.', 'Maks.+']);
    expect(within(rail('Sugeevne')).getByRole('radio', {name: 'Balanceret'}).getAttribute('aria-checked'))
      .toBe('true');
    expect(within(rail('Antal gange')).getByRole('radio', {name: '1×'}).getAttribute('aria-checked')).toBe('true');
    expect(labels('Rute')).toEqual(['Standard', 'Hurtig', 'Tilpasset']);
    expect([shown('Sugeevne'), shown('Vandmængde'), shown('Rute')]).toEqual([true, false, true]);
    // Vask: every route, no suction.
    await user.click(typeTile('Vask'));
    expect(labels('Rute')).toEqual(['Standard', 'Grundig', 'Grundig+', 'Hurtig', 'Tilpasset']);
    expect(labels('Vandmængde')).toEqual(['Lav', 'Mellem', 'Høj', 'Extreme']);
    expect([shown('Sugeevne'), shown('Vandmængde'), shown('Rute')]).toEqual([false, true, true]);
    // Back to Støvsug og vask: its own choices come back.
    await user.click(typeTile('Støvsug og vask'));
    expect(within(rail('Sugeevne')).getByRole('radio', {name: 'Turbo'}).getAttribute('aria-checked')).toBe('true');
    expect(within(rail('Antal gange')).getByRole('radio', {name: '2×'}).getAttribute('aria-checked')).toBe('true');
  });

  it('every choice row has the same segment width: N of the longest row’s slots, left-aligned', async () => {
    mount();
    await rooms();
    const slots = (name: string) => within(view()).getByRole('radiogroup', {name}).getAttribute('data-slots');
    // The longest row on the screen (Sugeevne in Støvsug, Rute in Vask) has 5 options.
    // Type is its own tiles over the card, not a row.
    expect(['Sugeevne', 'Vandmængde', 'Rute', 'Antal gange'].map(slots)).toEqual(['4/5', '4/5', '3/5', '2/5']);
    expect(within(view()).queryByRole('radiogroup', {name: 'Type'})).toBeNull();
  });

  it('the width rule in one helper', () => {
    expect(segmentWidth(2, 4)).toBe('calc((100% - 4px) * 2 / 4 + 4px)');
    expect(segmentWidth(5, 5)).toBe('100%');
    // A 2-of-4 row is half the track: its two segments and one gap are two slots of the same width.
    const track = 804;
    const row = (track - 4) * 2 / 4 + 4;
    const segment = (track - 8 - 3 * 4) / 4;
    expect(row).toBe(2 * segment + 4 + 8);
  });

  it('the hero’s width rule takes the longest row of any Type', () => {
    const row = (key: SettingKey, options: string[]) => ({key, entityId: `select.${key}`, options, current: null});
    const cleaning = {repeat: {min: 1, max: 2}, settings: [
      row('cleaning_mode', ['vacuum', 'vac_and_mop', 'mop']),
      row('mop_intensity', ['low', 'medium', 'high', 'extreme']),
    ]} as unknown as RobotCleaning;
    expect(choiceSlots(cleaning)).toBe(4);
  });

  it('without the add-on its journal is said to be unavailable, the panel’s own still shows', async () => {
    mount(hass => {
      robotVehicleFake(hass).addon = 'addon_unavailable';
    });
    expect(await within(view()).findByText('PodVoice svarer ikke lige nu – prøv igen om et minut')).toBeTruthy();
    expect(within(view()).queryByRole('button', {name: 'Vælg igen'})).toBeNull();
  });
});

describe('the dialog belongs to React Aria', () => {
  it('nothing on the robot screen is a native modal', async () => {
    mount();
    await rooms();
    expect(document.querySelector('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

// The battery in the clock's pocket, through the real Shell: only this iPad, only while it is not charging.
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {wallBatteries} from '../lib/ha/fixtures/wall';
import {updatedWhen} from '../lib/format/updated-label';
import {createFakeHass, entity, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetNav, useNav} from './nav';
import {useScreenSettings} from './screen-settings';
import {Shell} from './Shell';

const STATE = 'sensor.ipad_kokken_battery_state';
const LEVEL = 'sensor.ipad_kokken_battery_level';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) Home Assistant/2026.12.0';

function wall({state = 'Not Charging', level = '72', device = 'device-ipad', at = Date.now(), agent = IPAD,
  attributes = {}, batteries, ids: [stateId, levelId] = [STATE, LEVEL]}: {state?: string; level?: string;
  device?: string; at?: number; agent?: string; attributes?: Record<string, unknown>;
  batteries?: typeof wallBatteries.answer; ids?: [string, string]} = {}) {
  vi.spyOn(globalThis.navigator, 'userAgent', 'get').mockReturnValue(agent);
  const fake = createFakeHass({onChange: hass => { transport.setHass(hass); }});
  const entry = (id: string) => ({entity_id: id, device_id: device, platform: 'mobile_app'});
  wallBatteries.answer = batteries;
  fake.addEntities([entity(stateId, state, attributes, at), entity(levelId, level, {unit_of_measurement: '%'}, at)],
    {[stateId]: entry(stateId), [levelId]: entry(levelId)}, {});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return {fake, ...render(<Providers><Shell /></Providers>)};
}
const HOUR = 3_600_000;
const iso = (at: number) => new Date(at).toISOString();
const battery = (id: string, more = {}) => ({device_id: id, state: STATE, level: LEVEL, reported_at: null, ...more});
const pocket = () => document.querySelector('[data-clock-pocket]');
const shown = () => document.querySelector('[data-battery]')?.getAttribute('data-battery') ?? null;
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 60); }));

beforeEach(() => { resetNav(); useScreenSettings.setState({webDimDeviceId: null}); });
afterEach(() => { useScreenSettings.setState({webDimDeviceId: null}); });

describe('the battery in the clock\'s pocket', () => {
  it('comes when the iPad leaves its charger, turns orange, then red, and goes when it charges again', async () => {
    const {fake} = wall({state: 'Charging'});
    await settle();
    expect(shown()).toBeNull();
    const date = pocket()?.textContent;
    act(() => { fake.patch(STATE, 'Not Charging'); });
    await waitFor(() => { expect(shown()).toBe('72'); });
    expect(pocket()?.textContent).toBe(date);
    expect(document.querySelector('#header-clock')?.getAttribute('aria-label')).toContain('batteri 72 %');
    act(() => { fake.patch(LEVEL, '11'); });
    await waitFor(() => { expect(shown()).toBe('11'); });
    expect(pocket()?.textContent).toBe(date);
    act(() => { fake.patch(LEVEL, '10'); });
    await waitFor(() => { expect(pocket()?.textContent).toContain('10 % strøm'); });
    expect(document.querySelector('[data-battery]')?.getAttribute('class')).toContain('text-pv-battery-low');
    act(() => { fake.patch(LEVEL, '5'); });
    await waitFor(() => { expect(pocket()?.textContent).toContain('5 % strøm'); });
    expect(document.querySelector('[data-battery]')?.getAttribute('class')).toContain('text-pv-danger');
    act(() => { fake.patch(STATE, 'Charging'); });
    await waitFor(() => { expect(shown()).toBeNull(); });
    expect(pocket()?.textContent).toBe(date);
  });

  it('leaves the mini player and the weather where they are', async () => {
    const {container} = wall();
    await waitFor(() => { expect(shown()).toBe('72'); });
    expect(container.querySelector('[data-topbar=weather]')).toBeTruthy();
    act(() => { useNav.getState().push('recipes'); });
    await waitFor(() => { expect(container.querySelector('[data-topbar=right] #mini-player')).toBeTruthy(); });
    expect(shown()).toBe('72');
  });

  it.each([
    ['on another screen than the iPad', {agent: 'Mozilla/5.0 (Macintosh) Chrome/143'}],
    ['for another device', {device: 'device-phone'}],
    ['for a reading hours old', {at: Date.now() - 2 * HOUR}],
    ['for a reading hours old, also by the app\'s last word', {at: Date.now() - 3 * HOUR,
      batteries: [battery('device-ipad', {reported_at: iso(Date.now() - 2 * HOUR)})]}],
    ['when the app sends no battery', {batteries: [battery('device-ipad', {state: null, level: null})]}],
    ['when this user has several iPads', {batteries: [battery('device-old'), battery('device-ipad')]}],
    ['for a reading kept from before a restart', {attributes: {restored: true}}],
    ['without a number', {level: 'unavailable'}],
    ['when full', {state: 'Full'}],
    ['when the app does not say', {state: 'unknown'}],
  ])('is not shown %s', async (_, options) => {
    wall(options);
    await settle();
    expect(pocket()).toBeTruthy();
    expect(shown()).toBeNull();
  });

  it('reads the sensors Home Assistant has for this iPad, whatever they are called', async () => {
    const ids: [string, string] = ['sensor.ipad_battery_state_2', 'sensor.vaeggens_batteri'];
    wall({ids, batteries: [battery('device-ipad', {state: ids[0], level: ids[1]})]});
    await waitFor(() => { expect(shown()).toBe('72'); });
  });

  it('stays while the app still sends a level that has not changed for hours', async () => {
    wall({at: Date.now() - 3 * HOUR, batteries: [battery('device-ipad', {reported_at: iso(Date.now() - 300_000)})]});
    await waitFor(() => { expect(shown()).toBe('72'); });
  });

  it('is shown when this iPad is bound to a registration that is gone (the app was installed again)', async () => {
    useScreenSettings.setState({webDimDeviceId: 'device-gone'});
    wall();
    await waitFor(() => { expect(shown()).toBe('72'); });
  });

  it('of several iPads is the bound one\'s', async () => {
    useScreenSettings.setState({webDimDeviceId: 'device-ipad'});
    wall({batteries: [battery('device-old', {state: null, level: null}), battery('device-ipad')]});
    await waitFor(() => { expect(shown()).toBe('72'); });
  });

  it('is not shown when this iPad is bound to another device', async () => {
    useScreenSettings.setState({webDimDeviceId: 'device-other'});
    wall({batteries: [battery('device-other', {state: null, level: null}), battery('device-ipad')]});
    await settle();
    expect(shown()).toBeNull();
  });

  it('is still found with an older integration, which does not name the sensors', async () => {
    wall({batteries: null});
    await waitFor(() => { expect(shown()).toBe('72'); });
  });
});

describe('»Batteri« under »Om skærmen«', () => {
  const at = Date.now();
  it.each<[string, Parameters<typeof wall>[0]]>([
    ['72 % · på batteri', {}],
    ['72 % · i strøm', {state: 'Charging'}],
    ['100 % · i strøm', {state: 'Full', level: '100'}],
    ['iPad\'en sender ikke batteri til Home Assistant',
      {batteries: [battery('device-ipad', {state: null, level: null})]}],
    ['iPad\'en sender ikke batteri til Home Assistant', {state: 'unavailable', level: 'unavailable'}],
    [`Intet nyt fra iPad'en siden ${updatedWhen(at - 2 * HOUR)}`, {at: at - 2 * HOUR}],
    ['Flere iPads på samme bruger i Home Assistant', {batteries: [battery('device-old'), battery('device-ipad')]}],
    ['Ingen iPad på denne bruger i Home Assistant', {batteries: []}],
    ['Vises kun i Home Assistant-appen på en iPad', {agent: 'Mozilla/5.0 (Macintosh) Chrome/143'}],
  ])('says »%s«', async (text, options) => {
    const user = userEvent.setup();
    wall(options);
    await user.click(screen.getByRole('button', {name: /Skærm og enhed$/}));
    const sheet = within(await screen.findByRole('dialog', {name: 'Skærm og enhed'}));
    await user.click(sheet.getByRole('button', {name: 'Om skærmen'}));
    const about = within(await sheet.findByRole('group', {name: 'Om skærmen'}));
    const value = await about.findByText(text);
    expect(value.previousElementSibling?.textContent).toBe('Batteri');
  });
});

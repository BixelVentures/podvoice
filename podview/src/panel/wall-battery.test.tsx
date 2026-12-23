// The battery in the clock's pocket, through the real Shell: only this iPad, only while it is not charging.
import {act, render, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {createFakeHass, entity, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetNav, useNav} from './nav';
import {useScreenSettings} from './screen-settings';
import {Shell} from './Shell';

const STATE = 'sensor.ipad_kokken_battery_state';
const LEVEL = 'sensor.ipad_kokken_battery_level';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) Home Assistant/2026.12.0';

function wall({state = 'Not Charging', level = '72', device = 'device-ipad', at = Date.now(), agent = IPAD,
  attributes = {}}: {state?: string; level?: string; device?: string; at?: number; agent?: string;
  attributes?: Record<string, unknown>} = {}) {
  vi.spyOn(globalThis.navigator, 'userAgent', 'get').mockReturnValue(agent);
  const fake = createFakeHass({onChange: hass => { transport.setHass(hass); }});
  const entry = (id: string) => ({entity_id: id, device_id: device, platform: 'mobile_app'});
  fake.addEntities([entity(STATE, state, attributes, at), entity(LEVEL, level, {unit_of_measurement: '%'}, at)],
    {[STATE]: entry(STATE), [LEVEL]: entry(LEVEL)}, {});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return {fake, ...render(<Providers><Shell /></Providers>)};
}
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
    ['for an old reading', {at: Date.now() - 86_400_001}],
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

  it('is not shown when this iPad is bound to another device', async () => {
    useScreenSettings.setState({webDimDeviceId: 'device-other'});
    wall();
    await settle();
    expect(shown()).toBeNull();
  });
});

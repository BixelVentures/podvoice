import {afterEach, describe, expect, it, vi} from 'vitest';
import {createFakeHass, entity} from '../lib/ha/ha-fixture';
import {createHaTransport} from '../lib/ha/transport';
import {useIdleHomeOnBattery} from '../lib/motion/idle-home';
import {createQueryClient} from '../lib/query/client';
import {installHeartbeat} from './health';
import {installIdleHome} from './idle-home';
import {useWallTalk} from './wall-talk';

const device = {id: 'registered', slug: 'wall'};
const sensor = 'sensor.wall_battery_state';
const slow = () => useIdleHomeOnBattery.getState();

function panel() {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPad');
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Home Assistant/1');
  const fake = createFakeHass();
  const source = createHaTransport(createQueryClient());
  source.setHass(fake.hass);
  const sent = vi.spyOn(fake.hass, 'callWS').mockResolvedValue({});
  let idle: ReturnType<typeof installIdleHome> = null;
  let screen = 'home', rest = false, opted = true;
  const stop = installHeartbeat({
    source, seconds: () => 600,
    info: () => ({screen, bundle: 'test', room: null, rest, webKiosk: true,
      webDimDeviceId: opted ? device.id : null, webIdleHome: idle?.active() ?? false}),
    subscribeRest: beat => {
      idle = installIdleHome(window, source, () => screen === 'home' && opted && !rest ? device : null, beat);
      return () => { idle?.dispose(); };
    },
  });
  const power = (state: string, id = device.id, age = 0, restored = false) => {
    const hass = fake.hass;
    source.setHass({...hass, states: {...hass.states, [sensor]: entity(sensor, state, {restored}, Date.now() - age)},
      entities: {[sensor]: {entity_id: sensor, device_id: id, platform: 'mobile_app'}}});
    idle?.observe();
  };
  return {
    stop, sent, power,
    last: () => sent.mock.calls.at(-1)?.[0],
    nav: (page: string) => { screen = page; idle?.sync(); },
    ro: (on: boolean) => { rest = on; idle?.sync(true); },
    opt: (on: boolean) => { opted = on; idle?.sync(true); },
  };
}

describe('idle Hjem on an opted-in wall', () => {
  afterEach(() => {
    useWallTalk.setState({phase: 'idle', failure: null}, true);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('releases on first touch after a minute of idle Hjem, preserves Ro and respects opt-out', async () => {
    const {stop, last, sent, ro, nav, opt} = panel();
    try {
      await vi.advanceTimersByTimeAsync(59_999);
      expect(last()).not.toHaveProperty('web_dim_device_id');
      await vi.advanceTimersByTimeAsync(1);
      expect(last()).toMatchObject({web_idle_home: true, web_dim_device_id: device.id, rest: false, visible_s: 60});
      expect(slow()).toBe(false);
      const client = last()?.web_client;
      window.dispatchEvent(new Event('pointerdown'));
      expect(last()).toHaveProperty('web_client', client);
      expect(last()).not.toHaveProperty('web_dim_device_id');
      window.dispatchEvent(new Event('touchstart'));
      expect(sent).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(60_000);
      ro(true);
      expect(last()).toMatchObject({web_idle_home: false, web_dim_device_id: device.id, rest: true});
      await vi.advanceTimersByTimeAsync(60_000);
      expect(last()?.rest).toBe(true);
      ro(false);
      expect(last()).not.toHaveProperty('web_dim_device_id');
      nav('weather');
      await vi.advanceTimersByTimeAsync(61_000);
      expect(last()).not.toHaveProperty('web_dim_device_id');
      nav('home');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(last()?.web_idle_home).toBe(true);
      opt(false);
      await vi.advanceTimersByTimeAsync(61_000);
      expect(last()).not.toHaveProperty('web_dim_device_id');
    } finally { stop(); }
  });

  it('slows motion on the registered battery only and never during a muted conversation', async () => {
    const {stop, last, power} = panel();
    try {
      power('Not Charging');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(slow()).toBe(true);
      power('Charging');
      expect(slow()).toBe(false);
      power('Not Charging', 'another');
      expect(slow()).toBe(false);
      power('not_charging', device.id, 86_400_000);
      expect(slow()).toBe(false);
      power('not_charging', device.id, 0, true);
      expect(slow()).toBe(false);
      power('not_charging');
      expect(slow()).toBe(true);
      useWallTalk.setState({phase: 'listening', muted: true});
      expect(slow()).toBe(false);
      expect(last()).not.toHaveProperty('web_dim_device_id');
      await vi.advanceTimersByTimeAsync(61_000);
      expect(slow()).toBe(false);
      useWallTalk.setState({phase: 'idle'});
      await vi.advanceTimersByTimeAsync(60_000);
      expect(slow()).toBe(true);
    } finally { stop(); }
    expect(slow()).toBe(false);
  });

  it('says whether the app stays on screen when PodView closes, so the light comes back at once', async () => {
    const left = panel();
    left.power('Not Charging');
    await vi.advanceTimersByTimeAsync(60_000);
    left.stop();
    expect(left.last()).toMatchObject({type: 'podvoice/panel_leave', stays: true});
    const reloaded = panel();
    reloaded.power('Not Charging');
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event('pagehide'));
    reloaded.stop();
    expect(reloaded.last()?.type).toBe('podvoice/panel_leave');
    expect(reloaded.last()).not.toHaveProperty('stays');
  });

  it('relinquishes the idle hold on pagehide and requires a fresh visible minute', async () => {
    const {stop, last, power, sent} = panel();
    try {
      power('Not Charging');
      await vi.advanceTimersByTimeAsync(60_000);
      window.dispatchEvent(new Event('pagehide'));
      expect(last()?.type).toBe('podvoice/panel_leave');
      expect(slow()).toBe(false);
      await vi.advanceTimersByTimeAsync(75_000);
      window.dispatchEvent(new Event('pageshow'));
      await vi.advanceTimersByTimeAsync(59_999);
      expect(sent).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(last()?.web_idle_home).toBe(true);
    } finally { stop(); }
  });
});

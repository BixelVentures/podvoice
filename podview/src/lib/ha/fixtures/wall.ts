// The wall's iPad as the Home Assistant Companion app shows it in kiosk mode (installed by createFakeHass): its
// kiosk brightness sensor (%), kiosk mode, SSID sensor and its notify service, which takes `kiosk_set_brightness`
// and reports the new level on the sensor a moment later, as the app does. `wallState.kiosk = false` is the app
// without kiosk mode (its kiosk sensors are disabled, so HA has no brightness). `wallApp.answers = false` is the app
// that takes the notification but never acts on it (notifications not allowed, kiosk commands not accepted, or in the
// background): HA answers 200 and the sensor stays where it was. `podvoice.wall` is the integration's answer: this
// user's own Companion device is the wall, and it keeps Natskærm (on/off, its hours, the night level) and the day
// level.
import type {FakeHass} from '../ha-fixture';
import {entity} from '../ha-fixture';

export const WALL = {
  brightness: 'sensor.ipad_kokken_kiosk_brightness',
  kiosk: 'binary_sensor.ipad_kokken_kiosk_mode',
  ssid: 'sensor.ipad_kokken_ssid',
  notify: 'mobile_app_ipad_kokken',
} as const;

export const wallApp = {answers: true};

/** podvoice.wall's `batteries`: undefined is the wall iPad's own sensors as HA has them, null an older integration. */
export const wallBatteries: {answer: {device_id: string; state: string | null; level: string | null;
  reported_at: string | null}[] | null | undefined} = {answer: undefined};

export function installWallFake(fake: FakeHass): void {
  wallApp.answers = true;
  wallBatteries.answer = undefined;
  const now = Date.now();
  const entry = (entityId: string) => ({entity_id: entityId, device_id: 'device-ipad', platform: 'mobile_app'});
  fake.addEntities([
    entity(WALL.brightness, '70', {friendly_name: 'iPad Kiosk brightness', unit_of_measurement: '%'}, now),
    entity(WALL.kiosk, 'on', {friendly_name: 'iPad Kiosk mode'}, now),
    entity(WALL.ssid, 'Hjemme', {friendly_name: 'iPad SSID'}, now),
  ], {[WALL.brightness]: entry(WALL.brightness), [WALL.kiosk]: entry(WALL.kiosk), [WALL.ssid]: entry(WALL.ssid)},
  {'device-ipad': {id: 'device-ipad', area_id: 'kokken', name: 'Køkken-iPad', model: 'iPad Air'}});
  fake.handle(`notify.${WALL.notify}`, data => {
    const level = (data.data as {level?: unknown} | undefined)?.level;
    if (data.message === 'kiosk_set_brightness' && typeof level === 'number' && wallApp.answers) {
      setTimeout(() => {
        fake.patch(WALL.brightness, String(level));
      }, fake.confirmMs);
    }
    return {context: {id: 'notify'}};
  });
}

export const wallSettings = {autoDim: true, dayBrightness: null as number | null, nightBrightness: 10,
  nightFrom: '21:00', nightUntil: '07:00'};

export function installWallService(fake: FakeHass): void {
  Object.assign(wallSettings, {autoDim: true, dayBrightness: null, nightBrightness: 10, nightFrom: '21:00',
    nightUntil: '07:00'});
  fake.handle('podvoice.wall', data => {
    const from = typeof data.night_from === 'string' ? data.night_from : wallSettings.nightFrom;
    const until = typeof data.night_until === 'string' ? data.night_until : wallSettings.nightUntil;
    // As the integration: a night must begin and end at two different times.
    if (from === until) throw new Error('Natskærmen skal starte og slutte på to forskellige tidspunkter');
    Object.assign(wallSettings, {nightFrom: from, nightUntil: until});
    if (typeof data.auto_dim === 'boolean') wallSettings.autoDim = data.auto_dim;
    if (typeof data.day_brightness === 'number') wallSettings.dayBrightness = data.day_brightness;
    if (typeof data.night_brightness === 'number') wallSettings.nightBrightness = data.night_brightness;
    const present = !!fake.hass.states[WALL.brightness];
    const battery = (id: string) => fake.hass.entities?.[id]?.device_id === 'device-ipad' ? id : null;
    const batteries = wallBatteries.answer === undefined ? [{device_id: 'device-ipad', reported_at: null,
      state: battery('sensor.ipad_kokken_battery_state'), level: battery('sensor.ipad_kokken_battery_level')}]
      : wallBatteries.answer;
    const kiosk = fake.hass.states[WALL.kiosk]?.state === 'on';
    return {response: {ok: true, auto_dim: wallSettings.autoDim, day_brightness: wallSettings.dayBrightness,
      night_brightness: wallSettings.nightBrightness, night_from: wallSettings.nightFrom,
      night_until: wallSettings.nightUntil, kiosk, dims_screen: present && kiosk,
      ...(batteries ? {batteries} : {}),
      web_dim_device_id: present && fake.hass.states[WALL.kiosk]?.state === 'off' ? 'device-ipad' : null,
      device: present ? {slug: 'ipad_kokken', device_id: 'device-ipad', name: 'Køkken-iPad', model: 'iPad Air',
        notify: WALL.notify, brightness: WALL.brightness, kiosk_mode: WALL.kiosk, source: 'user'} : null}};
  });
}

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import * as diagnostics from '../diagnostics/faults';
import {createQueryClient} from '../query/client';
import {CONTRADICT_MS, createCommandStore, NOTICE_MS, WISH_TIMEOUT_MS} from './commands';
import {createFakeHass, entity} from './ha-fixture';
import {cleaningSchema, robotStart, startWishKey} from './robot';
import {lightCommands, powerKey} from './lights';
import {mediaCommands, playKey, skipKey, volumeKey, volumeTolerance} from './media';
import {settleTimerWishes, timerCommands, timerWishKey} from './timers';
import {callService, createHaTransport, readFailure} from './transport';
import {useVehicleConfirm, vehicleCommands} from './vehicle';
import type {VehicleConfirmation} from './vehicle';

const car = {deviceId: 'private-id', entities: {climate: 'climate.private'}};
const confirmation: VehicleConfirmation = {
  token: 'f'.repeat(32), expiresAt: 123, action: 'climateOn', label: 'private', args: {}, effects: [],
  nativeWakePossible: true, priorUnresolved: {}, requiresOverride: false,
};

function setup() {
  const client = createQueryClient();
  const transport = createHaTransport(client);
  const fake = createFakeHass({confirmMs: 100, onChange: hass => {
    transport.setHass(hass);
  }});
  transport.setHass(fake.hass);
  const store = createCommandStore(transport);
  return {fake, store, transport};
}

describe('HA command lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(diagnostics, 'recordFault').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps one accepted mop start pending through dock washing until the vacuum reports cleaning', async () => {
    const {fake, store, transport} = setup();
    const entityId = 'vacuum.qrevo';
    const robot = cleaningSchema.parse({entityId, status: 'observed', state: 'docked'});
    const request = {areaIds: ['stue'], repeat: 2, settings: {cleaning_mode: 'vac_and_mop'}};
    fake.handle('podvoice.robot_start', () => ({response: {outcome: 'accepted'}}));
    const start = () => { robotStart(store)(robot, transport.read(entityId), request); };
    start();
    await vi.advanceTimersByTimeAsync(35_000);
    start();
    expect(fake.calls.filter(c => c.service === 'robot_start')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(113_000);
    expect(store.store.getState().wishes[startWishKey(entityId)]?.phase).toBe('awaiting');
    expect(diagnostics.recordFault).not.toHaveBeenCalled();
    store.reconcile(entity(entityId, 'cleaning', {}, Date.now()), entityId);
    await vi.advanceTimersByTimeAsync(190_000);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([['robot', 'ok', 148_000]]);
    store.dispose();
  });

  it.each([
    ['mop', 'docked', false, 30_000], ['vacuum', 'docked', true, 30_000],
    ['mop', 'idle', true, 30_000], ['mop', 'docked', true, 180_000],
  ] as const)('bounds a %s start from %s (accepted=%s)', async (mode, state, accepted, limit) => {
    const {fake, store} = setup();
    const entityId = 'vacuum.qrevo';
    const robot = cleaningSchema.parse({entityId, status: 'observed', state});
    fake.handle('podvoice.robot_start', () =>
      accepted ? {response: {outcome: 'accepted'}} : new Promise(() => undefined));
    robotStart(store)(robot, entity(entityId, state, {}, Date.now()), {
      areaIds: ['stue'], repeat: 1, settings: {cleaning_mode: mode},
    });
    await vi.advanceTimersByTimeAsync(limit);
    expect(store.store.getState().wishes[startWishKey(entityId)]?.phase).toBe('unknown');
    expect(vi.mocked(diagnostics.recordFault).mock.calls[0]?.slice(0, 3))
      .toEqual(['robot', accepted ? 'unconfirmed' : 'timeout', limit]);
    expect(fake.calls.filter(c => c.service === 'robot_start')).toHaveLength(1);
    store.dispose();
  });

  it('a return during dock preparation cancels the wait and a later trip cannot confirm it', async () => {
    const {fake, store, transport} = setup();
    const entityId = 'vacuum.qrevo';
    const robot = cleaningSchema.parse({entityId, status: 'observed', state: 'docked'});
    fake.handle('podvoice.robot_start', () => ({response: {outcome: 'accepted'}}));
    robotStart(store)(robot, transport.read(entityId), {
      areaIds: ['stue'], repeat: 1, settings: {cleaning_mode: 'mop'},
    });
    await vi.advanceTimersByTimeAsync(35_000);
    store.reconcile(entity(entityId, 'returning', {}, Date.now()), entityId);
    expect(store.store.getState().wishes[startWishKey(entityId)]).toBeUndefined();
    store.reconcile(entity(entityId, 'cleaning', {}, Date.now()), entityId);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(diagnostics.recordFault).not.toHaveBeenCalled();
    store.dispose();
  });

  it('counts a novel transport failure once without a device id or error detail', async () => {
    const {fake, store} = setup();
    fake.handle('light.turn_on', () => Promise.reject(new TypeError('private token')));
    lightCommands(store).power('light.kokken_o', true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.calls).toHaveLength(1);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['light', 'unknown', 0, undefined, {stage: 'command_send', cause: 'type_error'}],
    ]);
    store.dispose();
  });

  it.each([true, false])('closes an unexpected adapter failure once (sync=%s)', async sync => {
    const {store} = setup();
    const call = vi.fn(() => {
      if (sync) throw new RangeError('private token');
      return Promise.reject(new RangeError('private token'));
    });
    store.send({key: 'private', entityId: null, value: 'private', call, confirm: () => false});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(call).toHaveBeenCalledTimes(1);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['command', 'unknown', 0, undefined, {stage: 'command_send', cause: 'range_error'}],
    ]);
    store.dispose();
  });

  it('counts two separate confirmed climate starts, never the confirmation prompt or dismissal', async () => {
    const {fake, store} = setup();
    fake.handle('podvoice.vehicle_command', data => ({response: data.confirmation
      ? {outcome: 'unknown', reason: 'private'}
      : {outcome: 'confirmation_required', confirmation}}));
    const send = vehicleCommands(store);
    for (let attempt = 0; attempt < 2; attempt++) {
      send({car, action: 'climateOn'});
      await vi.advanceTimersByTimeAsync(0);
      expect(useVehicleConfirm.getState().pending?.action).toBe('climateOn');
      useVehicleConfirm.setState({pending: null});
      send({car, action: 'climateOn', confirmation});
      await vi.advanceTimersByTimeAsync(4000);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.calls.filter(c => c.service === 'vehicle_command')).toHaveLength(4);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['vehicle_climate_on', 'unknown_service', 0, undefined, {stage: 'command_reply', cause: 'service'}],
      ['vehicle_climate_on', 'unknown_service', 0, undefined, {stage: 'command_reply', cause: 'service'}],
    ]);
    store.dispose();
  });

  it.each([
    ['unknown', 'low_power_mode_low_soc', 'unknown_low_soc'],
    ['unknown', 'low_power_mode_low_soc_other', 'unknown_service'],
    ['unknown', 'no_response', 'unknown_no_response'],
    ['unknown', 'wake_failed', 'unknown_wake_failed'],
    ['unknown', 'vehicle_offline', 'unknown_vehicle_offline'],
    ['unknown', 'rate_limited', 'unknown_rate_limited'],
    ['unknown', 'missing_scope', 'unknown_policy'],
    ['unknown', 'private', 'unknown_service'],
    ['rejected', 'rate_limited', 'rate_limited'],
    ['rejected', 'access_denied', 'policy'],
    ['rejected', 'refused', 'rejected'],
  ])('keeps climate stop %s distinct for %s and omits the raw error', async (outcome, vehicleError, code) => {
    const {fake, store} = setup();
    fake.handle('podvoice.vehicle_command', () => ({response: {outcome, vehicleError}}));
    vehicleCommands(store)({car, action: 'climateOff'});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['vehicle_climate_off', code, 0, undefined, {stage: 'command_reply', cause: 'service'}],
    ]);
    store.dispose();
  });

  it('separates an unsuccessful confirmation request from an accepted but unobserved command', async () => {
    const {fake, store} = setup();
    fake.handle('podvoice.vehicle_command', data => ({response: data.action === 'temperature'
      ? {outcome: 'accepted'} : {outcome: 'rejected', reason: 'command_pending'}}));
    const send = vehicleCommands(store);
    send({car, action: 'climateOn'});
    await vi.advanceTimersByTimeAsync(0);
    send({car, action: 'temperature', args: {temperature: 19}});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['vehicle_prepare', 'conflict', 0, undefined, {stage: 'command_reply', cause: 'service'}],
      ['vehicle_temperature', 'unconfirmed', 60_000, undefined, {stage: 'command_confirm', cause: 'unobserved'}],
    ]);
    store.dispose();
  });

  it('distinguishes a lost transport response from an unknown result reported by the vehicle service', async () => {
    const {fake, store} = setup();
    const timeout = Object.assign(new Error('private'), {code: 'timeout'});
    fake.handle('podvoice.vehicle_command', () => Promise.reject(timeout));
    vehicleCommands(store)({car, action: 'climateOn', confirmation});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['vehicle_climate_on', 'unknown', 0, undefined, {stage: 'command_send', cause: 'timeout'}],
    ]);
    store.dispose();
  });

  it('uses the same closed vehicle action on successful observation and ignores later state changes', async () => {
    const {fake, store} = setup();
    fake.handle('podvoice.vehicle_command', () => ({response: {outcome: 'accepted'}}));
    vehicleCommands(store)({car, action: 'climateOn', confirmation});
    await vi.advanceTimersByTimeAsync(40);
    const at = new Date().toISOString();
    store.reconcile({
      entity_id: car.entities.climate, state: 'heat_cool', attributes: {}, last_changed: at, last_updated: at,
    }, car.entities.climate);
    store.reconcile(null, car.entities.climate);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([['vehicle_climate_on', 'ok', 40]]);
    store.dispose();
  });

  it('counts only the last volume and the quiet missing effect, without the room or the value', async () => {
    const {fake, store} = setup();
    const media = mediaCommands(store);
    media.volume('media_player.kokkenalrum', 0.3);
    media.volume('media_player.kokkenalrum', 0.4);
    await vi.advanceTimersByTimeAsync(110);
    fake.mode = 'silent';
    media.skip('media_player.kokkenalrum', 'next');
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS + NOTICE_MS);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['volume', 'ok', 100],
      ['skip_next', 'unconfirmed', WISH_TIMEOUT_MS, undefined, {stage: 'command_confirm', cause: 'unobserved'}],
    ]);
  });

  it('counts a refused skip even when another tap already owns the player', async () => {
    const {fake, store} = setup();
    const media = mediaCommands(store);
    const id = 'media_player.kokkenalrum';
    let refuse!: (reason: unknown) => void;
    fake.handle('media_player.media_next_track', () => new Promise((_, fail) => { refuse = fail; }));
    media.skip(id, 'next');
    media.skip(id, 'previous');
    await vi.advanceTimersByTimeAsync(10);
    refuse({code: 'home_assistant_error', message: 'private'});
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[skipKey(id)]?.value).toBe('previous');
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(fake.calls).toHaveLength(2);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['skip_next', 'rejected', 10, undefined, {stage: 'command_send', cause: 'ha_service'}],
      ['skip_previous', 'ok', 100],
    ]);
    store.dispose();
  });

  it('does not count a late skip failure twice after a timeout and another tap', async () => {
    const {fake, store} = setup();
    const media = mediaCommands(store);
    const id = 'media_player.kokkenalrum';
    let refuse!: (reason: unknown) => void;
    fake.handle('media_player.media_next_track', () => new Promise((_, fail) => { refuse = fail; }));
    media.skip(id, 'next');
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    media.skip(id, 'previous');
    refuse({code: 'home_assistant_error', message: 'private'});
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(fake.calls).toHaveLength(2);
    expect(vi.mocked(diagnostics.recordFault).mock.calls.map(call => call[1])).toEqual(['timeout', 'ok']);
    store.dispose();
  });

  it('does not turn timeout and its late refusal into two incidents', async () => {
    const {fake, store} = setup();
    let reject!: (reason: unknown) => void;
    fake.handle('light.turn_on', () => new Promise((_, fail) => { reject = fail; }));
    lightCommands(store).power('light.kokken_o', true);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    reject({code: 'home_assistant_error', message: 'private'});
    await vi.advanceTimersByTimeAsync(NOTICE_MS);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['light', 'timeout', WISH_TIMEOUT_MS, undefined, {stage: 'command_send', cause: 'timeout'}],
    ]);
  });

  it('keeps policy separate from faults and never reports a translated room', async () => {
    const {fake, store} = setup();
    fake.handle('media_player.media_next_track', () => Promise.reject(Object.assign(new Error('Private'), {
      code: 'service_validation_error', translation_domain: 'podconnect',
      translation_key: 'room_action_not_allowed', translation_placeholders: {room: 'Private'},
    })));
    mediaCommands(store).skip('media_player.kokkenalrum', 'next');
    await vi.advanceTimersByTimeAsync(NOTICE_MS);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['skip_next', 'policy', expect.any(Number), undefined, {stage: 'command_send', cause: 'validation'}],
    ]);
  });

  it('shows the wish at once and ends it when HA shows the effect', async () => {
    const {fake, store} = setup();
    const media = mediaCommands(store);
    media.playPause('media_player.kokkenalrum', false);
    expect(store.store.getState().wishes[playKey('media_player.kokkenalrum')]).toMatchObject({
      value: 'paused', phase: 'sending'});
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[playKey('media_player.kokkenalrum')]?.phase).toBe('awaiting');
    await vi.advanceTimersByTimeAsync(100);
    expect(fake.hass.states['media_player.kokkenalrum']?.state).toBe('paused');
    expect(store.store.getState().wishes[playKey('media_player.kokkenalrum')]).toBeUndefined();
  });

  it('never locks: the last tap wins and is sent, an earlier answer no longer counts', async () => {
    const {fake, store} = setup();
    const media = mediaCommands(store);
    media.volume('media_player.kokkenalrum', 0.4);
    media.volume('media_player.kokkenalrum', 0.6);
    expect(fake.calls.map(call => call.data.volume_level)).toEqual([0.4, 0.6]);
    await vi.advanceTimersByTimeAsync(100);
    // HA's 0.4 arrives first: not the wish; then 0.6 confirms it.
    expect(store.store.getState().wishes[volumeKey('media_player.kokkenalrum')]).toBeUndefined();
    expect(fake.hass.states['media_player.kokkenalrum']?.attributes.volume_level).toBe(0.6);
  });

  it('volume: keeps the final 39 while stale reads say 10 and never replays an unconfirmed drag', async () => {
    const {fake, store, transport} = setup();
    const id = 'media_player.kokkenalrum';
    const media = mediaCommands(store);
    fake.mode = 'silent';
    fake.patch(id, null, {volume_level: 0.1});
    for (const level of [0.12, 0.3, 0.39]) {
      media.volume(id, level);
      await vi.advanceTimersByTimeAsync(200);
      fake.patch(id, null, {volume_level: 0.1});
      expect(store.store.getState().wishes[volumeKey(id)]?.value).toBe(level);
    }
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().wishes[volumeKey(id)]).toBeUndefined();
    expect(transport.read(id)?.attributes.volume_level).toBe(0.1);
    expect(fake.calls.map(call => call.data.volume_level)).toEqual([0.12, 0.3, 0.39]);
  });

  it('keeps the connecting PodConnect drag through output recovery, then follows the speaker', async () => {
    const {fake, store, transport} = setup();
    const id = 'media_player.kokkenalrum';
    fake.mode = 'silent';
    fake.patch(id, 'buffering', {volume_level: 0.1, podconnect_revision: 10});
    mediaCommands(store).volume(id, 0.39);
    await vi.advanceTimersByTimeAsync(7200);
    fake.patch(id, 'playing', {volume_level: 0.1, podconnect_revision: 11});
    expect(store.store.getState().wishes[volumeKey(id)]?.value).toBe(0.39);
    fake.patch(id, 'playing', {volume_level: 0.39, podconnect_revision: 11});
    expect(store.store.getState().wishes[volumeKey(id)]).toBeUndefined();
    expect(transport.read(id)?.attributes.volume_level).toBe(0.39);
    expect(fake.calls.map(call => call.data.volume_level)).toEqual([0.39]);
  });

  it('volume: returning to 10 during a drag is not confirmed by the old cached 10', async () => {
    const {fake, store, transport} = setup();
    const id = 'media_player.kokkenalrum';
    const media = mediaCommands(store);
    fake.mode = 'silent';
    fake.patch(id, null, {volume_level: 0.1});
    for (const level of [0.12, 0.3, 0.39, 0.1]) {
      media.volume(id, level);
      await vi.advanceTimersByTimeAsync(200);
    }
    // A playback position push still carries the old level and proves nothing about the drag.
    fake.patch(id, null, {media_position: 20});
    for (const level of [0.12, 0.3, 0.39]) {
      fake.patch(id, null, {volume_level: level});
      const wish = store.store.getState().wishes[volumeKey(id)];
      expect(wish?.value ?? transport.read(id)?.attributes.volume_level).toBe(0.1);
    }
    fake.patch(id, null, {volume_level: 0.1});
    expect(store.store.getState().wishes[volumeKey(id)]).toBeUndefined();
    expect(fake.calls.map(call => call.data.volume_level)).toEqual([0.12, 0.3, 0.39, 0.1]);
  });

  it('volume: a late refusal of 12 cannot cancel 39, and an external change after 39 is shown', async () => {
    const {fake, store, transport} = setup();
    const id = 'media_player.kokkenalrum';
    const media = mediaCommands(store);
    fake.patch(id, null, {volume_level: 0.1});
    let refuse: () => void = () => undefined;
    fake.handle('media_player.volume_set', data => data.volume_level === 0.12
      ? new Promise((_, reject) => {
        refuse = () => {
          reject(Object.assign(new Error('Service not allowed'), {code: 'not_allowed'}));
        };
      })
      : {});
    for (const level of [0.12, 0.3, 0.39]) media.volume(id, level);
    await vi.advanceTimersByTimeAsync(0);
    refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[volumeKey(id)]?.value).toBe(0.39);
    fake.patch(id, null, {volume_level: 0.39});
    expect(store.store.getState().wishes[volumeKey(id)]).toBeUndefined();
    fake.patch(id, null, {volume_level: 0.1});
    expect(transport.read(id)?.attributes.volume_level).toBe(0.1);
    expect(fake.calls.map(call => call.data.volume_level)).toEqual([0.12, 0.3, 0.39]);
  });

  it('turns an unconfirmed wish into an honest unknown and never resends it', async () => {
    const {fake, store} = setup();
    fake.mode = 'silent';
    lightCommands(store).power('light.kokken_o', true);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().wishes[powerKey('light.kokken_o')]?.phase).toBe('unknown');
    expect(fake.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(NOTICE_MS);
    expect(store.store.getState().wishes[powerKey('light.kokken_o')]).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });

  it('does not treat a cached entity at wake as fresh evidence for an unknown command', async () => {
    const {fake, store, transport} = setup();
    fake.mode = 'silent';
    const id = 'light.kokken_o';
    lightCommands(store).power(id, true);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().wishes[powerKey(id)]?.phase).toBe('unknown');
    transport.resync();
    expect(store.store.getState().wishes[powerKey(id)]?.phase).toBe('unknown');
    fake.patch(id, 'on');
    expect(store.store.getState().wishes[powerKey(id)]).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });

  it('shows HA refusal as rejected and lets the next tap through', async () => {
    const {fake, store} = setup();
    fake.mode = 'refuse';
    const lights = lightCommands(store);
    lights.power('light.kokken_o', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[powerKey('light.kokken_o')]).toMatchObject({phase: 'rejected'});
    fake.mode = 'confirm';
    lights.power('light.kokken_o', true);
    expect(store.store.getState().wishes[powerKey('light.kokken_o')]?.phase).toBe('sending');
    await vi.advanceTimersByTimeAsync(100);
    expect(store.store.getState().wishes[powerKey('light.kokken_o')]).toBeUndefined();
    expect(fake.calls).toHaveLength(2);
  });

  it('a refusal stays while other news of the entity arrives, and ends when what was asked for happens', async () => {
    const {fake, store} = setup();
    fake.mode = 'refuse';
    const id = 'light.kokken_loft';
    lightCommands(store).power(id, false);
    await vi.advanceTimersByTimeAsync(0);
    fake.patch(id, 'on', {brightness: 91});
    expect(store.store.getState().wishes[powerKey(id)]?.phase).toBe('rejected');
    expect(store.store.getState().outcomes[powerKey(id)]).toMatchObject({value: false, as: 'rejected'});
    fake.patch(id, 'off');
    expect(store.store.getState().wishes[powerKey(id)]).toBeUndefined();
    expect(store.store.getState().outcomes[powerKey(id)]?.as).toBe('confirmed');
  });

  it('remembers how the last press ended until the next one, also when the answer never came', async () => {
    const {fake, store} = setup();
    const lights = lightCommands(store);
    const ended = () => store.store.getState().outcomes[powerKey('light.kokken_o')]?.as;
    lights.power('light.kokken_o', true);
    expect(ended()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(ended()).toBe('confirmed');
    fake.mode = 'silent';
    lights.power('light.kokken_o', false);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS + NOTICE_MS);
    expect(ended()).toBe('unknown');
    fake.mode = 'drop';
    mediaCommands(store).playPause('media_player.kokkenalrum', false);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().outcomes[playKey('media_player.kokkenalrum')]?.as).toBe('quiet');
  });

  it('a lamp turned off and on again: the late report of the first tap never shows over the second', async () => {
    const {fake, store} = setup();
    const id = 'light.kokken_loft';
    const lights = lightCommands(store);
    fake.confirmMs = 100;
    lights.power(id, false);
    await vi.advanceTimersByTimeAsync(60);
    lights.power(id, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[powerKey(id)]).toMatchObject({value: true, phase: 'awaiting'});
    await vi.advanceTimersByTimeAsync(41);
    expect(fake.hass.states[id]?.state).toBe('off');
    expect(store.store.getState().wishes[powerKey(id)]?.value).toBe(true);
    await vi.advanceTimersByTimeAsync(60);
    expect(store.store.getState().wishes[powerKey(id)]).toBeUndefined();
    expect(fake.hass.states[id]?.state).toBe('on');
  });

  it('a home that never shows the step between two taps ends the last one as done, not unknown', async () => {
    const {fake, store} = setup();
    fake.mode = 'silent';
    const id = 'light.kokken_loft';
    lightCommands(store).power(id, false);
    lightCommands(store).power(id, true);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().wishes[powerKey(id)]).toBeUndefined();
    expect(store.store.getState().outcomes[powerKey(id)]?.as).toBe('confirmed');
  });

  it('ends at once when the effect is already shown (play while playing)', async () => {
    const {store} = setup();
    mediaCommands(store).playPause('media_player.kokkenalrum', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[playKey('media_player.kokkenalrum')]).toBeUndefined();
  });

  it('play state: a read from before the tap never ends or flips the wish, not even past CONTRADICT_MS', async () => {
    const {fake, store} = setup();
    const key = playKey('media_player.kokkenalrum');
    const before = new Date(Date.now() - 1000).toISOString();
    fake.mode = 'silent';
    mediaCommands(store).playPause('media_player.kokkenalrum', false);
    await vi.advanceTimersByTimeAsync(0);
    // HA's own write agrees, but the engine read it before the tap: held, not busy.
    fake.patch('media_player.kokkenalrum', 'paused', {media_position_updated_at: before});
    expect(store.store.getState().wishes[key]?.phase).toBe('held');
    fake.patch('media_player.kokkenalrum', 'playing', {media_position_updated_at: before});
    await vi.advanceTimersByTimeAsync(1000);
    fake.patch('media_player.kokkenalrum', 'buffering', {media_position_updated_at: before});
    await vi.advanceTimersByTimeAsync(CONTRADICT_MS + 100);
    expect(store.store.getState().wishes[key]).toMatchObject({phase: 'held', value: 'paused'});
    // The first read after the tap agrees: the wish ends, the key shows the engine's paused.
    fake.patch('media_player.kokkenalrum', 'paused', {media_position_updated_at: new Date().toISOString()});
    expect(store.store.getState().wishes[key]).toBeUndefined();
  });

  it('play state: a newer contradicting read (someone resumed elsewhere) is shown once it held CONTRADICT_MS',
    async () => {
      const {fake, store} = setup();
      const key = playKey('media_player.kokkenalrum');
      // The playing the page shows was read well before the tap.
      await vi.advanceTimersByTimeAsync(1000);
      fake.mode = 'silent';
      mediaCommands(store).playPause('media_player.kokkenalrum', false);
      await vi.advanceTimersByTimeAsync(100);
      fake.patch('media_player.kokkenalrum', 'playing', {media_position_updated_at: new Date().toISOString()});
      await vi.advanceTimersByTimeAsync(CONTRADICT_MS - 100);
      expect(store.store.getState().wishes[key]?.value).toBe('paused');
      await vi.advanceTimersByTimeAsync(100);
      expect(store.store.getState().wishes[key]).toBeUndefined();
      expect(CONTRADICT_MS + 100).toBeLessThan(WISH_TIMEOUT_MS);
    });

  it('play state: a held wish the engine never re-reads ends quietly, never as unknown', async () => {
    const {fake, store} = setup();
    const key = playKey('media_player.kokkenalrum');
    fake.mode = 'silent';
    mediaCommands(store).playPause('media_player.kokkenalrum', false);
    await vi.advanceTimersByTimeAsync(0);
    fake.patch('media_player.kokkenalrum', 'paused', {media_position_updated_at: new Date(0).toISOString()});
    expect(store.store.getState().wishes[key]?.phase).toBe('held');
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().wishes[key]).toBeUndefined();
    expect(diagnostics.recordFault).not.toHaveBeenCalled();
  });

  it('a lost connection mid-call leaves the outcome unknown', async () => {
    const {fake, store} = setup();
    fake.mode = 'drop';
    lightCommands(store).power('light.kokken_o', true);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().wishes[powerKey('light.kokken_o')]?.phase).toBe('unknown');
  });

  it('a call without a link is »not sent«, never »unknown«, and never reaches HA', async () => {
    const {fake, store, transport} = setup();
    fake.setConnected(false);
    expect(await callService({domain: 'light', service: 'turn_on', entityId: 'light.kokken_o'}, transport)).toEqual({
      ok: false, outcome: 'not_sent', reason: 'not_connected'});
    lightCommands(store).power('light.kokken_o', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[powerKey('light.kokken_o')]?.phase).toBe('not_sent');
    expect(fake.calls).toHaveLength(0);
  });

  it('reads the websocket library\'s numeric connection-lost error as not sent, an in-flight loss as unknown', () => {
    expect(readFailure(3)).toEqual({outcome: 'not_sent', reason: 'not_connected'});
    expect(readFailure(1)).toEqual({outcome: 'not_sent', reason: 'not_connected'});
    expect(readFailure({code: 3, message: 'Connection lost'})).toEqual({outcome: 'unknown', reason: 'timeout'});
  });

  it.each([
    ['idle', {media_content_id: null, media_title: null, media_artist: null}],
    ['playing', {media_content_id: null}],
    ['playing', {media_title: 'Updated title'}],
  ] as const)('skip: no false success on %s and %j before a refusal', async (state, attributes) => {
    const {fake, store} = setup();
    const id = 'media_player.kokkenalrum';
    let refuse!: (reason: unknown) => void;
    fake.handle('media_player.media_next_track', () => new Promise((_, fail) => { refuse = fail; }));
    mediaCommands(store).skip(id, 'next');
    await vi.advanceTimersByTimeAsync(10);
    fake.patch(id, state, attributes);
    await vi.advanceTimersByTimeAsync(20);
    refuse({code: 'home_assistant_error', message: 'private'});
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(1);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['skip_next', 'rejected', 30, undefined, {stage: 'command_send', cause: 'ha_service'}],
    ]);
    expect(store.store.getState().wishes[skipKey(id)]?.phase).toBe('rejected');
    store.dispose();
  });

  it.each([true, false])('keeps an early track change visible and counts its delayed reply once (ok=%s)', async ok => {
    const {fake, store} = setup();
    const id = 'media_player.kokkenalrum';
    let finish!: () => void;
    fake.handle('media_player.media_previous_track', () => new Promise((resolve, reject) => {
      finish = () => {
        if (ok) resolve({});
        else reject(Object.assign(new Error('private'), {code: 'home_assistant_error'}));
      };
    }));
    mediaCommands(store).skip(id, 'previous');
    await vi.advanceTimersByTimeAsync(80);
    fake.patch(id, 'playing', {media_content_id: 'spotify:track:changed'});
    expect(store.store.getState().wishes[skipKey(id)]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(920);
    finish();
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(fake.calls).toHaveLength(1);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual(ok
      ? [['skip_previous', 'ok', 80]]
      : [['skip_previous', 'rejected', 1000, undefined, {stage: 'command_send', cause: 'ha_service'}]]);
    expect(store.store.getState().wishes[skipKey(id)]).toBeUndefined();
    store.dispose();
  });

  it('keeps the first skip deadline separate from the next tap and ignores a late duplicate reply', async () => {
    const {fake, store} = setup();
    const id = 'media_player.kokkenalrum';
    let refuse!: (reason: unknown) => void;
    fake.handle('media_player.media_previous_track', () => new Promise((_, reject) => { refuse = reject; }));
    const media = mediaCommands(store);
    media.skip(id, 'previous');
    fake.patch(id, 'playing', {media_content_id: 'spotify:track:changed'});
    await vi.advanceTimersByTimeAsync(500);
    media.skip(id, 'next');
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    refuse({code: 'home_assistant_error', message: 'private'});
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toHaveLength(2);
    expect(vi.mocked(diagnostics.recordFault).mock.calls).toEqual([
      ['skip_next', 'ok', 100],
      ['skip_previous', 'timeout', WISH_TIMEOUT_MS, undefined, {stage: 'command_send', cause: 'timeout'}],
    ]);
    store.dispose();
  });

  it('skip: accepts a new title on a player without track ids', () => {
    const {fake, store} = setup();
    const id = 'media_player.kokkenalrum';
    fake.patch(id, 'playing', {media_content_id: null});
    mediaCommands(store).skip(id, 'previous');
    fake.patch(id, 'playing', {media_title: 'Another song'});
    expect(store.store.getState().wishes[skipKey(id)]).toBeUndefined();
    store.dispose();
  });

  it('skip: the new track the player shows is the answer, also while the call is on its way', async () => {
    const {fake, store, transport} = setup();
    let answer: (value: unknown) => void = () => undefined;
    fake.hass.callService = () => new Promise(resolve => { answer = resolve; });
    transport.setHass(fake.hass);
    mediaCommands(store).skip('media_player.kokkenalrum', 'next');
    // PodConnect has not answered yet, but the speaker already plays the next track.
    fake.patch('media_player.kokkenalrum', null, {media_title: 'Next song', media_content_id: 'spotify:track:next'});
    expect(store.store.getState().wishes[skipKey('media_player.kokkenalrum')]).toBeUndefined();
    answer({});
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS + NOTICE_MS);
    expect(store.store.getState().wishes[skipKey('media_player.kokkenalrum')]).toBeUndefined();
  });

  it('skip: an answer that never comes ends quietly, never as an unknown outcome', async () => {
    const {fake, store} = setup();
    fake.mode = 'silent';
    mediaCommands(store).skip('media_player.kokkenalrum', 'next');
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    expect(store.store.getState().wishes[skipKey('media_player.kokkenalrum')]).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
  });

  // Owner, 21 Dec: turned down right after a song change. Speakers waits up to 8 s for the HomePod, also when the wall
  // still shows the old song playing; the control must not go back to the old level meanwhile.
  it('volume: stands as long as Speakers may take, also while the speaker shows playing', async () => {
    const {fake, store} = setup();
    const id = 'media_player.kokkenalrum';
    fake.patch(id, 'playing', {volume_level: 0.5, podconnect_revision: 10});
    fake.handle('media_player.volume_set', () => new Promise(resolve => {
      setTimeout(() => {
        fake.patch(id, 'playing', {volume_level: 0.2, podconnect_revision: 11});
        resolve({ok: true});
      }, 7500);
    }));
    mediaCommands(store).volume(id, 0.2);
    await vi.advanceTimersByTimeAsync(7000);
    expect(store.store.getState().wishes[volumeKey(id)]?.value).toBe(0.2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.store.getState().wishes[volumeKey(id)]).toBeUndefined();
    expect(store.store.getState().outcomes[volumeKey(id)]?.as).toBe('confirmed');
    expect(fake.calls.map(call => call.data.volume_level)).toEqual([0.2]);
  });

  it('transport, volume and mute: no answer in time is never told; HA\'s refusal is', async () => {
    const {fake, store, transport} = setup();
    const media = mediaCommands(store);
    const id = 'media_player.kokkenalrum';
    fake.hass.callService = () => new Promise(() => undefined);
    transport.setHass(fake.hass);
    media.playPause(id, false);
    media.skip(id, 'previous');
    media.volume(id, 0.7);
    media.seek(id, 42);
    await vi.advanceTimersByTimeAsync(WISH_TIMEOUT_MS);
    for (const phase of Object.values(store.store.getState().wishes).map(wish => wish?.phase))
      expect(phase).not.toBe('unknown');
    expect(store.store.getState().wishes).toEqual({});
    fake.hass.callService = () =>
      Promise.reject(Object.assign(new Error('Service not allowed'), {code: 'not_allowed'}));
    transport.setHass(fake.hass);
    media.skip(id, 'next');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[skipKey(id)]?.phase).toBe('rejected');
  });

  it('skip: confirmed by a new track once HA answered', async () => {
    const {store} = setup();
    mediaCommands(store).skip('media_player.kokkenalrum', 'next');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.store.getState().wishes[skipKey('media_player.kokkenalrum')]?.phase).toBe('awaiting');
    await vi.advanceTimersByTimeAsync(100);
    expect(store.store.getState().wishes[skipKey('media_player.kokkenalrum')]).toBeUndefined();
  });

  it('volume: the tolerance follows the speaker\'s volume step', async () => {
    const {fake, store, transport} = setup();
    expect(volumeTolerance(null)).toBeCloseTo(0.011);
    fake.patch('media_player.kokkenalrum', null, {volume_step: 1 / 16});
    expect(volumeTolerance(transport.read('media_player.kokkenalrum'))).toBeCloseTo(1 / 32 + 0.001);
    // The speaker can only show 0.4375 for a wish of 0.45: that is the wish, in its steps.
    fake.hass.callService = () => Promise.resolve({});
    transport.setHass(fake.hass);
    mediaCommands(store).volume('media_player.kokkenalrum', 0.45);
    await vi.advanceTimersByTimeAsync(0);
    fake.patch('media_player.kokkenalrum', null, {volume_level: 0.4375});
    expect(store.store.getState().wishes[volumeKey('media_player.kokkenalrum')]).toBeUndefined();
  });

  it('timer: one wish per timer, and only a read newer than the answer settles it', async () => {
    const {fake, store} = setup();
    const send = timerCommands(store);
    send('kokken', 'e'.repeat(32), {action: 'start', seconds: 180, name: ''});
    send('kokken', 'e'.repeat(32), {action: 'cancel', timerId: 't9'});
    const wishes = store.store.getState().wishes;
    expect(Object.keys(wishes).sort()).toEqual([timerWishKey('kokken', 'id:t9'), timerWishKey('kokken', 'start')]);
    // A read from before the answer proves nothing.
    const before = Date.now();
    await vi.advanceTimersByTimeAsync(5);
    const start = store.store.getState().wishes[timerWishKey('kokken', 'start')];
    expect(start?.phase).toBe('awaiting');
    settleTimerWishes(store, 'kokken', before);
    expect(store.store.getState().wishes[timerWishKey('kokken', 'start')]?.phase).toBe('awaiting');
    settleTimerWishes(store, 'kokken', start?.answeredAt ?? 0);
    expect(store.store.getState().wishes[timerWishKey('kokken', 'start')]?.phase).toBe('awaiting');
    settleTimerWishes(store, 'kokken', (start?.answeredAt ?? 0) + 1);
    expect(store.store.getState().wishes[timerWishKey('kokken', 'start')]).toBeUndefined();
    expect(fake.calls.filter(call => call.service === 'timer_command_v2')).toHaveLength(2);
  });
});

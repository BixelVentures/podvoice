import {afterEach, describe, expect, it, vi} from 'vitest';
import * as faults from '../lib/diagnostics/faults';
import {createCommandStore} from '../lib/ha/commands';
import {createFakeHass} from '../lib/ha/ha-fixture';
import {callService, createHaTransport, haKeys} from '../lib/ha/transport';
import {createQueryClient} from '../lib/query/client';
import {installHeartbeat, installUpkeep, OFFLINE_TIMEOUT_MS, UNANSWERED_MS, watchUnanswered} from './health';

function panel() {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  const time = vi.spyOn(window.performance, 'now').mockReturnValue(0);
  const fake = createFakeHass();
  const client = createQueryClient();
  const source = createHaTransport(client);
  source.setHass(fake.hass);
  return {time, fake, source, client};
}

function delayedAnswer() {
  let resolve: (answer: unknown) => void = () => undefined;
  const promise = new Promise<unknown>(done => { resolve = done; });
  return {promise, resolve};
}

const info = {bundle: 'abc', room: 'kitchen', screen: 'home'};

describe('wall heartbeat', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['iPad', 5, 'Home Assistant/1', true],
    ['MacIntel', 5, 'Home Assistant/1', true],
    ['MacIntel', 0, 'Home Assistant/1', false],
    ['iPhone', 5, 'Home Assistant/1', false],
    ['iPad', 5, 'Safari', false],
  ] as const)('reports only iPad app status for %s, touch %s and %s', async (platform, touches, agent, expected) => {
    const {fake, source} = panel();
    const win = Object.create(window, {
      document: {value: document},
      performance: {value: window.performance},
      navigator: {value: {platform, maxTouchPoints: touches, userAgent: agent}},
      isSecureContext: {value: false},
    }) as Window;
    const sent = vi.spyOn(fake.hass, 'callWS');
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info, win});
    try {
      await vi.advanceTimersByTimeAsync(1600);
      const message = sent.mock.calls[0]?.[0];
      expect(message).toEqual({type: 'podvoice/panel_heartbeat', ...info, uptime_s: 0, mic: 'insecure',
        ...(expected ? {ipad_app: true} : {})});
    } finally {
      stop();
    }
  });

  it.each([
    ['Home Assistant/1', true, 'registered', true],
    ['Safari', true, 'registered', false],
    ['Home Assistant/1', false, 'registered', false],
    ['Home Assistant/1', true, null, false],
  ] as const)('limits dimming to opted-in iPad Ro (%s, %s, %s)', async (agent, rest, webDimDeviceId, allowed) => {
    const {fake, source} = panel();
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPad');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    const sent = vi.spyOn(fake.hass, 'callWS');
    const stop = installHeartbeat({source, seconds: () => 60, info: () => ({...info, rest, webDimDeviceId})});
    try {
      await vi.advanceTimersByTimeAsync(1600);
      expect(sent.mock.calls[0]?.[0]).toBeDefined();
      if (allowed) expect(sent.mock.calls[0]?.[0]).toHaveProperty('web_dim_device_id', 'registered');
      else expect(sent.mock.calls[0]?.[0]).not.toHaveProperty('web_dim_device_id');
    } finally {
      stop();
    }
  });

  it.each([true, false])('at night outside Ro it asks only for a dark room (%s)', async webDark => {
    const {fake, source} = panel();
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPad');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Home Assistant/1');
    const sent = vi.spyOn(fake.hass, 'callWS').mockResolvedValue({});
    const stop = installHeartbeat({source, seconds: () => 60, info: () => ({...info, rest: false, webKiosk: true,
      webDimDeviceId: 'registered', webDark})});
    try {
      await vi.advanceTimersByTimeAsync(1600);
      const beat = sent.mock.calls[0]?.[0];
      if (webDark) expect(beat).toMatchObject({web_dim_device_id: 'registered', web_dark: true});
      else {
        expect(beat).not.toHaveProperty('web_dark');
        expect(beat).not.toHaveProperty('web_dim_device_id');
      }
    } finally {
      stop();
    }
  });

  it.each([
    ['the native kiosk', false, {}],
    ['the web kiosk on Hjem', true, {web_client: expect.stringMatching(/^[0-9a-f]{32}$/) as string}],
  ] as const)('tells Home Assistant when %s leaves the screen, so nothing is sent to a closed app', async (_name, webKiosk, who) => {
    const {fake, source} = panel();
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPad');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Home Assistant/1');
    const sent = vi.spyOn(fake.hass, 'callWS').mockResolvedValue({});
    const stop = installHeartbeat({source, seconds: () => 60, info: () => ({...info, rest: false, webKiosk})});
    try {
      await vi.advanceTimersByTimeAsync(1600);
      window.dispatchEvent(new Event('pagehide'));
      expect(sent.mock.calls.at(-1)?.[0]).toEqual({type: 'podvoice/panel_leave', ...who});
      const calls = sent.mock.calls.length;
      window.dispatchEvent(new Event('pagehide'));
      expect(sent).toHaveBeenCalledTimes(calls);
    } finally {
      stop();
    }
  });

  it.each(['Home Assistant/1', 'Safari'])('counts only first trusted iPad return signals in %s', agent => {
    const {source} = panel();
    const log = vi.spyOn(faults, 'recordFault');
    const host = Object.assign(new EventTarget(), {
      document: Object.assign(new EventTarget(), {visibilityState: 'visible'}),
    });
    const child = Object.assign(new EventTarget(), {
      document: Object.assign(new EventTarget(), {visibilityState: 'visible'}),
      parent: host, performance: window.performance, navigator: {platform: 'iPad', userAgent: agent},
    });
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info, win: child as unknown as Window});
    const input = (target: EventTarget, type: string) => {
      target.dispatchEvent(Object.defineProperty(new Event(type), 'isTrusted', {value: true}));
    };
    const visibility = (target: typeof host, state: string) => {
      target.document.visibilityState = state;
      target.document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      child.dispatchEvent(new Event('pageshow'));
      input(child, 'click');
      visibility(host, 'hidden');
      input(host, 'pointerdown');
      visibility(host, 'visible');
      child.dispatchEvent(new Event('click'));
      expect(log.mock.calls).toEqual(agent === 'Safari' ? [] : [['ipad_return', 'ok']]);
      for (let i = 0; i < 2; i++) {
        input(host, 'pointerdown');
        for (const kind of ['touchstart', 'pointerdown', 'click']) input(child, kind);
      }
      visibility(child, 'hidden');
      visibility(host, 'hidden');
      visibility(child, 'visible');
      visibility(host, 'visible');
      child.dispatchEvent(new Event('pageshow'));
      input(child, 'pointerdown');
      child.dispatchEvent(new Event('pagehide'));
      child.dispatchEvent(new Event('pageshow'));
      input(child, 'click');
      stop();
      input(host, 'pointerdown');
      input(child, 'touchstart');
      expect(log.mock.calls).toEqual(agent === 'Safari' ? [] : [
        ['ipad_return', 'ok'], ['ipad_host_pointer', 'ok'], ['ipad_touch', 'ok'], ['ipad_pointer', 'ok'],
        ['ipad_click', 'ok'], ['ipad_return', 'ok'], ['ipad_pointer', 'ok'], ['ipad_return', 'ok'],
        ['ipad_click', 'ok'],
      ]);
    } finally {
      stop();
    }
  });

  it('stops new commands after a silent wake and recovers on a fresh HA push without replay', async () => {
    const {fake, source, client} = panel();
    const onAnswer = vi.fn();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info, onAnswer});
    try {
      await vi.advanceTimersByTimeAsync(1600);
      onAnswer.mockClear();
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      const stalled = delayedAnswer();
      const sent = vi.spyOn(fake.hass, 'callWS').mockReturnValue(stalled.promise);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(12_000);
      expect(source.connected()).toBe(false);
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: false, generation: 0});
      source.resync();
      source.setHass({...fake.hass, language: 'en'});
      const call = {domain: 'light', service: 'turn_on', entityId: 'light.kokken_o'} as const;
      expect(await callService(call, source)).toMatchObject({ok: false, outcome: 'not_sent'});
      expect(sent).toHaveBeenCalledTimes(1);
      expect(source.read('light.kokken_o')?.state).toBe('off');
      fake.patch('light.kokken_o', 'on');
      source.setHass(fake.hass);
      expect(client.getQueryData(haKeys.link)).toEqual({connected: true, generation: 1, lostAt: null});
      expect(source.read('light.kokken_o')?.state).toBe('on');
      stalled.resolve({stale: true, expected_bundle: 'old'});
      await vi.advanceTimersByTimeAsync(0);
      expect(onAnswer).not.toHaveBeenCalled();
      expect(fake.calls).toHaveLength(0);
    } finally {
      stop();
    }
  });

  it('the iPad says it is offline: the link is gone within three seconds, and back at once when it answers', async () => {
    const {fake, source, client} = panel();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info});
    try {
      await vi.advanceTimersByTimeAsync(1600);
      const stalled = delayedAnswer();
      const sent = vi.spyOn(fake.hass, 'callWS').mockReturnValue(stalled.promise);
      window.dispatchEvent(new Event('offline'));
      await vi.advanceTimersByTimeAsync(OFFLINE_TIMEOUT_MS + 100);
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: false});
      sent.mockResolvedValue({});
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: true});
    } finally {
      stop();
    }
  });

  it('a tap Home Assistant does not answer asks for the link at once, once, and never sends the tap again', async () => {
    const {fake, source, client} = panel();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const store = createCommandStore(source);
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info,
      subscribeDoubt: doubt => watchUnanswered(store, doubt)});
    try {
      await vi.advanceTimersByTimeAsync(1600);
      const silent = new Promise<never>(() => undefined);
      const beats = vi.spyOn(fake.hass, 'callWS').mockReturnValue(silent);
      const call = vi.fn(() => silent);
      const tap = (key: string) => { store.send({key, entityId: null, value: 1, confirm: () => false, call}); };
      tap('a');
      await vi.advanceTimersByTimeAsync(1000);
      tap('b');
      await vi.advanceTimersByTimeAsync(UNANSWERED_MS + 200);
      // One question for both, and the second tap does not put the answer off.
      expect(beats).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(4000);
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: false});
      expect(call).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });

  it('can recover through the next scheduled beat while normal commands are offline', async () => {
    const {fake, source} = panel();
    const sent = vi.spyOn(fake.hass, 'callWS').mockReturnValueOnce(new Promise(() => undefined));
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info});
    try {
      await vi.advanceTimersByTimeAsync(59_999);
      expect(source.connected()).toBe(false);
      expect(sent).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(source.connected()).toBe(true);
      expect(sent).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });

  it.each([
    {error: {code: 3, message: 'Connection lost'}, connected: false},
    {error: {code: 'timeout'}, connected: false},
    {error: {code: 'unknown_command'}, connected: true},
  ])('distinguishes a lost heartbeat from an HA refusal ($error.code)', async ({error, connected}) => {
    const {fake, source} = panel();
    const sent = vi.spyOn(fake.hass, 'callWS').mockRejectedValueOnce(error);
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info});
    try {
      await vi.advanceTimersByTimeAsync(7000);
      expect(source.connected()).toBe(connected);
      expect(sent).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it('handles a synchronous send failure and recovers without retrying any action', async () => {
    const {fake, source} = panel();
    const sent = vi.spyOn(fake.hass, 'callWS').mockImplementationOnce(() => { throw new Error('offline'); });
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info});
    try {
      await vi.advanceTimersByTimeAsync(7000);
      expect(source.connected()).toBe(false);
      await vi.advanceTimersByTimeAsync(53_010);
      expect(source.connected()).toBe(true);
      expect(sent).toHaveBeenCalledTimes(2);
      expect(fake.calls).toHaveLength(0);
    } finally {
      stop();
    }
  });

  it('allows a late answer from the same connection to recover without acting on an old bundle', async () => {
    const {fake, source} = panel();
    const late = delayedAnswer();
    const onAnswer = vi.fn();
    vi.spyOn(fake.hass, 'callWS').mockReturnValueOnce(late.promise);
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info, onAnswer});
    try {
      await vi.advanceTimersByTimeAsync(7000);
      expect(source.connected()).toBe(false);
      late.resolve({stale: true, expected_bundle: 'old'});
      await vi.advanceTimersByTimeAsync(0);
      expect(source.connected()).toBe(true);
      expect(onAnswer).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('does not time out fresh HA pushes or use answers after hiding or disposal', async () => {
    const {fake, source} = panel();
    const onAnswer = vi.fn();
    const first = delayedAnswer();
    const second = delayedAnswer();
    vi.spyOn(fake.hass, 'callWS').mockReturnValueOnce(first.promise);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info, onAnswer});
    await vi.advanceTimersByTimeAsync(1600);
    fake.patch('light.kokken_o', 'on');
    source.setHass(fake.hass);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(source.connected()).toBe(true);
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    first.resolve({stale: true});
    await vi.advanceTimersByTimeAsync(0);
    vi.spyOn(fake.hass, 'callWS').mockReturnValueOnce(second.promise);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    stop();
    second.resolve({stale: true});
    await vi.advanceTimersByTimeAsync(12_000);
    expect(source.connected()).toBe(true);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('reports Ro immediately, without a stale-bundle reload, and resets only visible time after a pause', async () => {
    const {source, time, fake} = panel();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const onAnswer = vi.fn();
    const changes = new EventTarget();
    let rest = false;
    const change = (active: boolean) => {
      rest = active;
      changes.dispatchEvent(new Event('change'));
    };
    const stop = installHeartbeat({
      source, onAnswer, seconds: () => 60, info: () => ({...info, rest}),
      subscribeRest: beat => {
        changes.addEventListener('change', beat);
        return () => { changes.removeEventListener('change', beat); };
      },
    });
    try {
      time.mockReturnValue(1500);
      await vi.advanceTimersByTimeAsync(1600);
      expect(fake.ws[0]).toMatchObject({rest: false, visible_s: 1, uptime_s: 1});
      fake.expectedBundle = 'new';
      time.mockReturnValue(42_750);
      change(true);
      expect(fake.ws[1]).toMatchObject({rest: true, screen: 'home', visible_s: 42, uptime_s: 42});
      change(false);
      expect(fake.ws[2]).toMatchObject({rest: false, visible_s: 42});
      await vi.advanceTimersByTimeAsync(10);
      expect(onAnswer).toHaveBeenCalledTimes(1);

      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      change(true);
      expect(fake.ws).toHaveLength(3);
      time.mockReturnValue(160_000);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fake.ws[3]).toMatchObject({rest: true, visible_s: 0, uptime_s: 160});
      time.mockReturnValue(220_000);
      await vi.advanceTimersByTimeAsync(60_010);
      expect(fake.ws[4]).toMatchObject({rest: true, visible_s: 60, uptime_s: 220});
      expect(onAnswer).toHaveBeenLastCalledWith({expected_bundle: 'new', stale: true});
      expect(fake.calls).toHaveLength(0);
    } finally {
      stop();
    }
    change(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.ws).toHaveLength(5);
  });

  it('keeps the previous wire format when a panel supplies no Ro state', () => {
    const {source, fake} = panel();
    const stop = installHeartbeat({source, seconds: () => 60, info: () => info});
    try {
      vi.advanceTimersByTime(1500);
      expect(fake.ws[0]).toMatchObject({type: 'podvoice/panel_heartbeat', screen: 'home'});
      expect(fake.ws[0]).not.toHaveProperty('rest');
      expect(fake.ws[0]).not.toHaveProperty('visible_s');
    } finally {
      stop();
    }
  });
});

describe('a visible panel can be wedged while React still commits', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
  });

  function setup() {
    vi.useFakeTimers();
    const reload = vi.fn();
    const canRecover = vi.fn(() => true);
    const reachable = vi.fn(() => Promise.resolve(true));
    const linked = vi.fn(() => true);
    const upkeep = installUpkeep({safe: () => false, touchedAt: () => 0, blank: () => false, reload,
      storage: localStorage, visible: () => true, canRecover, linked, reachable});
    return {reload, canRecover, reachable, linked, upkeep};
  }

  it('ignores a single suspended timer gap and recovers a continuously blocked frame only once', async () => {
    const {reload, upkeep, canRecover} = setup();
    try {
      upkeep.frameWait(60_000);
      upkeep.frameWait(0);
      expect(reload).not.toHaveBeenCalled();
      canRecover.mockReturnValue(false);
      for (let i = 1; i <= 10; i++) {
        await vi.advanceTimersByTimeAsync(1000);
        upkeep.frameWait(i * 1000);
      }
      expect(reload).not.toHaveBeenCalled();
      canRecover.mockReturnValue(true);
      await vi.advanceTimersByTimeAsync(1000);
      upkeep.frameWait(11_000);
      upkeep.frameWait(12_000);
      expect(reload).toHaveBeenCalledExactlyOnceWith('frames');
    } finally { upkeep.dispose(); }
  });

  it('distinguishes a stale host from an unreachable Green, and discards late probes on hide', async () => {
    const {linked, reachable, reload, upkeep} = setup();
    try {
      linked.mockReturnValue(false);
      reachable.mockResolvedValue(false);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(reachable).not.toHaveBeenCalled();
      upkeep.resume();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(reachable).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();
      let finish: (value: boolean) => void = vi.fn();
      reachable.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
      await vi.advanceTimersByTimeAsync(30_000);
      upkeep.suspend();
      finish(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();
      reachable.mockResolvedValue(true);
      upkeep.resume();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(reload).toHaveBeenCalledExactlyOnceWith('host');
    } finally { upkeep.dispose(); }
  });

  it('leaves a normal HA reconnect alone and cleans up the probe on disposal', async () => {
    const {linked, reachable, reload, upkeep} = setup();
    linked.mockReturnValue(false);
    upkeep.resume();
    await vi.advanceTimersByTimeAsync(9000);
    linked.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(20_000);
    linked.mockReturnValue(false);
    upkeep.resume();
    upkeep.dispose();
    await vi.advanceTimersByTimeAsync(40_000);
    expect(reachable).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});

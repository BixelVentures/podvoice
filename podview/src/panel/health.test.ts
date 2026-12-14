import {afterEach, describe, expect, it, vi} from 'vitest';
import {createFakeHass} from '../lib/ha/ha-fixture';
import {createHaTransport} from '../lib/ha/transport';
import {createQueryClient} from '../lib/query/client';
import {installHeartbeat} from './health';

function panel() {
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  const time = vi.spyOn(window.performance, 'now').mockReturnValue(0);
  const fake = createFakeHass();
  const source = createHaTransport(createQueryClient());
  source.setHass(fake.hass);
  return {time, fake, source};
}

const info = {bundle: 'abc', room: 'kitchen', screen: 'home'};

describe('wall heartbeat', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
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

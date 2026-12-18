import {expect, it, vi} from 'vitest';
import {createFakeHass} from '../lib/ha/ha-fixture';
import {createHaTransport} from '../lib/ha/transport';
import {createQueryClient} from '../lib/query/client';
import {useWallTalk} from './wall-talk';
import * as kiosk from './web-kiosk';
import {installTalkVolume} from './talk-volume';

it('requests a boost only once after connection and releases it on hide', async () => {
  vi.useFakeTimers();
  const fake = createFakeHass();
  const source = createHaTransport(createQueryClient());
  source.setHass(fake.hass);
  const sent = vi.spyOn(fake.hass, 'callWS').mockResolvedValue({accepted: true});
  vi.spyOn(kiosk, 'getWebKioskSnapshot').mockReturnValue({available: true, enabled: true, wake: 'held'});
  const win = Object.assign(new EventTarget(), {
    navigator: {platform: 'iPad', maxTouchPoints: 5, userAgent: 'Home Assistant/1'},
    document, parent: window,
  }) as unknown as Window;
  const stop = installTalkVolume(win, source, () => 'tablet');
  try {
    useWallTalk.setState({phase: 'starting'});
    expect(sent).not.toHaveBeenCalled();
    useWallTalk.setState({phase: 'listening'});
    useWallTalk.setState({phase: 'thinking'});
    await vi.advanceTimersByTimeAsync(5001);
    win.dispatchEvent(new Event('pagehide'));
    useWallTalk.setState({phase: 'speaking'});
    useWallTalk.setState({phase: 'idle'});
    await vi.advanceTimersByTimeAsync(5100);
    expect(sent.mock.calls.map(([message]) => message)).toEqual(['start', 'ping', 'stop'].map(action =>
      ({type: 'podvoice/panel_volume', action, device_id: 'tablet'})));
  } finally {
    stop();
    useWallTalk.setState({phase: 'idle'});
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

import {recordDeviceFault} from '../lib/diagnostics/faults';
import type {HaTransport} from '../lib/ha/transport';
import {isIpadCompanion} from './health';
import {getWebKioskSnapshot, subscribeWebKiosk} from './web-kiosk';
import {useWallTalk} from './wall-talk';

// No global player control. The Companion command is scoped to one confirmed wall conversation.
// Never wait for the notification or a sensor before playing a reply.
export function installTalkVolume(win: Window, source: HaTransport, device: () => string | null) {
  if (!isIpadCompanion(win.navigator)) return () => undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let current: string | null = null;
  let attempted = false;
  function send(action: 'start' | 'ping' | 'stop', id: string) {
    const hass = source.current();
    const failure = () => { recordDeviceFault(action === 'stop' ? 'volume_restore_failed' : 'volume_unavailable'); };
    if (!hass || !source.connected()) {
      failure();
      return;
    }
    try {
      void hass.callWS({type: 'podvoice/panel_volume', action, device_id: id}).then(() => {
        recordDeviceFault('volume_unavailable', false);
      }, failure);
    } catch { failure(); }
  }
  function stop() {
    clearInterval(timer);
    timer = undefined;
    const id = current;
    current = null;
    if (id) send('stop', id);
  }
  function eligible() {
    const web = getWebKioskSnapshot();
    return web.available && web.enabled && !win.document.hidden && !win.parent.document.hidden;
  }
  function sync() {
    const {phase} = useWallTalk.getState();
    if (phase === 'idle' || phase === 'failed') {
      attempted = false;
      stop();
    } else if (!eligible()) {
      stop();
    } else if (phase !== 'starting' && !attempted) {
      // The talk socket is not open yet during "Starter". Reconnecting and changing phase
      // must not start another boost after a manual adjustment or a lost acknowledgement.
      attempted = true;
      const id = device();
      if (!id) {
        recordDeviceFault('volume_unavailable');
        return;
      }
      current = id;
      send('start', id);
      timer = setInterval(() => {
        if (eligible() && source.connected()) send('ping', id);
        else stop();
      }, 5000);
    }
  }
  const offTalk = useWallTalk.subscribe(sync);
  const offKiosk = subscribeWebKiosk(sync);
  const pages = new Set([win, win.parent]);
  for (const page of pages) {
    page.document.addEventListener('visibilitychange', sync);
    page.addEventListener('pagehide', stop);
  }
  return () => {
    offTalk();
    offKiosk();
    for (const page of pages) {
      page.document.removeEventListener('visibilitychange', sync);
      page.removeEventListener('pagehide', stop);
    }
    stop();
  };
}

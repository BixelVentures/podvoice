import type {HaTransport} from '../lib/ha/transport';
import {useIdleHomeOnBattery} from '../lib/motion/idle-home';
import {isIpadCompanion} from './health';
import {talking, useWallTalk} from './wall-talk';

const IDLE_HOME_MS = 60_000;
const activity = ['pointerdown', 'touchstart', 'keydown', 'wheel', 'scroll', 'click'];
interface Device {id: string; slug: string}

// A separate deadline from Ro. A fresh minute on a visible Hjem is required after a conversation,
// navigation or an app switch. An idle hint never claims to know the iPad's power source.
export function installIdleHome(win: Window, source: HaTransport, eligible: () => Device | null, beat: () => void) {
  if (!isIpadCompanion(win.navigator)) return null;
  let device: Device | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle = false;
  const pages = new Set([win, win.parent]);
  const away = new Set<Window>();
  const visible = () => !away.size && !win.document.hidden && !win.parent.document.hidden;
  function observe() {
    if (!device || !idle) return;
    const hass = source.current();
    const id = 'sensor.' + device.slug + '_battery_state';
    const entry = hass?.entities?.[id];
    const reading = hass?.states[id];
    const age = Date.now() - Date.parse(reading?.last_updated ?? '');
    useIdleHomeOnBattery.setState(source.connected() && entry?.device_id === device.id &&
      entry.platform === 'mobile_app' && age >= 0 && age < 86_400_000 && !reading?.attributes.restored &&
      typeof reading?.state === 'string' && reading.state.toLowerCase().replaceAll('_', ' ') === 'not charging');
  }
  function sync(forceBeat = false, reset = false) {
    const next = visible() && !talking(useWallTalk.getState()) ? eligible() : null;
    if (reset || next?.id !== device?.id || next?.slug !== device?.slug) {
      clearTimeout(timer);
      device = next;
      forceBeat ||= idle && visible();
      idle = false;
      useIdleHomeOnBattery.setState(false);
      if (device) timer = setTimeout(() => {
        sync();
        if (!device || device !== next) return;
        idle = true;
        observe();
        beat();
      }, IDLE_HOME_MS);
    }
    if (forceBeat && visible()) beat();
  }
  const touched = () => { sync(false, true); };
  const input = () => { if (device) touched(); };
  const hide = (event: Event) => { away.add(event.currentTarget as Window); touched(); };
  const show = (event: Event) => { away.delete(event.currentTarget as Window); touched(); };
  for (const page of pages) {
    for (const type of activity) page.addEventListener(type, input, {capture: true, passive: true});
    page.document.addEventListener('visibilitychange', touched);
    page.addEventListener('pagehide', hide);
    page.addEventListener('pageshow', show);
  }
  const offTalk = useWallTalk.subscribe(() => { sync(); });
  sync();
  return {
    active: () => idle,
    sync, observe,
    dispose() {
      clearTimeout(timer);
      offTalk();
      useIdleHomeOnBattery.setState(false);
      for (const page of pages) {
        for (const type of activity) page.removeEventListener(type, input, true);
        page.document.removeEventListener('visibilitychange', touched);
        page.removeEventListener('pagehide', hide);
        page.removeEventListener('pageshow', show);
      }
    },
  };
}

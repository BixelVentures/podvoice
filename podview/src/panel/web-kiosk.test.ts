import {afterEach, expect, it, vi} from 'vitest';
import {getWebKioskSnapshot, installWebKiosk, setWebKiosk, subscribeWebKiosk} from './web-kiosk';

const cleanup: (() => void)[] = [];

function panel(initial = false) {
  const hass = {kioskMode: initial};
  const ha = Object.assign(document.createElement('home-assistant'), {hass});
  const container = document.createElement('ha-panel-custom');
  document.body.append(ha);
  ha.append(container);
  history.replaceState(null, '', '/podview');
  const sent: boolean[] = [];
  const received = (event: Event) => {
    hass.kioskMode = (event as CustomEvent<{enable: boolean}>).detail.enable;
    sent.push(hass.kioskMode);
  };
  window.addEventListener('hass-kiosk-mode', received);
  cleanup.push(() => {
    window.removeEventListener('hass-kiosk-mode', received);
    ha.remove();
  });
  const attach = () => {
    // Happy DOM disables iframe navigation, so use a connected node with the same tag name.
    const frame = document.createElement('div');
    Object.defineProperty(frame, 'localName', {value: 'iframe'});
    container.append(frame);
    const win = Object.assign(new EventTarget(), {
      frameElement: frame, parent: window, localStorage,
    }) as unknown as Window;
    const stop = installWebKiosk(win);
    cleanup.push(stop);
    return {stop, frame, win};
  };
  return {attach, hass, sent};
}

afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
  history.replaceState(null, '', '/');
  localStorage.clear();
  vi.restoreAllMocks();
});

it('opts in per browser, not on app switching, and returns HA to its prior setting on navigation', () => {
  const {attach, sent} = panel();
  const {win, stop} = attach();
  expect(getWebKioskSnapshot()).toEqual({available: true, enabled: false});
  const notify = vi.fn();
  const unsubscribe = subscribeWebKiosk(notify);
  cleanup.push(unsubscribe);
  setWebKiosk(true);
  setWebKiosk(true);
  expect(getWebKioskSnapshot().enabled).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
  for (const type of ['blur', 'visibilitychange', 'focus', 'pageshow']) {
    win.dispatchEvent(new Event(type));
    window.dispatchEvent(new Event(type));
  }
  expect(sent).toEqual([true]);
  history.replaceState(null, '', '/lovelace');
  window.dispatchEvent(new Event('location-changed'));
  expect(sent).toEqual([true, false]);
  setWebKiosk(false);
  history.replaceState(null, '', '/podview/');
  window.dispatchEvent(new Event('popstate'));
  expect(sent).toEqual([true, false, true]);
  stop();
  expect(sent.at(-1)).toBe(false);
  attach();
  expect(sent.at(-1)).toBe(true);
  setWebKiosk(false);
  expect(sent.at(-1)).toBe(false);
  expect(getWebKioskSnapshot()).toEqual({available: true, enabled: false});
});

it('leaves existing kiosk and a later Companion kiosk request alone, keeping the local switch usable', () => {
  const {attach, sent, hass} = panel(true);
  const {stop} = attach();
  setWebKiosk(true);
  setWebKiosk(false);
  expect(sent).toEqual([]);
  expect(hass.kioskMode).toBe(true);
  hass.kioskMode = false;
  setWebKiosk(true);
  window.dispatchEvent(new CustomEvent('hass-kiosk-mode', {detail: {enable: true}}));
  setWebKiosk(false);
  stop();
  expect(sent).toEqual([true, true]);
  expect(hass.kioskMode).toBe(true);
});

it('hands over to a replacement frame without flashing the sidebar and releases on detach', async () => {
  const {attach, sent} = panel();
  const first = attach();
  setWebKiosk(true);
  const next = attach();
  first.stop();
  expect(sent).toEqual([true]);
  next.frame.remove();
  await vi.waitFor(() => { expect(sent).toEqual([true, false]); });
  expect(getWebKioskSnapshot().available).toBe(false);
});

it('does not send kiosk events from a regular tab or a different HA route', () => {
  const {attach, sent} = panel();
  cleanup.push(installWebKiosk(window));
  setWebKiosk(true);
  history.replaceState(null, '', '/podview-test');
  attach();
  setWebKiosk(true);
  expect(sent).toEqual([]);
  expect(getWebKioskSnapshot().available).toBe(false);
});

it('keeps the local opt-in when Companion gives the sidebar back', async () => {
  const {attach, sent, hass} = panel(true);
  const {stop} = attach();
  setWebKiosk(true);
  expect(sent).toEqual([]);
  window.dispatchEvent(new CustomEvent('hass-kiosk-mode', {detail: {enable: false}}));
  await Promise.resolve();
  expect(hass.kioskMode).toBe(true);
  expect(sent).toEqual([false, true]);
  stop();
  expect(sent).toEqual([false, true, false]);
});

it('works for the current page if private browsing blocks storage', () => {
  const {attach, sent} = panel();
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  attach();
  setWebKiosk(true);
  setWebKiosk(false);
  expect(sent).toEqual([true, false]);
});

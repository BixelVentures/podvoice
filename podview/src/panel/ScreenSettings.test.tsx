import * as kioskApi from './web-kiosk';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {commands} from '../lib/ha/commands';
import {albumAnswer, photoAlbum} from '../lib/ha/fixtures/photos';
import {WALL, wallSettings} from '../lib/ha/fixtures/wall';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {findWallDevices} from '../lib/ha/wall';
import {resetNav} from './nav';
import {restClock} from './Rest';
import {NIGHT_NOTE, NIGHT_NOTE_NO_KIOSK, NO_ALBUM_TEXT, NO_KIOSK_TEXT,
  nightSummary, stepTime} from './ScreenSettings';
import {useScreenSettings} from './screen-settings';
import {Shell} from './Shell';

let fake: FakeHass;

function mount() {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 20, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(<Providers><Shell /></Providers>);
}

const openSheet = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', {name: /Skærm og enhed$/}));
  return screen.findByRole('dialog', {name: 'Skærm og enhed'});
};
// »Om skærmen« is a fold, closed when the sheet opens (owner, 27 Nov).
const openAbout = async (user: ReturnType<typeof userEvent.setup>, sheet: HTMLElement) => {
  const fold = within(sheet).getByRole('button', {name: 'Om skærmen'});
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  expect(within(sheet).queryByText('Version')).toBeNull();
  await user.click(fold);
  return within(sheet).findByRole('group', {name: 'Om skærmen'});
};

const ON = {available: true, enabled: true, wake: 'held'} as const;
const OFF = {available: true, enabled: false, wake: 'off'} as const;

describe('Skærm og enhed (A-Skaerm)', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    localStorage.clear();
    useScreenSettings.setState({autoDim: true, nightFrom: '21:00', nightUntil: '07:00'});
    photoAlbum.reset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    useScreenSettings.setState({webDimDeviceId: null, webDimOff: false});
    vi.useRealTimers();
  });

  it('opens from the topbar clock; by day the brightness is the iPad\'s own: no slider, nothing sent', async () => {
    const user = userEvent.setup();
    mount();
    const sheet = await openSheet(user);
    // With kiosk mode the sheet has no line under its title (owner, 29 Nov: no technical words at a glance).
    expect(within(sheet).queryByText(NO_KIOSK_TEXT)).toBeNull();
    // Owner, 6 Dec 2026: the day level is the iPad's own; only Natskærm sets one.
    expect(within(sheet).queryByRole('slider', {name: 'Lysstyrke'})).toBeNull();
    await openAbout(user, sheet);
    // The canvas's rows: Wi-Fi, the device and the room; no »Denne skærm« section.
    expect(within(sheet).getByText('Hjemme')).toBeTruthy();
    expect(within(sheet).getByText('iPad Air · Køkken-iPad')).toBeTruthy();
    // The room row says what it shows (»Rum«, G7 #23), not »Hjemmet«.
    expect(within(sheet).getByText('Køkkenalrum').previousElementSibling?.textContent).toBe('Rum');
    expect(within(sheet).queryByText('Hjemmet')).toBeNull();
    expect(within(sheet).queryByText(/Denne skærm|Tilpas|Fastgør|Skjul widget/)).toBeNull();
    // The version line moved here from the stage, visible, under its label »Version«.
    expect(within(sheet).getByText(/^PodVoice 0\.1\.25 · build /).previousElementSibling?.textContent)
      .toBe('Version');
    expect(fake.calls.filter(call => call.domain === 'notify')).toHaveLength(0);
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', {name: 'Skærm og enhed'})).toBeNull();
    });
  });

  it.each([true, false])('web kiosk reports actual wake and gates night dimming on sensor %s', async sensor => {
    vi.spyOn(kioskApi, 'getWebKioskSnapshot').mockReturnValue({
      available: true, enabled: true, wake: sensor ? 'held' : 'unavailable',
    });
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPad');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Home Assistant/1');
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch(WALL.kiosk, 'off');
      if (!sensor) fake.removeEntities([WALL.brightness]);
    });
    const sheet = await openSheet(user);
    expect(within(sheet).getByText(sensor ? 'Skærmen holdes tændt' : 'Skærmen kan låse automatisk')).toBeTruthy();
    await user.click(await within(sheet).findByRole('button', {name: sensor
      ? 'Natskærm, 21.00–07.00 · 10 %' : 'Natskærm, 21.00–07.00 · lyset styres ikke'}));
    const view = within(await screen.findByRole('dialog', {name: 'Natskærm'}));
    if (sensor) {
      // Natskærm alone sets the night's level (owner, 23 Dec 2026): on until it is switched off here.
      const key = await view.findByRole<HTMLInputElement>('switch', {name: 'Dæmp iPad i Ro'});
      expect(key.checked).toBe(true);
      expect(await view.findByRole('slider', {name: 'Lysstyrke om natten'})).toBeTruthy();
      await user.click(key);
      expect(useScreenSettings.getState()).toMatchObject({webDimDeviceId: null, webDimOff: true});
      expect(view.queryByRole('slider')).toBeNull();
      await user.click(key);
      expect(useScreenSettings.getState()).toMatchObject({webDimDeviceId: 'device-ipad', webDimOff: false});
    } else {
      expect(view.queryByRole('slider')).toBeNull();
      const help = /Kiosk Brightness og Kiosk Mode under Sensorer.*kiosktilstanden være slået fra/;
      expect(await view.findByText(help)).toBeTruthy();
      expect(view.queryByRole('switch', {name: 'Dæmp iPad i Ro'})).toBeNull();
    }
    expect(fake.calls.filter(call => call.domain === 'notify')).toHaveLength(0);
  });

  it('fuld skærm off and on again keeps the night\'s light', async () => {
    let enabled = true;
    vi.spyOn(kioskApi, 'getWebKioskSnapshot').mockImplementation(() => enabled ? ON : OFF);
    vi.spyOn(kioskApi, 'setWebKiosk').mockImplementation(on => { enabled = on; });
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('iPad');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Home Assistant/1');
    useScreenSettings.setState({webDimDeviceId: 'device-ipad'});
    const user = userEvent.setup();
    mount();
    act(() => { fake.patch(WALL.kiosk, 'off'); });
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('switch', {name: 'PodView i fuld skærm'}));
    expect(enabled).toBe(false);
    expect(useScreenSettings.getState()).toMatchObject({webDimDeviceId: 'device-ipad', webDimOff: false});
  });

  it('without kiosk mode there is no brightness slider; nothing is faked', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch(WALL.kiosk, 'off');
    });
    const sheet = await openSheet(user);
    // Only what the panel can really control is shown (owner, 27 Nov).
    expect(within(sheet).queryByRole('slider', {name: 'Lysstyrke'})).toBeNull();
    expect(fake.calls.filter(call => call.domain === 'notify')).toHaveLength(0);
  });

  it('with no Companion kiosk device at all it says so', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.removeEntities([WALL.brightness, WALL.kiosk, WALL.ssid]);
    });
    expect(findWallDevices(fake.hass)).toEqual([]);
    const sheet = await openSheet(user);
    expect(within(sheet).getByText(NO_KIOSK_TEXT)).toBeTruthy();
    expect(within(sheet).queryByRole('slider', {name: 'Lysstyrke'})).toBeNull();
    await openAbout(user, sheet);
    // The device is not known (once the integration has answered again); the room still is. A Wi-Fi the Companion
    // app does not report has no row at all (owner, 27 Nov: real or hidden).
    await waitFor(() => {
      expect(within(sheet).getAllByText('Ikke oplyst')).toHaveLength(1);
    });
    expect(within(sheet).queryByText('Wi-Fi')).toBeNull();
  });

  it('Natskærm is on by default; off, Ro keeps its day look at night', async () => {
    const user = userEvent.setup();
    mount();
    const sheet = await openSheet(user);
    const dim = within(sheet).getByRole('switch', {name: 'Natskærm'});
    expect((dim as HTMLInputElement).checked).toBe(true);
    await user.click(dim);
    expect(useScreenSettings.getState().autoDim).toBe(false);
    expect(JSON.parse(localStorage.getItem('podview.screen-settings.v1') ?? '{}')).toMatchObject(
      {state: {autoDim: false}});
    // Ro's clock still knows it is night; the dimming follows the setting (Rest.tsx).
    expect(restClock(new Date('2026-11-19T22:30:00+01:00')).night).toBe(true);
    // Its night is Natskærm's hours, across midnight or within a day.
    expect(restClock(new Date('2026-11-19T22:30:00+01:00'), '23:00', '06:00').night).toBe(false);
    expect(restClock(new Date('2026-11-19T05:30:00+01:00'), '23:00', '06:00').night).toBe(true);
    expect(restClock(new Date('2026-11-19T13:00:00+01:00'), '12:30', '14:00').night).toBe(true);
  });

  it('G3: without a link to Home Assistant »Prøv igen« reads everything again and sends nothing', async () => {
    const user = userEvent.setup();
    mount();
    const sheet = await openSheet(user);
    await openAbout(user, sheet);
    expect(within(sheet).getByText('Forbundet')).toBeTruthy();
    act(() => {
      fake.setConnected(false);
    });
    expect(await within(sheet).findByText('Ingen forbindelse')).toBeTruthy();
    act(() => {
      fake.connected = true;
    });
    await user.click(within(sheet).getByRole('button', {name: 'Prøv igen'}));
    // Reads again (the catalogue, the timers); no action is sent or repeated.
    expect(fake.calls.filter(call => ['light', 'media_player', 'notify', 'scene'].includes(call.domain)
      || call.service.includes('command'))).toHaveLength(0);
  });
  it('Fotoalbum: the album\'s name, »N billeder · opdateret hh.mm« and »Hent nu«, which reads it at once', async () => {
    const user = userEvent.setup();
    mount();
    const sheet = await openSheet(user);
    const row = await waitFor(() => {
      const found = sheet.querySelector<HTMLElement>('[data-photo-album]');
      if (!found) throw new Error('no Fotoalbum row');
      expect(found.textContent).toContain('4 billeder · opdateret 16.15');
      return found;
    });
    expect(within(row).getByText('HA podview')).toBeTruthy();
    photoAlbum.add('A-new');
    // The album's name leads the detail line; its link is never shown.
    expect(row.textContent).not.toMatch(/icloud|https?:/i);
    await user.click(within(row).getByRole('button', {name: 'Hent nu'}));
    // One line under the title: what »Hent nu« found replaces the count until the sheet closes.
    expect(await within(row).findByText('1 nyt billede')).toBeTruthy();
    expect(fake.calls.filter(call => call.service === 'photos_refresh')).toHaveLength(1);
    expect(row.textContent).not.toContain('4 billeder');
  });

  it('»Hent nu« is honest: »Henter …« with the key waiting, then »N nye«, »Ingen nye« or the error', async () => {
    const user = userEvent.setup();
    mount();
    // The integration's answer is held until the test lets it go.
    const handler = fake.handlerOf('podvoice.photos_refresh');
    let release: () => void = () => undefined;
    fake.handle('podvoice.photos_refresh', (...args) => new Promise(resolve => {
      release = () => {
        resolve(handler?.(...args));
      };
    }));
    const sheet = await openSheet(user);
    const row = await waitFor(() => {
      const found = sheet.querySelector<HTMLElement>('[data-photo-album]');
      if (!found?.textContent.includes('4 billeder')) throw new Error('no album yet');
      return found;
    });
    const key = () => within(row).getByRole('button', {name: 'Hent nu'});
    photoAlbum.add('A-5');
    photoAlbum.add('A-6');
    await user.click(key());
    expect(await within(row).findByText('Henter …')).toBeTruthy();
    expect(key().hasAttribute('data-disabled')).toBe(true);
    act(() => {
      release();
    });
    expect(await within(row).findByText('2 nye billeder')).toBeTruthy();
    // The key is ready again at once (a photo added a moment later is fetched by the next tap).
    expect(fake.calls.filter(call => call.service === 'photos_refresh')).toHaveLength(1);
    expect(key().hasAttribute('data-disabled')).toBe(false);
    await user.click(key());
    await waitFor(() => {
      expect(fake.calls.filter(call => call.service === 'photos_refresh')).toHaveLength(2);
    });
    act(() => {
      release();
    });
    expect(await within(row).findByText('Ingen nye billeder')).toBeTruthy();
    // iCloud refuses: its own words, not »Ingen nye«.
    fake.handle('podvoice.photos_refresh', () => {
      photoAlbum.error = 'offline';
      return {response: albumAnswer()};
    });
    await user.click(key());
    expect(await within(row).findByText(/Ingen forbindelse til iCloud/)).toBeTruthy();
    expect(within(row).queryByText('Ingen nye billeder')).toBeNull();
    // Home Assistant does not answer at all.
    fake.handle('podvoice.photos_refresh', () => {
      throw new Error('refused');
    });
    await user.click(key());
    expect(await within(row).findByText('Kunne ikke hente billeder. Prøv igen.')).toBeTruthy();
  });

  it('a fetch that takes 20 s (the integration allows 90) is not told as failed', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const user = userEvent.setup({advanceTimers: vi.advanceTimersByTime});
      mount();
      const handler = fake.handlerOf('podvoice.photos_refresh');
      fake.handle('podvoice.photos_refresh', (...args) => new Promise(resolve => {
        setTimeout(() => { resolve(handler?.(...args)); }, 20_000);
      }));
      const sheet = await openSheet(user);
      const row = await waitFor(() => {
        const found = sheet.querySelector<HTMLElement>('[data-photo-album]');
        if (!found?.textContent.includes('4 billeder')) throw new Error('no album yet');
        return found;
      });
      photoAlbum.add('A-5');
      await user.click(within(row).getByRole('button', {name: 'Hent nu'}));
      await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
      expect(row.textContent).not.toContain('Kunne ikke hente billeder');
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(row.textContent).toContain('1 nyt billede');
    } finally { vi.useRealTimers(); }
  });

  it('Fotoalbum without a link says where to set it, and has no »Hent nu«', async () => {
    const user = userEvent.setup();
    photoAlbum.configured = false;
    mount();
    const sheet = await openSheet(user);
    expect(await within(sheet).findByText(NO_ALBUM_TEXT)).toBeTruthy();
    expect(within(sheet).queryByRole('button', {name: 'Hent nu'})).toBeNull();
  });

  it('Natskærm is kept in Home Assistant, which dims the screen at night', async () => {
    const user = userEvent.setup();
    mount();
    const sheet = await openSheet(user);
    expect(await within(sheet).findByText(nightSummary('21:00', '07:00', 10))).toBeTruthy();
    expect(within(sheet).getByText('21.00–07.00 · 10 %')).toBeTruthy();
    await user.click(within(sheet).getByRole('switch', {name: 'Natskærm'}));
    await waitFor(() => {
      expect(wallSettings.autoDim).toBe(false);
    });
    expect(fake.calls.find(call => call.service === 'wall' && 'auto_dim' in call.data)?.data).toEqual({auto_dim: false});
    // Without kiosk mode the row has no level: only Ro changes.
    act(() => {
      fake.patch(WALL.kiosk, 'off');
    });
    await user.click(within(sheet).getByRole('button', {name: 'Luk'}));
    const again = await openSheet(user);
    expect(await within(again).findByText('21.00–07.00')).toBeTruthy();
  });

  it('Natskærm opens its own view: Fra, Til and Lysstyrke om natten, saved in Home Assistant; Tilbage returns',
    async () => {
      const user = userEvent.setup();
      mount();
      const sheet = await openSheet(user);
      await within(sheet).findByText('21.00–07.00 · 10 %');
      await user.click(within(sheet).getByRole('button', {name: 'Natskærm, 21.00–07.00 · 10 %'}));
      const view = await screen.findByRole('dialog', {name: 'Natskærm'});
      expect(within(view).getByText(NIGHT_NOTE)).toBeTruthy();
      expect(within(view).getByRole('switch', {name: 'Natskærm'})).toBeTruthy();
      // Fra 21.00 → 22.00 in two taps, saved once; Til 07.00 → 06.30.
      await user.click(within(view).getByRole('button', {name: 'Fra en halv time senere'}));
      await user.click(within(view).getByRole('button', {name: 'Fra en halv time senere'}));
      await user.click(within(view).getByRole('button', {name: 'Til en halv time tidligere'}));
      // Ro follows at once.
      expect(useScreenSettings.getState()).toMatchObject({nightFrom: '22:00', nightUntil: '06:30'});
      await waitFor(() => {
        expect(wallSettings).toMatchObject({nightFrom: '22:00', nightUntil: '06:30'});
      });
      expect(fake.calls.filter(call => call.service === 'wall' && 'night_from' in call.data)).toHaveLength(1);
      const level = within(view).getByRole('slider', {name: 'Lysstyrke om natten'});
      expect((level as HTMLInputElement).value).toBe('10');
      act(() => {
        level.focus();
      });
      await user.keyboard('{ArrowRight}');
      await waitFor(() => {
        expect(wallSettings.nightBrightness).toBe(11);
      });
      await user.click(within(view).getByRole('button', {name: 'Tilbage'}));
      const main = await screen.findByRole('dialog', {name: 'Skærm og enhed'});
      expect(await within(main).findByText('22.00–06.30 · 11 %')).toBeTruthy();
      // Focus is back on Natskærm's row (the sheet keeps the keyboard: Escape still closes it).
      await waitFor(() => {
        expect(document.activeElement?.getAttribute('data-opens')).toBe('night');
      });
      // Without kiosk mode the view has no night level and says the screen is not dimmed.
      act(() => {
        fake.patch(WALL.kiosk, 'off');
      });
      await user.click(within(main).getByRole('button', {name: 'Luk'}));
      const again = await openSheet(user);
      await user.click(await within(again).findByRole('button', {name: 'Natskærm, 22.00–06.30'}));
      const plain = await screen.findByRole('dialog', {name: 'Natskærm'});
      expect(within(plain).getByText(NIGHT_NOTE_NO_KIOSK)).toBeTruthy();
      expect(within(plain).queryByRole('slider')).toBeNull();
    });

  it('a time steps by half an hour and never onto the other end of the night', () => {
    expect(stepTime('21:00', '07:00', 30)).toBe('21:30');
    expect(stepTime('23:30', '07:00', 30)).toBe('00:00');
    expect(stepTime('00:00', '07:00', -30)).toBe('23:30');
    expect(stepTime('06:30', '07:00', 30)).toBe('07:30');
  });

  // Green, 30 Nov: the iPad dims at once but reports its kiosk brightness sensor only now and then.
  it('the wall is the device Home Assistant names for this user, not the first kiosk device by name', async () => {
    const user = userEvent.setup();
    mount();
    // An iPhone that also has kiosk sensors and sorts first by name.
    act(() => {
      fake.addEntities([
        {entity_id: 'sensor.anna_iphone_kiosk_brightness', state: '40', attributes: {},
          last_changed: '', last_updated: ''},
        {entity_id: 'binary_sensor.anna_iphone_kiosk_mode', state: 'on', attributes: {},
          last_changed: '', last_updated: ''},
      ], {'sensor.anna_iphone_kiosk_brightness': {entity_id: 'sensor.anna_iphone_kiosk_brightness',
        device_id: 'device-anna', platform: 'mobile_app'}},
      {'device-anna': {id: 'device-anna', area_id: null, name: 'Annas iPhone', model: 'iPhone 15'}});
    });
    expect(findWallDevices(fake.hass)[0]?.slug).toBe('anna_iphone');
    const sheet = await openSheet(user);
    await openAbout(user, sheet);
    await waitFor(() => {
      expect(within(sheet).getByText('iPad Air · Køkken-iPad')).toBeTruthy();
    });
  });
});

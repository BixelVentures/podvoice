// Lys and Hjem's Lys widget against the fake HA with the owner's Hue shape (lib/ha/fixtures/lights.ts): Hue room
// groups are the rooms' power, never lamps; scenes come from the area and the active one from Hue's scene select;
// unavailable lamps are shown, locked and uncounted; »Sluk alt« / »Gendan lys«; a drag never switches a lamp.
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {HUE} from '../../lib/ha/fixtures/lights';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {haKeys, transport} from '../../lib/ha/transport';
import type {Link} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetTapGuard} from '../../ui';
import {resetNav} from '../nav';
import {Shell} from '../Shell';
import {HOME_KEY_MS} from './Lights';
import {useLightSession} from './light-session';

let fake: FakeHass;

function mount(prepare?: (own: FakeHass) => void, confirmMs = 30) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  prepare?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(<Providers><Shell /></Providers>);
}

const lightCalls = () => fake.calls.filter(call => call.domain === 'light' || call.domain === 'scene');

async function openLights(user: ReturnType<typeof userEvent.setup>, {lamps = true} = {}) {
  await user.click(screen.getByRole('button', {name: /^Lys/}));
  const panel = await screen.findByRole('region', {name: 'Køkkenalrum'});
  // The lamp fold is closed whenever Lys opens (owner decision, 27 Nov); most tests need the lamps.
  if (lamps) await user.click(within(panel).getByRole('button', {name: /^Lamper/}));
  return panel;
}

const card = (id: string) => within(screen.getByRole('region', {name: 'Rum'}))
  .getByText(id === 'stue' ? 'Stue' : 'Køkkenalrum').closest<HTMLElement>('[data-room-id]') ?? document.body;
const roomSwitch = (id: string) => within(card(id)).getByRole<HTMLInputElement>('switch');

describe('Lys with Philips Hue', () => {
  beforeEach(() => {
    resetNav();
    resetTapGuard();
    commands.store.setState({wishes: {}, outcomes: {}});
    useLightSession.setState({selected: null, restore: null, at: 0, off: false, pressed: null});
  });

  it('Hjem: one fact about the wall’s room, never its name, and no cryptic »+N« for the other rooms', () => {
    mount();
    // Køkkenalrum's Hue scene select says Natlys: the active scene is the fact.
    const widget = screen.getByRole('button', {name: /^Lys/});
    expect(widget.getAttribute('aria-label')).toBe('Lys, Tændt · Natlys');
    expect(within(widget).queryByText('+1')).toBeNull();
    expect(within(widget).queryByText(/Køkkenalrum/)).toBeNull();
  });

  it('Hjem: without a scene, how many lamps are on (the room group is no lamp: »1 af 2«, never »… af 3«)', () => {
    mount();
    act(() => {
      fake.patch(HUE.kokkenSelect, 'unknown');
    });
    const widget = screen.getByRole('button', {name: /^Lys/});
    expect(widget.getAttribute('aria-label')).toBe('Lys, Tændt · 1 af 2 tændt');
    expect(within(widget).getByText('1 af 2 tændt')).toBeTruthy();
  });

  it('the room’s state is its Hue group’s: unpowered bulbs are »Ikke forbundet«, the room is »Tændt«', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.patch('light.kokken_loft', 'unavailable');
      fake.patch('light.kokken_o', 'unavailable');
      // Hue keeps the room group on (the owner's kitchen, 27 Nov: the group on, both bulbs without power).
      fake.patch(HUE.kokkenGroup, 'on', {brightness: 255});
    });
    const widget = screen.getByRole('button', {name: /^Lys/});
    expect(widget.getAttribute('aria-label')).toBe('Lys, Tændt · Lysstyrke 100 %');
    const panel = await openLights(user);
    const card = document.querySelector<HTMLElement>('[data-room-id="kokken"]');
    expect(card?.textContent).toContain('Tændt');
    expect(card?.textContent).not.toContain('Status ukendt');
    expect(within(panel).queryByText('Status ukendt')).toBeNull();
    expect(within(panel).getAllByText('Ikke forbundet')).toHaveLength(2);
  });

  it('the lamp fold is closed whenever Lys opens, whatever it was before', async () => {
    const user = userEvent.setup();
    mount();
    const panel = await openLights(user);
    expect(within(panel).getByRole('button', {name: /^Lamper/}).getAttribute('aria-expanded')).toBe('true');
    await user.click(screen.getByRole('button', {name: 'Tilbage'}));
    const again = await openLights(user, {lamps: false});
    expect(within(again).getByRole('button', {name: /^Lamper/}).getAttribute('aria-expanded')).toBe('false');
  });

  it('rooms: this screen’s room first, groups and unplaced lamps never shown as lamps', async () => {
    const user = userEvent.setup();
    mount();
    const panel = await openLights(user);
    const cards = [...document.querySelectorAll('[data-room-id]')].map(node => node.getAttribute('data-room-id'));
    expect(cards).toEqual(['kokken', 'stue']);
    expect(within(panel).getByText('1 af 2 lamper tændt')).toBeTruthy();
    expect(within(panel).getByText('2 stk.')).toBeTruthy();
    const lamps = [...panel.querySelectorAll('[data-lamp-id]')].map(node => node.getAttribute('data-lamp-id'));
    expect(lamps).toEqual(['light.kokken_loft', 'light.kokken_o']);
    expect(document.querySelector(`[data-lamp-id="${HUE.unplaced}"]`)).toBeNull();
  });

  it('a room’s switch powers its Hue group in one call and shows the wish at once', async () => {
    const user = userEvent.setup();
    mount();
    await openLights(user);
    const power = screen.getByRole('switch', {name: 'Sluk alle lys i Køkkenalrum'});
    await user.click(power);
    expect(lightCalls()).toEqual([expect.objectContaining({domain: 'light', service: 'turn_off',
      entityId: HUE.kokkenGroup})]);
    // The lamps follow the room's switch at once; HA's group state confirms it.
    expect(screen.getByRole<HTMLInputElement>('switch', {name: 'Tænd Køkken loft'}).checked).toBe(false);
    await waitFor(() => {
      expect(fake.hass.states['light.kokken_loft']?.state).toBe('off');
    });
    await waitFor(() => {
      expect(commands.store.getState().wishes[`${HUE.kokkenGroup}:power`]).toBeUndefined();
    });
    expect(screen.getByRole('switch', {name: 'Tænd alle lys i Køkkenalrum'})).toBeTruthy();
  });

  it('scenes: the select’s scene is chosen; a tap runs scene.turn_on and shows it chosen before HA confirms', async () => {
    const user = userEvent.setup();
    mount(undefined, 400);
    const panel = await openLights(user);
    const scenes = within(panel).getByRole('group', {name: 'Scener i Køkkenalrum'});
    expect(within(scenes).getByRole('button', {name: /Natlys/}).getAttribute('aria-pressed')).toBe('true');
    // A scene with Hue's brightness shows it; one without shows no % (never invented).
    expect(within(scenes).getByRole('button', {name: /Natlys/}).textContent).toBe('Natlys50 %');
    expect(within(scenes).getByRole('button', {name: 'Slap af'}).textContent).toBe('Slap af');
    await user.click(within(scenes).getByRole('button', {name: /Læs/}));
    expect(lightCalls().at(-1)).toMatchObject({domain: 'scene', service: 'turn_on',
      entityId: 'scene.kokkenalrum_kokkenalrum_laes'});
    const laes = within(scenes).getByRole('button', {name: /Læs/});
    expect(laes.getAttribute('aria-pressed')).toBe('true');
    expect(laes.getAttribute('data-sending')).toBe('true');
    await waitFor(() => {
      expect(fake.hass.states[HUE.kokkenSelect]?.state).toBe('Læs');
    });
    await waitFor(() => {
      expect(within(scenes).getByRole('button', {name: /Læs/}).getAttribute('data-sending')).toBeNull();
    });
    expect(within(scenes).getByRole('button', {name: /Natlys/}).getAttribute('aria-pressed')).toBe('false');
  });

  it('a lamp change leaves the scene: the select says so and no tile stays chosen', async () => {
    const user = userEvent.setup();
    mount();
    const panel = await openLights(user);
    await user.click(screen.getByRole('switch', {name: 'Tænd Køkkenø'}));
    await waitFor(() => {
      expect(fake.hass.states[HUE.kokkenSelect]?.state).toBe('unknown');
    });
    const scenes = within(panel).getByRole('group', {name: 'Scener i Køkkenalrum'});
    expect(within(scenes).getAllByRole('button').filter(tile => tile.getAttribute('aria-pressed') === 'true'))
      .toEqual([]);
  });

  it('unavailable lamps are shown locked and counted neither on nor off; the fold opens with more than two', async () => {
    const user = userEvent.setup();
    mount();
    await openLights(user);
    const stue = document.querySelector<HTMLElement>('[data-room-id="stue"]');
    if (!stue) throw Error('no Stue card');
    await user.click(within(stue).getByRole('button', {pressed: false}));
    const panel = await screen.findByRole('region', {name: 'Stue'});
    expect(within(panel).getByText('1 af 3 lamper tændt')).toBeTruthy();
    expect(within(panel).getByText('3 stk.')).toBeTruthy();
    // Three lamps: the fold starts closed.
    const fold = within(panel).getByRole('button', {name: /Lamper/});
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    await user.click(fold);
    const mushroom = within(panel).getByRole<HTMLInputElement>('switch', {name: 'Tænd Mushroom'});
    expect(mushroom.disabled).toBe(true);
    expect(within(panel).getAllByText('Ikke forbundet')).toHaveLength(2);
  });

  // The key turns once the lights are off and a second tap can no longer be the same press.
  const restoreKey = () => screen.findByRole('button', {name: 'Gendan lyset i hjemmet som før slukning'},
    {timeout: 3000});

  it('»Sluk alt« tapped twice turns the lights off once and never on again', async () => {
    const user = userEvent.setup();
    mount();
    await openLights(user, {lamps: false});
    const key = screen.getByRole('button', {name: 'Sluk alle lys i hjemmet'});
    await user.click(key);
    await act(() => new Promise(resolve => setTimeout(resolve, 350)));
    expect(roomSwitch('kokken').checked).toBe(false);
    await user.click(key);
    expect(key.textContent).toContain('Sluk alt');
    expect(lightCalls().map(call => call.service)).toEqual(['turn_off', 'turn_off']);
  });

  it('»Gendan lys« stays when Home Assistant refuses it, and goes once a light is on again', async () => {
    const user = userEvent.setup();
    mount();
    await openLights(user, {lamps: false});
    await user.click(screen.getByRole('button', {name: 'Sluk alle lys i hjemmet'}));
    const key = await restoreKey();
    fake.mode = 'refuse';
    await user.click(key);
    expect(await within(card('kokken')).findByText('Blev afvist')).toBeTruthy();
    await act(() => new Promise(resolve => setTimeout(resolve, HOME_KEY_MS + 100)));
    fake.mode = 'confirm';
    fake.calls.length = 0;
    await user.click(await restoreKey());
    expect(lightCalls().map(call => call.entityId)).toEqual(['light.kokken_loft', 'light.stue_lampe']);
    await screen.findByRole('button', {name: 'Sluk alle lys i hjemmet'}, {timeout: 3000});
    expect(useLightSession.getState().restore).toBeNull();
  }, 15_000);

  it('»Sluk alt« again after one room refused still brings every lamp back', async () => {
    const user = userEvent.setup();
    let refusing = true;
    mount(own => {
      const real = own.handlerOf('light.turn_off');
      own.handle('light.turn_off', (data, entityId, returned) => {
        if (refusing && entityId === HUE.stueGroup) throw Object.assign(new Error('no'), {code: 'not_allowed'});
        return real?.(data, entityId, returned);
      });
    });
    await openLights(user, {lamps: false});
    await user.click(screen.getByRole('button', {name: 'Sluk alle lys i hjemmet'}));
    await act(() => new Promise(resolve => setTimeout(resolve, HOME_KEY_MS + 100)));
    refusing = false;
    await user.click(screen.getByRole('button', {name: 'Sluk alle lys i hjemmet'}));
    const key = await restoreKey();
    fake.calls.length = 0;
    await user.click(key);
    expect(lightCalls().map(call => call.entityId)).toEqual(['light.kokken_loft', 'light.stue_lampe']);
  }, 15_000);

  it('»Sluk alt« turns every lit room off and »Gendan lys« brings the same lamps back at their level', async () => {
    const user = userEvent.setup();
    mount();
    await openLights(user);
    await user.click(screen.getByRole('button', {name: 'Sluk alle lys i hjemmet'}));
    expect(lightCalls().map(call => [call.service, call.entityId])).toEqual([
      ['turn_off', HUE.kokkenGroup], ['turn_off', HUE.stueGroup]]);
    const restore = await restoreKey();
    expect(restore.textContent).toContain('Gendan lys');
    fake.calls.length = 0;
    await user.click(restore);
    expect(lightCalls().map(call => [call.service, call.entityId, call.data.brightness_pct])).toEqual([
      ['turn_on', 'light.kokken_loft', 50], ['turn_on', 'light.stue_lampe', 100]]);
    await screen.findByRole('button', {name: 'Sluk alle lys i hjemmet'}, {timeout: 3000});
  }, 15_000);

  it('a room that is not the chosen one says on its own card that it refused', async () => {
    const user = userEvent.setup();
    mount();
    await openLights(user, {lamps: false});
    fake.mode = 'refuse';
    await user.click(roomSwitch('stue'));
    expect(await within(card('stue')).findByText('Blev afvist')).toBeTruthy();
    expect(roomSwitch('stue').checked).toBe(true);
    expect(within(card('kokken')).queryByText('Blev afvist')).toBeNull();
    // Another change in the room leaves it standing; the room turning off after all ends it.
    act(() => {
      fake.patch(HUE.stueGroup, 'on', {brightness: 91});
    });
    expect(within(card('stue')).getByText('Blev afvist')).toBeTruthy();
    act(() => {
      fake.patch(HUE.stueGroup, 'off', {brightness: null});
      fake.patch('light.stue_lampe', 'off', {brightness: null});
    });
    expect(within(card('stue')).getByText('Slukket')).toBeTruthy();
  });

  it('»Sluk alt« with one room that refuses: that room’s card says so, the other is off', async () => {
    const user = userEvent.setup();
    mount(own => {
      const real = own.handlerOf('light.turn_off');
      own.handle('light.turn_off', (data, entityId, returned) => {
        if (entityId === HUE.stueGroup) throw Object.assign(new Error('no'), {code: 'home_assistant_error'});
        return real?.(data, entityId, returned);
      });
    });
    await openLights(user, {lamps: false});
    await user.click(screen.getByRole('button', {name: 'Sluk alle lys i hjemmet'}));
    expect(await within(card('stue')).findByText('Blev afvist')).toBeTruthy();
    expect(roomSwitch('stue').checked).toBe(true);
    expect(within(card('kokken')).getByText('Slukket')).toBeTruthy();
  });

  it('a lamp turned on right after its room was turned off stays on: the newest press wins', async () => {
    const user = userEvent.setup();
    mount(undefined, 300);
    await openLights(user);
    await user.click(roomSwitch('kokken'));
    const off = screen.getByRole<HTMLInputElement>('switch', {name: 'Tænd Køkken loft'});
    expect(off.checked).toBe(false);
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    await user.click(off);
    // The room's »off« lands, then the lamp's own »on«: its switch never leaves »on« meanwhile.
    for (let step = 0; step < 30; step += 1) {
      await act(() => new Promise(resolve => setTimeout(resolve, 20)));
      expect(screen.getByRole<HTMLInputElement>('switch', {name: 'Sluk Køkken loft'}).checked).toBe(true);
    }
    expect(fake.hass.states['light.kokken_loft']?.state).toBe('on');
    expect(roomSwitch('kokken').checked).toBe(true);
  });

  it('the room’s brightness sets its group; a lamp’s own slider sets that lamp', async () => {
    const user = userEvent.setup();
    mount();
    const panel = await openLights(user);
    const room = within(panel).getByRole('slider', {name: 'Lysstyrke'});
    fireEvent.keyDown(room, {key: 'ArrowRight'});
    expect(lightCalls().at(-1)).toMatchObject({service: 'turn_on', entityId: HUE.kokkenGroup,
      data: {brightness_pct: 51}});
    const lamp = within(panel).getByRole('slider', {name: 'Lysstyrke for Køkken loft'});
    fireEvent.keyDown(lamp, {key: 'ArrowLeft'});
    expect(lightCalls().at(-1)).toMatchObject({service: 'turn_on', entityId: 'light.kokken_loft'});
  });

  it('a horizontal drag that starts on a lamp’s switch never switches it; a tap does', async () => {
    const user = userEvent.setup();
    mount();
    await openLights(user);
    const lamp = screen.getByRole('switch', {name: 'Tænd Køkkenø'});
    const label = lamp.closest('label');
    if (!label) throw Error('no label');
    await user.pointer([
      {keys: '[MouseLeft>]', target: label, coords: {clientX: 600, clientY: 700}},
      {target: label, coords: {clientX: 640, clientY: 702}},
      {target: label, coords: {clientX: 700, clientY: 703}},
      {keys: '[/MouseLeft]', target: label, coords: {clientX: 700, clientY: 703}},
    ]);
    expect(lightCalls()).toEqual([]);
    expect(screen.getByRole<HTMLInputElement>('switch', {name: 'Tænd Køkkenø'}).checked).toBe(false);
    await user.click(lamp);
    expect(lightCalls()).toEqual([expect.objectContaining({service: 'turn_on', entityId: 'light.kokken_o'})]);
  });

  it('uses past tense for known rooms and lamps only while disconnected', async () => {
    const user = userEvent.setup();
    mount();
    const panel = await openLights(user);
    const rooms = within(screen.getByRole('region', {name: 'Rum'}));
    act(() => {
      fake.setConnected(false);
    });
    expect(rooms.getAllByText('Var tændt')).toHaveLength(2);
    expect(within(panel).getByText('Var tændt')).toBeTruthy();
    expect(within(panel).getByText('Var slukket')).toBeTruthy();
    act(() => {
      fake.setConnected(true);
    });
    expect(rooms.getAllByText('Tændt')).toHaveLength(2);
    expect(within(panel).getByText('Tændt')).toBeTruthy();
    expect(within(panel).getByText('Slukket')).toBeTruthy();
    expect(within(panel).getByText('1 af 2 lamper tændt')).toBeTruthy();
    expect(lightCalls()).toEqual([]);
  });

  it('without a link: the last known lamps stay (never »Status ukendt« or off); a tap answers, as not sent', async () => {
    const user = userEvent.setup();
    mount();
    const panel = await openLights(user);
    expect(within(panel).getByText('1 af 2 lamper tændt')).toBeTruthy();
    act(() => {
      fake.setConnected(false);
    });
    // Offline never adds a row (G7): the topbar says it; the room keeps what HA last said, and the ceiling light that
    // was on is still shown on.
    expect(screen.queryByText('Lysoplysninger kunne ikke hentes. Prøv igen.')).toBeNull();
    expect(within(panel).queryAllByText('Status ukendt')).toHaveLength(0);
    expect(within(panel).getByText('1 af 2 lamper var tændt')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('switch', {name: 'Sluk Køkken loft'}).checked).toBe(true);
    // Under 30 minutes old: no age is said.
    expect(within(panel).queryByText(/^Opdateret/)).toBeNull();
    await user.click(screen.getByRole('switch', {name: 'Tænd Køkkenø'}));
    expect(await screen.findByText('Ikke sendt – ingen forbindelse')).toBeTruthy();
    expect(lightCalls()).toEqual([]);
  });

  it.each([
    ['12:00', 'Opdateret 11.15'],
    ['00:00', 'Opdateret i går 23.15'],
  ] as const)('without a link for over 30 minutes: K-Fresh on Lys and Hjem at %s', async (time, expected) => {
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(new Date(`2026-12-17T${time}:00+01:00`));
    const user = userEvent.setup();
    mount();
    const panel = await openLights(user);
    act(() => {
      fake.setConnected(false);
    });
    const lostAt = Date.now() - 45 * 60_000;
    act(() => {
      queryClient.setQueryData<Link>(haKeys.link, old => ({connected: false, generation: old?.generation ?? 0, lostAt}));
    });
    expect(await within(panel).findByText(expected)).toBeTruthy();
    expect(within(panel).queryAllByText('Status ukendt')).toHaveLength(0);
  });

  it('no lights in HA: »Ikke forbundet« with »Opdater lys«; Hjem says the same', async () => {
    const user = userEvent.setup();
    mount();
    act(() => {
      fake.removeEntities(Object.keys(fake.hass.states).filter(id => id.startsWith('light.')));
    });
    expect(screen.getByRole('button', {name: /^Lys, Ikke forbundet/})).toBeTruthy();
    await user.click(screen.getByRole('button', {name: /^Lys/}));
    expect(await screen.findByRole('heading', {name: 'Ikke forbundet'})).toBeTruthy();
    expect(screen.getByText('Forbind lys i Home Assistant for at se og styre dem her.')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Opdater lys'}));
  });
});

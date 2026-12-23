// Three fingers to the right on Hjem open »Huset« (owner, 23 Dec), as the family's hands meet the wall: whole touch
// sequences on the real shell. And the house itself: looked around in with fingers, honest without a file.
import {act, render, screen, waitFor} from '@testing-library/react';
import {userEvent} from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetTapGuard} from '../ui';
import {Fingers} from '../test/fingers';
import {BOAT, PARKED} from '../test/house';
import {currentScreen, resetNav, useNav} from './nav';
import {useRest} from './Rest';
import {Shell} from './Shell';
import {resetWallTalk, useWallTalk} from './wall-talk';

const reduced = vi.hoisted(() => ({on: false}));
vi.mock('motion/react', async importOriginal => ({...await importOriginal<object>(),
  useReducedMotion: () => reduced.on}));

let fake: ReturnType<typeof createFakeHass>;
let view: ReturnType<typeof render>;

beforeEach(() => {
  reduced.on = false;
  resetNav();
  resetTapGuard();
  fake = createFakeHass({onChange: hass => { transport.setHass(hass); }});
  fake.commands.set('podvoice/house_read', () => ({house: BOAT}));
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1132);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(692);
  view = render(<Providers><Shell /></Providers>);
});
afterEach(() => {
  useRest.setState({active: false, mounted: false});
  resetWallTalk();
  vi.restoreAllMocks();
});

const on = () => currentScreen(useNav.getState());
const reads = () => fake.ws.filter(message => message.type === 'podvoice/house_read').length;
const find = (selector: string) => {
  const node = view.container.querySelector(selector);
  if (!node) throw Error(`missing ${selector}`);
  return node;
};
const tile = () => find('[data-screen="home"] [data-widget] button, [data-screen="home"] button[data-widget]');

/** Three fingers land on `target` and go (dx, dy) in ten moves. */
function hand(target: Element, dx: number, dy = 0, {count = 3, lift = true} = {}) {
  const fingers = new Fingers();
  for (let id = 1; id <= count; id++) fingers.land(id, {x: 300 + id * 70, y: 400 + (id % 2) * 30}, target);
  for (let n = 0; n < 10; n++) fingers.move(dx / 10, dy / 10);
  if (lift) fingers.lift();
  return fingers;
}

describe('three fingers on Hjem', () => {
  it('open the house to the right, press nothing on the way, and go back to the left', async () => {
    const calls = fake.calls.length;
    hand(tile(), 200);
    expect(on()).toBe('house');
    expect(useNav.getState().stack).toHaveLength(2);
    await waitFor(() => { expect(screen.getByRole('heading', {level: 1}).textContent).toBe('Huset'); });
    expect(fake.calls).toHaveLength(calls);
    await waitFor(() => { expect(view.container.querySelector('#house')).toBeTruthy(); });
    hand(find('#house'), -200);
    expect(on()).toBe('home');
  });

  it('the house also goes back by Tilbage, and home by itself', async () => {
    hand(tile(), 200);
    await userEvent.setup().click(screen.getByRole('button', {name: /Tilbage/}));
    expect(on()).toBe('home');
    hand(tile(), 200);
    act(() => { useNav.getState().idle(); });
    expect(on()).toBe('home');
  });

  it.each([
    ['one finger', 200, 0, 1], ['two fingers', 200, 0, 2], ['four fingers', 200, 0, 4], ['five fingers', 200, 0, 5],
    ['to the left', -200, 0, 3], ['up', 0, -200, 3], ['down', 0, 200, 3], ['on a slant', 160, 150, 3],
    ['a short way', 24, 0, 3],
  ])('%s: nothing', (_name, dx, dy, count) => {
    const calls = fake.calls.length;
    hand(tile(), dx, dy, {count});
    expect(on()).toBe('home');
    expect(fake.calls).toHaveLength(calls);
  });

  it('three fingers that only tap press nothing', () => {
    const calls = fake.calls.length;
    const fingers = new Fingers();
    for (let id = 1; id <= 3; id++) fingers.land(id, {x: 300 + id * 60, y: 400}, tile());
    fingers.lift();
    expect(on()).toBe('home');
    expect(fake.calls).toHaveLength(calls);
    // And the wall is itself again for the next finger.
    fingers.land(9, {x: 300, y: 400}, find('#open-talk, [data-opens="weather"]'));
    fingers.lift();
    expect(document.documentElement.hasAttribute('data-pv-hand')).toBe(false);
  });

  it('a finger that lifts midway, a pinch, and touches the system takes: nothing', () => {
    const midway = new Fingers();
    for (let id = 1; id <= 3; id++) midway.land(id, {x: 300 + id * 60, y: 400}, tile());
    midway.move(60, 0);
    midway.lift(2);
    for (let n = 0; n < 6; n++) midway.move(40, 0);
    midway.rest(200);
    midway.lift();
    expect(on()).toBe('home');
    const pinch = new Fingers();
    for (let id = 1; id <= 3; id++) pinch.land(id, {x: 300 + id * 60, y: 400}, tile());
    for (let n = 0; n < 8; n++) pinch.move(25, 0, [3]);
    pinch.move(60, 0);
    pinch.lift();
    expect(on()).toBe('home');
    const taken = hand(tile(), 70, 0, {lift: false});
    taken.cancel();
    expect(on()).toBe('home');
    expect(document.documentElement.hasAttribute('data-pv-hand')).toBe(false);
  });

  it('nothing scrolls under the hand, and one finger scrolls as before', () => {
    const fingers = hand(tile(), 40, 0, {lift: false});
    expect(document.documentElement.hasAttribute('data-pv-hand')).toBe(true);
    expect(fingers.move(2, 0)).toBe(true);
    fingers.lift(1, 2);
    expect(document.documentElement.hasAttribute('data-pv-hand')).toBe(true);
    fingers.lift();
    expect(document.documentElement.hasAttribute('data-pv-hand')).toBe(false);
    hand(tile(), 0, 60, {count: 1, lift: false});
    expect(document.documentElement.hasAttribute('data-pv-hand')).toBe(false);
  });

  it('a hold that has begun never comes: the third finger calls it off', () => {
    vi.useFakeTimers();
    try {
      const talk = find('#open-talk');
      const fingers = hand(talk, 10, 0, {lift: false});
      act(() => { vi.advanceTimersByTime(3000); });
      fingers.lift();
      expect(useWallTalk.getState().phase).toBe('idle');
      expect(on()).toBe('home');
    } finally {
      vi.useRealTimers();
    }
  });

  it('not under Ro, a dialog or the alarm, nor during a conversation', () => {
    act(() => { useRest.setState({active: true}); });
    hand(tile(), 200);
    expect(on()).toBe('home');
    act(() => { useRest.setState({active: false}); });
    for (const role of ['dialog', 'alertdialog']) {
      const over = document.createElement('div');
      over.setAttribute('role', role);
      document.body.append(over);
      hand(tile(), 200);
      over.remove();
      expect(on(), role).toBe('home');
    }
    act(() => { useWallTalk.setState({phase: 'listening'}); });
    hand(tile(), 200);
    expect(on()).toBe('home');
    // Something that comes over Hjem while the hand moves stops it too.
    act(() => { useWallTalk.setState({phase: 'idle'}); });
    const fingers = hand(tile(), 60, 0, {lift: false});
    act(() => { useRest.setState({active: true}); });
    for (let n = 0; n < 5; n++) fingers.move(20, 0);
    fingers.lift();
    expect(on()).toBe('home');
  });

  it('means nothing on any other screen', () => {
    act(() => { useNav.getState().push('lights'); });
    hand(find('[data-screen="lights"]'), 200);
    hand(find('[data-screen="lights"]'), -200);
    expect(on()).toBe('lights');
  });

  it('nothing on Hjem tells of it, and the file is not asked for', () => {
    expect(find('[data-screen="home"]').textContent).not.toMatch(/Huset|tre fingre/i);
    expect(view.container.querySelector('[data-opens="house"]')).toBeNull();
    hand(tile(), 24);
    expect(reads()).toBe(0);
  });
});

describe('the house', () => {
  const open = async () => {
    act(() => { useNav.getState().push('house'); });
    await waitFor(() => { expect(view.container.querySelector('#house')).toBeTruthy(); });
  };
  const place = (node: Element) => {
    const [x = 0, y = 0] = [...(node as HTMLElement).style.transform.matchAll(/-?[\d.]+(?=px)/g)].map(m => Number(m[0]));
    return {x, y};
  };
  const focus = () => (find('#house') as HTMLElement).dataset.focus;
  const names = () => [...view.container.querySelectorAll('[data-room]')];
  const tapAt = (spot: {x: number; y: number}) => {
    const fingers = new Fingers();
    fingers.land(1, spot, find('#house'));
    fingers.lift();
  };
  const later = (ms: number) => act(() => new Promise(done => { setTimeout(done, ms); }));

  it('names every storey and room, a name only ever as text', async () => {
    await open();
    expect([...view.container.querySelectorAll('[data-storey]')].map(node => node.textContent)).toEqual(['Lastrum', 'Dækket']);
    expect(names().map(node => node.textContent)).toEqual(['Maskinrum', 'Proviant', 'Kabys', '<b>Styrehus</b>']);
    expect(find('#house').querySelector('b')).toBeNull();
    for (const node of names()) {
      const {x, y} = place(node);
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(1132);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(692);
    }
  });

  it('a tap on a room goes there, a tap beside it or a double tap shows everything', async () => {
    await open();
    const home = names().map(place);
    tapAt(home[1] ?? {x: 0, y: 0});
    expect(focus()).toBe('1');
    await later(900);
    const near = place(find('[data-room="1"]'));
    expect(Math.abs(near.x - 566)).toBeLessThan(120);
    expect(names().filter(node => node.hasAttribute('data-away'))).toHaveLength(3);
    tapAt({x: 5, y: 5});
    expect(focus()).toBe('');
    await later(900);
    expect(names().map(place)).toEqual(home);
    tapAt(home[0] ?? {x: 0, y: 0});
    tapAt(home[0] ?? {x: 0, y: 0});
    expect(focus()).toBe('');
  });

  it('one finger turns it, the house in the middle all the way, and it comes to rest at a good angle', async () => {
    await open();
    const before = names().map(place);
    const fingers = new Fingers();
    fingers.land(1, {x: 300, y: 500}, find('#house'));
    for (let n = 0; n < 20; n++) fingers.move(20, 0);
    await later(60);
    const turned = names().map(place);
    expect(turned).not.toEqual(before);
    for (const {x, y} of turned) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(1132);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(692);
    }
    fingers.lift();
    await later(1200);
    const rest = names().map(place);
    await later(200);
    expect(names().map(place)).toEqual(rest);
    expect(focus()).toBe('');
  });

  it('two fingers bring it closer around themselves; lifting one does not move it', async () => {
    await open();
    const area = find('#house');
    const before = names().map(place);
    const gap = (at: {x: number}[]) => Math.abs((at[0]?.x ?? 0) - (at[1]?.x ?? 0));
    const fingers = new Fingers();
    fingers.land(1, {x: 500, y: 340}, area);
    fingers.land(2, {x: 600, y: 340}, area);
    for (let n = 0; n < 5; n++) {
      fingers.move(-10, 0, [1]);
      fingers.move(10, 0, [2]);
    }
    await later(60);
    const pulled = names().map(place);
    expect(gap(pulled) / gap(before)).toBeCloseTo(2, 1);
    fingers.lift(2);
    fingers.move(2, 1);
    await later(900);
    names().map(place).forEach(({x, y}, index) => {
      expect(Math.abs(x - (pulled[index]?.x ?? 0))).toBeLessThan(1);
      expect(Math.abs(y - (pulled[index]?.y ?? 0))).toBeLessThan(1);
    });
    fingers.lift();
    expect(focus()).toBe('');
    // Thrown far away with two fingers: the house stays in sight.
    fingers.land(1, {x: 900, y: 340}, area);
    fingers.land(2, {x: 1000, y: 340}, area);
    for (let n = 0; n < 30; n++) fingers.move(-120, 0);
    fingers.lift();
    await later(1500);
    expect(Math.max(...names().map(node => place(node).x))).toBeGreaterThan(300);
  });

  it('the storeys have keys of their own: up, down, and the whole house', async () => {
    await open();
    const user = userEvent.setup();
    const calls = fake.calls.length;
    const key = (name: string) => screen.getByRole('radio', {name});
    const shown = () => names().filter(node => !node.hasAttribute('data-away')).map(node => node.textContent);
    expect([...view.container.querySelectorAll('[data-storey-key]')].map(node => node.textContent))
      .toEqual(['Dækket', 'Lastrum', 'Hele huset']);
    expect(key('Hele huset').getAttribute('aria-checked')).toBe('true');
    const home = names().map(place);
    await user.click(key('Lastrum'));
    expect(shown()).toEqual(['Maskinrum', 'Proviant', 'Kabys']);
    await user.click(key('Dækket'));
    expect(shown()).toEqual(['<b>Styrehus</b>']);
    // A room says which storey it is on.
    await user.click(key('Hele huset'));
    await later(1200);
    expect(names().map(place)).toEqual(home);
    tapAt(home[0] ?? {x: 0, y: 0});
    expect(focus()).toBe('0');
    expect(key('Lastrum').getAttribute('aria-checked')).toBe('true');
    tapAt({x: 5, y: 5});
    expect(key('Hele huset').getAttribute('aria-checked')).toBe('true');
    expect(fake.calls).toHaveLength(calls);
  });

  it('with less motion every move is there at once', async () => {
    reduced.on = true;
    await open();
    tapAt(place(find('[data-room="1"]')));
    await later(60);
    const near = names().map(place);
    await later(300);
    expect(names().map(place)).toEqual(near);
  });

  it('a room glows when its lights are on in Home Assistant, and only then', async () => {
    const room = fake.hass.areas;
    const [area] = Object.values(room ?? {});
    const lit = {...BOAT, storeys: BOAT.storeys.map((storey, index) => index ? storey : {...storey,
      rooms: storey.rooms.map((one, at) => at ? one : {...one, name: ` ${(area?.name ?? '').toUpperCase()}`})})};
    fake.commands.set('podvoice/house_read', () => ({house: lit}));
    await open();
    const glows = () => names().filter(node => node.hasAttribute('data-lit')).length;
    expect(glows()).toBe(1);
    act(() => { fake.setConnected(false); });
    expect(glows()).toBe(0);
  });

  describe('the car', () => {
    const parked = () => find('#house').getAttribute('data-car');
    const has = (data: object | null, house: object = PARKED) => {
      fake.commands.set('podvoice/house_read', () => ({house}));
      fake.handle('podvoice.vehicle_panel_state', () => ({response: {schema: 'podvoice.vehicle_panel.v1',
        vehicles: data ? [{deviceId: 'boat-car', name: 'Trillebør', status: 'observed', connection: {state: 'online'},
          data}] : []}}));
      act(() => { transport.resync(); });
    };

    it('stands where the plan has it, turns with the house, and is nothing to press', async () => {
      has({locked: true});
      await open();
      await waitFor(() => { expect(parked()).toBe('known'); });
      const calls = fake.calls.length;
      tapAt({x: 5, y: 5});
      expect(fake.calls).toHaveLength(calls);
      act(() => { fake.setConnected(false); });
      expect(parked()).toBe('unknown');
    });

    it.each([
      ['Home Assistant has none', null, PARKED], ['it is driving', {shiftState: 'd'}, PARKED],
      ['the plan has no place for it', {locked: true}, BOAT],
    ])('is not there when %s', async (_name, data, house) => {
      has(data, house);
      await open();
      await later(300);
      expect(parked()).toBeNull();
    });
  });

  it('asks for no frame while nothing moves', async () => {
    await open();
    await later(1200);
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame');
    await later(200);
    const idle = frames.mock.calls.length;
    tapAt(place(find('[data-room="0"]')));
    await later(1500);
    const moved = frames.mock.calls.length;
    expect(moved).toBeGreaterThan(idle);
    await later(200);
    expect(frames.mock.calls).toHaveLength(moved);
  });

  it('is read every time it is opened, and stands while Home Assistant is away', async () => {
    await open();
    expect(reads()).toBe(1);
    act(() => { fake.setConnected(false); });
    expect(find('#house')).toBeTruthy();
    expect(reads()).toBe(1);
    act(() => { fake.setConnected(true); });
    await waitFor(() => { expect(reads()).toBe(2); });
    act(() => { useNav.getState().back(); });
    fake.commands.set('podvoice/house_read', () => ({house: null}));
    act(() => { useNav.getState().push('house'); });
    await waitFor(() => { expect(find('#house-view').textContent).toContain('Jeres hus mangler'); });
  });

  it('without a file says where to choose it', async () => {
    fake.commands.set('podvoice/house_read', () => ({house: null}));
    act(() => { useNav.getState().push('house'); });
    await waitFor(() => { expect(find('#house-view').textContent).toContain('Jeres hus mangler'); });
    expect(find('#house-view').textContent).toMatch(/PodVoice → Konfigurer → Husets plan/);
  });

  it('is quiet and honest offline, with an older integration, and with an answer it cannot use', async () => {
    fake.commands.delete('podvoice/house_read');
    act(() => { useNav.getState().push('house'); });
    await waitFor(() => { expect(find('#house-view').textContent).toContain('skal opdateres'); });
    act(() => { useNav.getState().back(); });
    fake.commands.set('podvoice/house_read', () => ({house: {...BOAT, storeys: [{name: 'x'}]}}));
    act(() => { useNav.getState().push('house'); });
    await waitFor(() => { expect(fake.ws.filter(m => m.type === 'podvoice/house_read').length).toBeGreaterThan(1); });
    expect(view.container.querySelector('#house')).toBeNull();
  });

  it('offline from the start says so', async () => {
    act(() => { fake.setConnected(false); });
    act(() => { useNav.getState().push('house'); });
    await waitFor(() => { expect(find('#house-view').textContent).toContain('ingen forbindelse'); });
  });
});

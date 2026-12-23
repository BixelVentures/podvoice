// The Tesla's keys that are held (the owner, 23 Dec: »Vælg hold inde for Tesla«): »Lås op« and the lid's two ways act
// when the key is full, once, and only for one still fingertip; »Lås« is a tap as before. What the screen may never do
// is open the car for a finger that let go, slid away, was not alone, or lifted while the page stood still.
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {robotVehicleFake} from '../../lib/ha/fixtures/robot-vehicle';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {useVehicleAlready, useVehicleConfirm} from '../../lib/ha/vehicle';
import {KEY_HOLD_MS} from '../../ui';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {TRUNK_CLOSE_LINE} from './Vehicle';

let fake: FakeHass;
type Id = 'door' | 'trunk';

async function mount(setup?: (fake: FakeHass) => void) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 30, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  setup?.(fake);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => {
    useNav.getState().push('vehicle');
  });
  await screen.findByRole('region', {name: 'Bilens status'});
}

const hero = () => screen.getByRole('region', {name: 'Bilens status'});
const key = (id: Id) => {
  const found = hero().querySelector<HTMLElement>(`[data-car-key=${id}]`);
  if (!found) throw new Error(`no ${id} key`);
  return found;
};
const label = (id: Id) => key(id).dataset.label;
const look = (id: Id) => key(id).dataset.look;
const sent = () => fake.calls.filter(call => call.service === 'vehicle_command').map(call => call.data);
// What may reach the car: a confirmed command, or a direct one.
const reached = () => sent().filter(data => data.confirmation !== undefined || data.action === 'lock');
const lid = () => hero().querySelector<HTMLElement>('[data-lid]')?.dataset.lid;
const blinks = () => hero().querySelector<SVGElement>('[data-car-blinks]')?.dataset.carBlinks;
const wait = (ms: number) => act(async () => {
  await new Promise(resolve => setTimeout(resolve, ms));
});

interface Touch {x?: number; y?: number; id?: number; size?: number; first?: boolean; at?: number}
function touch(type: string, target: EventTarget, {x = 0, y = 0, id = 7, size = 36, first = true, at}: Touch = {}) {
  const event = new PointerEvent(type, {bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch',
    isPrimary: first, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
    clientX: x, clientY: y, width: size, height: size});
  if (at !== undefined) Object.defineProperty(event, 'timeStamp', {value: at});
  act(() => {
    target.dispatchEvent(event);
  });
}
const down = (id: Id, how?: Touch) => {
  touch('pointerdown', key(id), how);
};
const up = (target: Element, how?: Touch) => {
  touch('pointerup', target, how);
  fireEvent.click(target, {detail: 1});
};
const full = (id: Id) => waitFor(() => {
  expect(look(id)).toBe('busy');
}, {timeout: KEY_HOLD_MS + 2500, interval: 10});

describe('the Tesla keys that are held', () => {
  beforeEach(() => {
    resetNav();
    commands.store.setState({wishes: {}});
    useVehicleConfirm.setState({pending: null});
    useVehicleAlready.setState({last: null});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('»Lås op« held until it is full unlocks once, with no question; the finger that stays sends nothing more',
    async () => {
      await mount();
      const locked = key('door');
      down('door');
      // Under the finger: another look at once, and the integration is asked (nothing has reached the car).
      expect(look('door')).toBe('held');
      expect(locked.querySelector('[data-key-fill]')).toBeTruthy();
      expect(sent()).toHaveLength(1);
      expect(sent()[0]).toMatchObject({action: 'unlock'});
      await wait(KEY_HOLD_MS / 2);
      expect(look('door')).toBe('held');
      expect(reached()).toEqual([]);
      expect(blinks()).toBeUndefined();
      fake.mode = 'silent';
      await full('door');
      expect(label('door')).toBe('Låser op…');
      expect(reached()).toHaveLength(1);
      expect(reached()[0]).toMatchObject({action: 'unlock', acknowledge_prior_unresolved: false});
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(blinks()).toBeUndefined();
      // The car has answered: green, and the drawn car blinks twice.
      fake.mode = 'confirm';
      act(() => {
        fake.patch('lock.model_y_lock', 'unlocked');
      });
      await waitFor(() => {
        expect(label('door')).toBe('Ulåst');
      });
      expect(look('door')).toBe('done');
      expect(blinks()).toBe('2');
      await waitFor(() => {
        expect(label('door')).toBe('Lås');
      }, {timeout: 4000});
      // The same finger, still there through all of it, lifts from a key that now says »Lås«.
      up(locked);
      await wait(KEY_HOLD_MS + 200);
      expect(reached()).toHaveLength(1);
      expect(fake.hass.states['lock.model_y_lock']?.state).toBe('unlocked');
      // A new tap locks, as it always did.
      down('door');
      up(key('door'));
      await waitFor(() => {
        expect(reached().at(-1)).toMatchObject({action: 'lock'});
      });
      expect(reached()).toHaveLength(2);
    }, 15_000);

  it.each<[string, () => void | Promise<void>]>([
    ['lets go early', () => {
      up(key('door'));
    }],
    ['slides away', () => {
      touch('pointermove', key('door'), {x: 40});
    }],
    ['is joined by another finger', () => {
      touch('pointerdown', document.body, {id: 8, first: false});
    }],
    ['turns out to be a palm', () => {
      touch('pointermove', key('door'), {size: 110});
    }],
    ['is taken by the system', () => {
      touch('pointercancel', key('door'));
    }],
    ['is left behind by a hidden page', () => {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    }],
  ])('a finger that %s sends nothing', async (_, happens) => {
    await mount();
    down('door');
    await wait(KEY_HOLD_MS * 0.6);
    expect(look('door')).toBe('held');
    await happens();
    await wait(KEY_HOLD_MS + 300);
    expect(look('door')).toBe('rest');
    expect(reached()).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(fake.hass.states['lock.model_y_lock']?.state).toBe('locked');
  }, 10_000);

  it('the key comes to mean something else under the finger (someone unlocked the car): nothing is sent', async () => {
    await mount();
    down('door');
    await wait(KEY_HOLD_MS * 0.6);
    act(() => {
      fake.patch('lock.model_y_lock', 'unlocked');
    });
    await wait(KEY_HOLD_MS + 300);
    expect(label('door')).toBe('Lås');
    up(key('door'));
    await wait(200);
    expect(reached()).toEqual([]);
  }, 10_000);

  it.each<[string, Touch]>([['a palm', {size: 110}], ['a second finger', {first: false}]])(
    '%s on the key starts nothing, and it says »Brug én finger«', async (_, how) => {
      await mount();
      down('door', how);
      expect(label('door')).toBe('Brug én finger');
      await wait(KEY_HOLD_MS + 300);
      expect(sent()).toEqual([]);
    });

  it('a short tap says »Hold nede« and sends nothing; then the key is itself again', async () => {
    await mount();
    down('door');
    up(key('door'));
    await waitFor(() => {
      expect(label('door')).toBe('Hold nede');
    });
    await waitFor(() => {
      expect(label('door')).toBe('Lås op');
    }, {timeout: 2500});
    expect(reached()).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('the page stands still while the finger lifts: nothing is sent, however long it stood', async () => {
    await mount();
    const at = performance.now();
    down('door', {at});
    const pressed = key('door');
    // So nearly full that one long frame would finish it.
    const left = () => Number.parseFloat(/inset\(0(?:px)? ([\d.]+)%/.exec(
      pressed.querySelector<HTMLElement>('[data-key-fill]')?.style.clipPath ?? '')?.[1] ?? '100');
    await act(async () => {
      while (left() > 6) await new Promise(resolve => setTimeout(resolve, 4));
    });
    expect(reached()).toEqual([]);
    // The whole page stops for 1.5 s. Its first frame after that comes before the lift that happened meanwhile.
    await act(async () => {
      const until = performance.now() + 1500;
      while (performance.now() < until) { /* stands still */ }
      await new Promise(resolve => {
        requestAnimationFrame(resolve);
      });
    });
    up(pressed, {at: at + KEY_HOLD_MS * 0.95});
    await wait(500);
    expect(reached()).toEqual([]);
    expect(look('door')).toBe('rest');
  }, 10_000);

  it('no answer from the integration: the key waits short of full, and letting go sends nothing', async () => {
    await mount(hass => {
      hass.handle('podvoice.vehicle_command', () => new Promise(() => undefined));
    });
    down('door');
    await wait(KEY_HOLD_MS + 600);
    expect(look('door')).toBe('held');
    up(key('door'));
    await wait(400);
    expect(look('door')).toBe('rest');
    expect(sent()).toHaveLength(1);
  });

  it('the integration refuses: nothing reaches the car, and the key and the hero say so', async () => {
    await mount(hass => {
      hass.handle('podvoice.vehicle_command', () => ({response: {outcome: 'rejected', reason: 'setup_unavailable'}}));
    });
    down('door');
    await waitFor(() => {
      expect(label('door')).toBe('Låste ikke op');
    }, {timeout: KEY_HOLD_MS + 2500});
    expect(within(hero()).getByText('Bilen låste ikke op')).toBeTruthy();
    expect(sent()).toHaveLength(1);
    expect(reached()).toEqual([]);
  });

  it('the focus that moves from the other key to this one does not give the hold up', async () => {
    await mount();
    act(() => {
      key('door').focus();
    });
    down('trunk');
    act(() => {
      key('trunk').focus();
    });
    await full('trunk');
    expect(reached()).toHaveLength(1);
  });

  it('the car refuses: red »Låste ikke op«, the ordinary notice, and it is not sent again', async () => {
    await mount(hass => {
      robotVehicleFake(hass).vehicleOutcome = {outcome: 'rejected', vehicleError: 'refused'};
    });
    down('door');
    await waitFor(() => {
      expect(label('door')).toBe('Låste ikke op');
    }, {timeout: KEY_HOLD_MS + 2500});
    expect(look('door')).toBe('error');
    expect(within(hero()).getByText(/^Bilen låste ikke op/)).toBeTruthy();
    expect(blinks()).toBeUndefined();
    await wait(KEY_HOLD_MS + 300);
    expect(reached()).toHaveLength(1);
  }, 10_000);

  it('an earlier request the car has not confirmed: the hold does not answer for it, today\'s question does',
    async () => {
      await mount(hass => {
        const car = robotVehicleFake(hass);
        car.unresolved = {access: ['locked']};
        car.since = {access: Date.now() / 1000};
        car.carReportedAt = Date.now() / 1000 - 60;
      });
      down('door');
      const ask = await screen.findByRole('alertdialog', {name: 'Lås bilen op?'}, {timeout: KEY_HOLD_MS + 2500});
      expect(reached()).toEqual([]);
      expect(sent()).toHaveLength(1);
      fireEvent.click(within(ask).getByRole('button', {name: 'Lås op'}));
      await waitFor(() => {
        expect(reached()).toHaveLength(1);
      });
      expect(reached()[0]).toMatchObject({action: 'unlock', acknowledge_prior_unresolved: true});
    });

  it('a press by VoiceOver or a keyboard opens today\'s question', async () => {
    await mount();
    act(() => {
      key('door').focus();
    });
    fireEvent.keyDown(key('door'), {key: 'Enter'});
    fireEvent.keyUp(key('door'), {key: 'Enter'});
    expect(await screen.findByRole('alertdialog', {name: 'Lås bilen op?'})).toBeTruthy();
    expect(reached()).toEqual([]);
  });

  it('the lid is held both ways: the safety words stand while it is held and moves, and the drawn lid follows the car',
    async () => {
      await mount();
      for (const [direction, done, stands] of [['open', 'Åbent', 'open'], ['close', 'Lukket', 'closed']] as const) {
        const before = lid();
        down('trunk');
        expect(within(hero()).getByText(TRUNK_CLOSE_LINE)).toBeTruthy();
        expect(look('door')).toBe('rest');
        fake.mode = 'silent';
        await full('trunk');
        expect(reached().at(-1)).toMatchObject({action: 'rearTrunkToggle', args: {direction}});
        // Sent, not yet done: the lid stands as it was, and the words are still there.
        await wait(200);
        expect(lid()).toBe(before);
        fake.mode = 'confirm';
        act(() => {
          fake.patch('cover.model_y_trunk', direction === 'open' ? 'open' : 'closed');
        });
        await waitFor(() => {
          expect(label('trunk')).toBe(done);
        });
        expect(lid()).toBe(stands);
        up(key('trunk'));
        await waitFor(() => {
          expect(look('trunk')).toBe('rest');
        }, {timeout: 4000});
        await waitFor(() => {
          expect(within(hero()).queryByText(TRUNK_CLOSE_LINE)).toBeNull();
        });
      }
      expect(reached()).toHaveLength(2);
      expect(screen.queryByRole('alertdialog')).toBeNull();
    }, 20_000);
});

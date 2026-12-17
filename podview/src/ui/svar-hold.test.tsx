// The Svar key's opt-in long press (the owner 6 Dec: it starts a whole conversation): a tap stays a tap; a held press fills the key with the
// listening colour and does onHold at HOLD_MS; a release before then never does onHold; without onHold the key is
// exactly the old key.
import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {installWallTalkGuard} from '../panel/wall-talk';
import {HOLD_MS, Topbar} from './Topbar';

const wait = (ms: number) => act(async () => {
  await new Promise(resolve => setTimeout(resolve, ms));
});

function bar(svar: {onPress: () => void; current: boolean; onHold?: () => void; charged?: boolean}) {
  return <Topbar heading="Hjem" onRest={() => undefined} svar={svar} clock="14.30" date="Man. 9. nov." />;
}

const key = () => screen.getByRole('button', {name: /^Se tidligere svar/});
const fill = () => key().querySelector<HTMLElement>('[data-svar-fill]');

describe('Svar long press', () => {
  it('a short tap is the old tap: Svar opens and nothing is held', async () => {
    const onPress = vi.fn();
    const onHold = vi.fn();
    render(bar({onPress, onHold, current: false}));
    await userEvent.click(key());
    await wait(HOLD_MS + 50);
    expect([onPress.mock.calls.length, onHold.mock.calls.length]).toEqual([1, 0]);
    expect(key().dataset.svarHold).toBe('ready');
  });

  it('a held press fills the key over the hold, then holds once; its release is not also a tap', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const onHold = vi.fn();
    render(bar({onPress, onHold, current: false}));
    expect(fill()?.dataset.svarFill).toBe('empty');
    await user.pointer({keys: '[MouseLeft>]', target: key()});
    expect(key().dataset.svarHold).toBe('charging');
    expect(fill()?.dataset.svarFill).toBe('charging');
    expect(onHold).not.toHaveBeenCalled();
    await wait(HOLD_MS + 50);
    expect(onHold).toHaveBeenCalledTimes(1);
    await user.pointer({keys: '[/MouseLeft]', target: key()});
    expect(onPress).not.toHaveBeenCalled();
    expect(onHold).toHaveBeenCalledTimes(1);
  });

  it('let go before the hold ends: no hold, the fill drains, the release is the ordinary tap', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const onHold = vi.fn();
    render(bar({onPress, onHold, current: false}));
    await user.pointer({keys: '[MouseLeft>]', target: key()});
    await wait(HOLD_MS / 2);
    await user.pointer({keys: '[/MouseLeft]', target: key()});
    expect(fill()?.dataset.svarFill).toBe('empty');
    await wait(HOLD_MS);
    expect(onHold).not.toHaveBeenCalled();
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('a press that leaves the key before the hold ends does nothing at all', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const onHold = vi.fn();
    render(<div>{bar({onPress, onHold, current: false})}<p>uden for</p></div>);
    await user.pointer({keys: '[MouseLeft>]', target: key()});
    await wait(HOLD_MS / 4);
    await user.pointer({target: screen.getByText('uden for')});
    await user.pointer({keys: '[/MouseLeft]', target: screen.getByText('uden for')});
    await wait(HOLD_MS);
    expect([onPress.mock.calls.length, onHold.mock.calls.length]).toEqual([0, 0]);
  });

  it.each(['visibilitychange', 'pagehide'])('interrupts the hold on %s even without a lift', async event => {
    const onPress = vi.fn();
    const onHold = vi.fn();
    render(bar({onPress, onHold, current: false}));
    await userEvent.pointer({keys: '[TouchA>]', target: key()});
    expect(key().dataset.svarHold).toBe('charging');
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    try {
      act(() => {
        if (event === 'visibilitychange') {
          visibility.mockReturnValue('hidden');
          document.dispatchEvent(new Event(event));
          visibility.mockReturnValue('visible');
          document.dispatchEvent(new Event(event));
        } else {
          window.dispatchEvent(new Event(event));
          window.dispatchEvent(new Event('pageshow'));
        }
      });
      await wait(HOLD_MS + 50);
      expect(onHold).not.toHaveBeenCalled();
      expect(onPress).not.toHaveBeenCalled();
      expect(key().dataset.svarHold).toBe('ready');
      await userEvent.pointer({keys: '[TouchB]', target: key()});
      expect(onPress).toHaveBeenCalledTimes(1);
    } finally {
      visibility.mockRestore();
    }
  });

  it('cancels an unfinished hold when only the freeze event fires, then accepts the first fresh hold', async () => {
    const onPress = vi.fn();
    const onHold = vi.fn();
    const remove = installWallTalkGuard(document);
    try {
      render(bar({onPress, onHold, current: false}));
      await userEvent.pointer({keys: '[TouchA>]', target: key()});
      expect(key().dataset.svarHold).toBe('charging');
      act(() => { document.dispatchEvent(new Event('freeze')); });
      await wait(HOLD_MS + 50);
      expect(onHold).not.toHaveBeenCalled();
      expect(key().dataset.svarHold).toBe('ready');
      await userEvent.pointer({keys: '[TouchB>]', target: key()});
      await wait(HOLD_MS + 50);
      expect(onHold).toHaveBeenCalledTimes(1);
      expect(onPress).not.toHaveBeenCalled();
    } finally {
      remove();
    }
  });

  it('charged keeps the key filled while what the hold started is starting', () => {
    render(bar({onPress: () => undefined, onHold: () => undefined, charged: true, current: false}));
    expect(key().dataset.svarHold).toBe('charging');
    expect(fill()?.dataset.svarFill).toBe('charging');
  });

  it('without onHold the key has no hold and no fill (the kit is unchanged)', async () => {
    const onPress = vi.fn();
    render(bar({onPress, current: false}));
    expect(key().dataset.svarHold).toBeUndefined();
    expect(fill()).toBeNull();
    await userEvent.click(key());
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

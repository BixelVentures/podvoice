import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {HOLD_MS, Topbar} from './Topbar';

const key = () => screen.getByRole('button', {name: /^Se tidligere svar/});

function bar(props: {onPress?: () => void; onHold?: () => void}) {
  const {onPress = () => undefined, onHold} = props;
  return <Topbar heading="Hjem" onRest={() => undefined} svar={{onPress, current: false, ...(onHold ? {onHold} : {})}}
    svarState="hvile" clock="14.30" date="Man. 9. nov." />;
}

describe('Svar key', () => {
  it('keeps tap and long press separate', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const onHold = vi.fn();
    render(bar({onPress, onHold}));
    await user.click(key());
    expect(onPress).toHaveBeenCalledTimes(1);
    await user.pointer({keys: '[MouseLeft>]', target: key()});
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, HOLD_MS + 50));
    });
    await user.pointer({keys: '[/MouseLeft]', target: key()});
    expect([onPress.mock.calls.length, onHold.mock.calls.length]).toEqual([1, 1]);
  });
});

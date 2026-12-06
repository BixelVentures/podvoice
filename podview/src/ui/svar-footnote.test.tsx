// The Svar key's Voice PE footnote (Kit-SvarKnap, owner 6 Dec): when the room's Voice PE is offline the key looks and
// works exactly as at rest, with only a small badge on its corner and the footnote in its accessible name.
import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {HOLD_MS, Topbar, voiceOfflineText} from './Topbar';

const key = () => screen.getByRole('button', {name: /^Se tidligere svar/});

function bar(props: {onPress?: () => void; onHold?: () => void; voiceOffline?: string}) {
  const {onPress = () => undefined, onHold, voiceOffline} = props;
  return <Topbar heading="Hjem" onRest={() => undefined} svar={{onPress, current: false, ...(onHold ? {onHold} : {})}}
    svarState="hvile" clock="14.30" date="Man. 9. nov." {...(voiceOffline === undefined ? {} : {voiceOffline})} />;
}

// The key without the badge: what must be identical online and offline.
function keyWithoutBadge() {
  const copy = key().cloneNode(true) as HTMLElement;
  copy.querySelector('[data-svar-footnote]')?.remove();
  copy.removeAttribute('aria-label');
  return copy.outerHTML;
}

describe('Svar footnote: Voice PE offline', () => {
  it('the badge is there only when the Voice PE is offline', () => {
    const {unmount} = render(bar({}));
    expect(key().querySelector('[data-svar-footnote]')).toBeNull();
    unmount();
    render(bar({voiceOffline: 'Køkkenalrum'}));
    const badge = key().querySelector('[data-svar-footnote="voice-offline"]');
    expect(badge?.getAttribute('aria-hidden')).toBe('true');
    expect(badge?.querySelector('svg')).toBeTruthy();
  });

  it('the key is otherwise identical: the same state, label, grille and surface', () => {
    const {unmount} = render(bar({}));
    const online = keyWithoutBadge();
    unmount();
    render(bar({voiceOffline: 'Køkkenalrum'}));
    expect(keyWithoutBadge()).toBe(online);
    expect(key().dataset.svarState).toBe('hvile');
    expect(key().textContent).toBe('Svar');
  });

  it('VoiceOver hears the footnote after the key\'s name; the room is never written on the key', () => {
    render(bar({voiceOffline: 'Køkkenalrum'}));
    expect(key().getAttribute('aria-label')).toBe('Se tidligere svar · Voice PE i Køkkenalrum er offline');
    expect(key().textContent).not.toContain('Køkkenalrum');
    expect(voiceOfflineText('')).toBe('Voice PE er offline');
  });

  it('the tap and the long press work as when online', async () => {
    const user = userEvent.setup();
    const onPress = vi.fn();
    const onHold = vi.fn();
    render(bar({onPress, onHold, voiceOffline: 'Køkkenalrum'}));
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

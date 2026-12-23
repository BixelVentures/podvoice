// A double tap is one tap. A key that opens or closes a sheet leaves something else under the finger, and the second
// tap would press that (a song beneath the menu starts). So after such a press the next tap within DOUBLE_TAP is
// dropped, from its pointerdown to its click. Nothing else waits, and no key is locked.
export const DOUBLE_TAP = {ms: 350};
const TAP = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'] as const;

let stop: (() => void) | null = null;

export function dropSecondTap() {
  stop?.();
  const until = performance.now() + DOUBLE_TAP.ms;
  let dropping = false;
  const onTap = (event: Event) => {
    if (event.type === 'pointerdown') {
      // When the finger landed, not when a busy page got round to it.
      dropping = event.timeStamp < until;
      if (!dropping) stop?.();
    }
    if (!dropping) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.type === 'click') dropping = false;
  };
  for (const type of TAP) window.addEventListener(type, onTap, true);
  stop = () => {
    for (const type of TAP) window.removeEventListener(type, onTap, true);
    stop = null;
  };
}

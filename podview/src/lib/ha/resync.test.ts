// A wake fires visibilitychange and pageshow together: one resync (one round of reads), not two.
import {describe, expect, it, vi} from 'vitest';
import {installResync, RESYNC_QUIET_MS} from './resync';
import type {HaTransport} from './transport';

describe('resync on wake', () => {
  it('a wake (visibilitychange and pageshow) is one resync; a later wake is another', () => {
    let at = 1000;
    const resync = vi.fn();
    const stop = installResync({resync} as unknown as HaTransport, window, () => at);
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      expect(resync).toHaveBeenCalledTimes(1);
      at += RESYNC_QUIET_MS;
      window.dispatchEvent(new Event('pageshow'));
      expect(resync).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });
});

import {afterEach, describe, expect, it, vi} from 'vitest';
import {ALIVE_KEY, installStallRecorder} from './stall';

const source = {
  current: () => ({auth: {data: {access_token: 'token'}}}),
  connected: () => true,
} as never;

const memory = () => {
  const data = new Map<string, string>();
  return {getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => {
    data.set(key, value);
  }, removeItem: (key: string) => {
    data.delete(key);
  }, data} as unknown as Storage & {data: Map<string, string>};
};

describe('the wall flight recorder', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a session that ended without a clean exit is reported once on the next load, with its last breadcrumb', () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.spyOn(window, 'fetch').mockImplementation(fetch);
    const storage = memory();
    storage.setItem(ALIVE_KEY, JSON.stringify({at: Date.now() - 60_000, crumb: {screen: 'home', rest: true}}));
    const stop = installStallRecorder({win: window, storage, source,
      crumb: () => ({screen: 'home', rest: false, bundle: 'b', wishes: 0})});
    vi.advanceTimersByTime(5000);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/podvoice/panel_stall');
    const body = JSON.parse(init.body as string) as {kind: string; crumb: {rest: boolean}};
    expect(body.kind).toBe('died');
    expect(body.crumb.rest).toBe(true);
    // It is alive again: the mark is written while it runs and cleared at a clean exit.
    expect(storage.getItem(ALIVE_KEY)).not.toBeNull();
    stop();
    expect(storage.getItem(ALIVE_KEY)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

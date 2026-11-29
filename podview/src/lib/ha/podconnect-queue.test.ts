// The panel's side of the queue contract: what podvoice.music_queue answers on PodConnect's real queue
// (tests/ha_framework/test_podview_queue_contract.py) is what queueSchema reads, every status included.
import {describe, expect, it} from 'vitest';
import {QUEUE_STATUSES, queueSchema, TRANSIENT_QUEUE} from './podconnect';

const ROWS = [
  {id: '000000000000000000000001', title: 'Holocene', artist: 'Bon Iver',
    artwork: 'https://i.scdn.co/image/ab67616d0000b273000000000000000000000001',
    uri: 'spotify:track:0000000000000000000001', order: 1},
  {id: '000000000000000000000002', title: 'Re: Stacks', artist: 'Bon Iver', artwork: null,
    uri: 'spotify:track:0000000000000000000002', order: 2},
];

describe('the queue contract', () => {
  it('reads the bridge’s ready answer', () => {
    const parsed = queueSchema.parse({ok: true, status: 'ready', items: ROWS, selectable: true, truncated: false});
    expect(parsed.items.map(row => row.title)).toEqual(['Holocene', 'Re: Stacks']);
  });
  it('knows every status the bridge sends, and which pass by themselves', () => {
    for (const status of ['ready', 'empty', 'idle', 'radio', 'other_account', 'elsewhere', 'unobserved',
      'unavailable', 'pending', 'not_podconnect'])
      expect(queueSchema.safeParse({ok: true, status, items: [], selectable: false}).success).toBe(true);
    expect([...TRANSIENT_QUEUE].sort()).toEqual(['elsewhere', 'pending', 'unavailable', 'unobserved']);
    expect(QUEUE_STATUSES).toContain('pending');
  });
});

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createQueryClient} from '../query/client';
import {createCommandStore} from './commands';
import {createFakeHass, entity} from './ha-fixture';
import {RADIO_KEY, RADIO_WAIT_MS, radioCommands} from './radio';
import {createHaTransport} from './transport';

const KITCHEN = {id: 'kitchen', name: 'Køkken', available: true, selectable: true, default: true,
  entity_id: 'media_player.kokkenalrum'};

function setup(answerAfterMs: number) {
  const client = createQueryClient();
  const transport = createHaTransport(client);
  const fake = createFakeHass({onChange: hass => {
    transport.setHass(hass);
  }});
  transport.setHass(fake.hass);
  const store = createCommandStore(transport);
  fake.handle('podvoice.radio_command', async data => {
    await new Promise(resolve => setTimeout(resolve, answerAfterMs));
    fake.addEntities([entity('media_player.kokkenalrum', 'playing',
      {podconnect_source: 'radio', media_title: String(data.station_id)}, Date.now())]);
    return {response: {ok: true, outcome: 'accepted'}};
  });
  return {store};
}

describe('radio station switch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Owner, 27 Nov: a switch sometimes said »Udfald ukendt« while the station played. A switch waits for the one
  // before it at Speakers (one action at a time), so its answer can come after 15 s; the answer decides, never a guess.
  it('ends on the answer of a slow switch, never as unknown before HA answered', async () => {
    const {store} = setup(25_000);
    radioCommands(store).start('p3', KITCHEN);
    await vi.advanceTimersByTimeAsync(24_000);
    expect(store.store.getState().wishes[RADIO_KEY]?.phase).toBe('sending');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.store.getState().wishes[RADIO_KEY]).toBeUndefined();
  });

  it('is still honest when HA never answers', async () => {
    const {store} = setup(10 * RADIO_WAIT_MS);
    radioCommands(store).start('p3', KITCHEN);
    await vi.advanceTimersByTimeAsync(RADIO_WAIT_MS);
    expect(store.store.getState().wishes[RADIO_KEY]?.phase).toBe('unknown');
  });
});

import {describe, expect, it} from 'vitest';
import {destinationOf} from './radio-now';

// Green, 30 Nov: P3 had played in Frida's room; a tap on P3 at the wall started it there again. A start goes to the
// room chosen in »Afspil på«, else where radio plays now, else the wall's own room — never where it played before.
const target = (id: string, entity: string, isDefault = false) => ({id, name: `${id} HomePod`, available: true,
  selectable: true, default: isDefault, entity_id: entity});
const targets = [target('r0', 'media_player.kokkenalrum_homepod', true), target('r7', 'media_player.fridas_homepod_2')];
const live = (state: string, at: string | null) => ({ok: true, available: true, enabled: true, blocked: [], state,
  station_id: at ? 'p3' : null, target_id: at, source_kind: state === 'playing' ? 'radio' : 'none',
  volume_percent: null, actions: ['start'], stations: [], targets}) as unknown as Parameters<typeof destinationOf>[0];

describe('radio destination', () => {
  it('a stopped radio starts in the wall’s room, not where it last played', () => {
    expect(destinationOf(live('stopped', null), null)?.id).toBe('r0');
    expect(destinationOf(live('stopped', 'r7'), null)?.id).toBe('r0');
  });
  it('a new station replaces the one playing, in the room it plays in', () => {
    expect(destinationOf(live('playing', 'r7'), null)?.id).toBe('r7');
  });
  it('a room chosen in »Afspil på« wins', () => {
    expect(destinationOf(live('stopped', null), 'media_player.fridas_homepod_2')?.id).toBe('r7');
    expect(destinationOf(live('playing', 'r7'), 'media_player.kokkenalrum_homepod')?.id).toBe('r0');
  });
});

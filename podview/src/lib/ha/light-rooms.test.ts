import {describe, expect, it} from 'vitest';
import type {Room} from './catalog';
import {entity} from './ha-fixture';
import type {HassEntityState} from './hass';
import {roomFact, roomLights} from './light-rooms';

// Køkkenalrum on Green: two lamps and Hue's room group (light.kokkenalrum_kokkenalrum). Each test has its own ids:
// a group seen once stays a group for the page (light-rooms.ts).
const lamp = (id: string) => entity(id, 'on', {friendly_name: id, brightness: 128}, 0);
const model = (states: HassEntityState[]) => {
  const byId = new Map(states.map(state => [state.entity_id, state]));
  const room: Room = {id: 'kokkenalrum', name: 'Køkkenalrum', players: [], lights: states.map(s => s.entity_id)};
  return roomLights(room, id => byId.get(id) ?? null, () => undefined, {own: true, detail: false});
};

describe('Hjem\'s Lys fact while the Hue group is not known', () => {
  it('counts only the lamps once HA knows the room group', () => {
    const own = model([lamp('light.kokkenalrum_hojre'), lamp('light.kokkenalrum_venstre'),
      entity('light.kokkenalrum_kokkenalrum', 'on', {is_hue_group: true, hue_type: 'room', brightness: 128}, 0)]);
    expect(own.resolved).toBe(true);
    expect(roomFact(own, [])).toBe('2 af 2 tændt');
  });

  it('shows no count from HA\'s restored placeholder (it may be the group): never »3 af 3«', () => {
    // Right after an HA restart Hue has not loaded: HA holds the registry's placeholder, without is_hue_group.
    const own = model([lamp('light.alrum_hojre'), lamp('light.alrum_venstre'),
      entity('light.alrum_alrum', 'unavailable', {restored: true, friendly_name: 'Køkkenalrum'}, 0)]);
    expect(own.resolved).toBe(false);
    expect(roomFact(own, [])).toBe('');
  });

  it('shows no count while one of the room\'s lights is not in HA\'s states yet', () => {
    const states = [lamp('light.kok_hojre'), lamp('light.kok_venstre')];
    const byId = new Map(states.map(state => [state.entity_id, state]));
    const room: Room = {id: 'kok', name: 'Køkken', players: [], lights: ['light.kok_hojre', 'light.kok_gruppe',
      'light.kok_venstre']};
    const own = roomLights(room, id => byId.get(id) ?? null, () => undefined, {own: true, detail: false});
    expect(own.resolved).toBe(false);
    expect(roomFact(own, [])).toBe('');
  });
});

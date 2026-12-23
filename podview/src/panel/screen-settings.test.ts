import {expect, it} from 'vitest';
import {dimDevice} from './screen-settings';

const wall = {chosen: null, off: false, own: 'ipad', night: true};

it('Natskærm alone asks for the night\'s light on the user\'s one iPad', () => {
  expect(dimDevice(wall)).toBe('ipad');
  expect(dimDevice({...wall, night: false})).toBeNull();
  expect(dimDevice({...wall, off: true})).toBeNull();
  expect(dimDevice({...wall, own: null})).toBeNull();
});

it('chosen here, it is asked for by day too; a registration that is gone gives way to the new one at night', () => {
  expect(dimDevice({...wall, chosen: 'ipad', night: false})).toBe('ipad');
  expect(dimDevice({...wall, chosen: 'gone'})).toBe('ipad');
  expect(dimDevice({...wall, chosen: 'gone', night: false})).toBe('gone');
  // Before Home Assistant has answered, the choice stands: the integration checks it again.
  expect(dimDevice({...wall, chosen: 'ipad', own: undefined})).toBe('ipad');
});

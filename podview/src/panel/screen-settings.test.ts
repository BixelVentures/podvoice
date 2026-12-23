import {expect, it} from 'vitest';
import {dimDevice} from './screen-settings';

it('Natskærm alone asks for the night\'s light on the user\'s one iPad', () => {
  expect(dimDevice({chosen: null, own: 'ipad', night: true})).toBe('ipad');
  expect(dimDevice({chosen: null, own: 'ipad', night: false})).toBeNull();
  expect(dimDevice({chosen: null, own: null, night: true})).toBeNull();
  // The app was installed again: the old registration gives way.
  expect(dimDevice({chosen: 'gone', own: 'ipad', night: true})).toBe('ipad');
  // Before Home Assistant has answered, an earlier choice stands: the integration checks it again.
  expect(dimDevice({chosen: 'ipad', own: undefined, night: true})).toBe('ipad');
});

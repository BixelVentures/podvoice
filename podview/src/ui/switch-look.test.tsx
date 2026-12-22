import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {SwitchMark} from '.';

const track = (on: boolean, dim = false) =>
  render(<SwitchMark on={on} dim={dim} />).container.querySelector('i')?.parentElement?.className ?? '';

describe('K-Switch: on and off read apart across the room (owner, 22 Dec)', () => {
  it('on is black; off is light grey with its own thin edge', () => {
    expect(track(true)).toContain('bg-pv-ink');
    expect(track(false)).toContain('bg-pv-switch-off');
    expect(track(false)).toContain('inset');
    expect(track(false)).not.toContain('bg-pv-ink');
  });

  it('without a current source each fades, and last known on still looks unlike last known off', () => {
    expect(track(true, true)).toContain('bg-pv-ink/45');
    expect(track(false, true)).toContain('bg-pv-switch-off');
    expect(track(false, true)).toContain('opacity-60');
  });
});

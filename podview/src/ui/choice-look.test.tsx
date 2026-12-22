import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {ChoiceTile, DotChip, ToggleCard} from '.';

const noop = () => undefined;
const button = (name: string) => screen.getByRole('button', {name});

describe('chosen looks the same everywhere (owner, 22 Dec)', () => {
  it('a robot room: black with a check when chosen, a quiet dot when not', () => {
    render(<><DotChip label="Stue" isSelected onPress={noop} /><DotChip label="Entré" isSelected={false}
      onPress={noop} /></>);
    expect(button('Stue').className).toContain('bg-pv-ink');
    expect(button('Stue').querySelector('svg')).toBeTruthy();
    expect(button('Entré').className).toContain('bg-pv-surface');
    expect(button('Entré').querySelector('svg')).toBeNull();
  });

  it('the rooms of the trip being cleaned keep the chosen look, locked', () => {
    render(<DotChip label="Stue" isSelected isLocked />);
    expect(button('Stue').className).toContain('data-[disabled]:opacity-100');
    expect(button('Stue').querySelector('svg')).toBeTruthy();
  });

  it('a cleaning type that is not chosen never has the strong red ring that meant »chosen« on the rooms', () => {
    render(<ChoiceTile tone="robot" title="Vask" isSelected={false} onPress={noop} />);
    expect(button('Vask').className).not.toContain('robot-dot');
  });

  it('Lys\' chosen room keeps its black ring: there the colour says whether the light is on', () => {
    const {container} = render(<ToggleCard tone="lys" tag="Rum" name="Stue" status="Tændt" on isSelected
      onSelect={noop} power={{'aria-label': 'Sluk', isSelected: true, onChange: noop}} />);
    expect(container.querySelector('[data-selected]')?.className).toContain('3px_var(--color-pv-ink)');
  });
});

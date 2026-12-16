import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {createRef} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {IconKey} from './Controls';
import {ViewSwitch} from './Recipe';
import {MixCover, MixStrip, QuickPick, SearchBox} from './Shelf';

describe('Music and recipe controls', () => {
  it('keeps both views in the same segment and reports only an actual change', async () => {
    const user = userEvent.setup();
    const change = vi.fn();
    render(<ViewSwitch value="katalog" onChange={change} />);
    await user.click(screen.getByRole('radio', {name: 'Katalog', checked: true}));
    await user.click(screen.getByRole('radio', {name: 'Udforsk', checked: false}));
    expect(change).toHaveBeenCalledExactlyOnceWith('udforsk');
  });

  it('keeps queue and content as two separate tap targets', async () => {
    const user = userEvent.setup();
    const choose = vi.fn();
    const enqueue = vi.fn();
    render(<QuickPick title="Sang" label="Vælg sang" line="Kunstner" cover={null} onPress={choose}
      action={<IconKey icon="queue" aria-label="Sæt i kø" onPress={enqueue} />} />);
    await user.click(screen.getByRole('button', {name: 'Sæt i kø'}));
    expect(choose).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', {name: 'Vælg sang'}));
    expect(choose).toHaveBeenCalledOnce();
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it('distinguishes clearing a search, submitting and leaving search', async () => {
    const user = userEvent.setup();
    const enter = vi.fn();
    const leave = vi.fn();
    const submit = vi.fn();
    const clear = vi.fn();
    render(<SearchBox value="Jazz" onChange={vi.fn()} onSubmit={submit} onClear={clear} label="Søg musik"
      placeholder="Søg" inline={{input: createRef(), active: true, enter, leave}} />);
    await user.click(screen.getByRole('searchbox'));
    expect(enter).toHaveBeenCalledOnce();
    await user.keyboard('{Enter}{Escape}');
    expect(submit).toHaveBeenCalledOnce();
    expect(leave).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', {name: 'Ryd'}));
    expect(clear).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledOnce();
  });

  it('opens the intended mix without artwork and shows only the supplied state', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    render(<MixStrip aria-label="Mix">
      <MixCover title="Morgen" line="Jazz" cover={null} paused onPress={open} />
    </MixStrip>);
    expect(screen.getByText('På pause')).toBeTruthy();
    expect(screen.queryByText('Spiller')).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Åbn Morgen'}));
    expect(open).toHaveBeenCalledOnce();
  });
});

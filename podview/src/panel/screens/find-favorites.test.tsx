import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {FindItem} from '../../lib/ha/find-music';
import {FavoriteAction, useFavorites} from './find-favorites';

const key = 'podview.find-favorites.v1';
const song: FindItem = {
  name: 'Flume', byline: 'Bon Iver', artwork: null, kind: 'track', uri: 'spotify:track:' + 'x'.repeat(22),
};

function Shelf() {
  const favorites = useFavorites();
  return <output>{favorites.map(item => item.name).join(', ')}</output>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem(key);
});

describe('Favoritter på denne skærm', () => {
  it('one press updates every heart and the shelf, persisting only playable fields across remounts', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const view = render(<>
      <FavoriteAction item={{...song, play_count: 2}} />
      <FavoriteAction item={song} label onDone={onDone} />
      <Shelf />
    </>);
    const [heart, sheet] = screen.getAllByRole('button', {name: /Gem som favorit på denne skærm.*Flume/});
    if (!heart || !sheet) throw new Error('Expected two favorite buttons');
    await user.click(heart);
    expect(onDone).not.toHaveBeenCalled();
    expect(sheet.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe('Flume');
    expect(JSON.parse(localStorage.getItem(key) ?? 'null')).toEqual([song]);
    view.unmount();
    render(<><FavoriteAction item={song} label onDone={onDone} /><Shelf /></>);
    await user.click(screen.getByRole('button', {name: /Fjern fra favoritter på denne skærm/}));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('treats malformed storage as empty and accepts only unique, schema-checked items on storage events', () => {
    localStorage.setItem(key, '{');
    render(<Shelf />);
    expect(screen.getByRole('status').textContent).toBe('');
    act(() => {
      localStorage.setItem(key, JSON.stringify([song, song, {...song, kind: 'album', name: 'Ugyldig'}]));
      window.dispatchEvent(new StorageEvent('storage', {key}));
    });
    expect(screen.getByRole('status').textContent).toBe('Flume');
    act(() => {
      localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent('storage', {key: null}));
    });
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('the first frame already includes the saved shelf', () => {
    localStorage.setItem(key, JSON.stringify([song]));
    const frames: number[] = [];
    function FirstFrame() {
      frames.push(useFavorites().length);
      return null;
    }
    render(<FirstFrame />);
    expect(frames[0]).toBe(1);
  });

  it('does not claim success or dismiss the action if the browser refuses storage', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<><FavoriteAction item={song} onDone={onDone} /><Shelf /></>);
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {throw new Error('blocked');},
    });
    await user.click(screen.getByRole('button'));
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', {name: /Favoritter kunne ikke ændres/})).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('prøv igen');
  });

  it('at the limit keeps earlier choices instead of silently dropping a favorite', async () => {
    const user = userEvent.setup();
    const full = JSON.stringify(Array.from({length: 100}, (_, i) => ({
      ...song, name: String(i), uri: 'spotify:track:' + String(i).padStart(22, '0'),
    })));
    localStorage.setItem(key, full);
    render(<FavoriteAction item={song} />);
    await user.click(screen.getByRole('button'));
    expect(screen.getByRole('dialog', {name: /100 favoritter/})).toBeTruthy();
    expect(localStorage.getItem(key)).toBe(full);
  });
});

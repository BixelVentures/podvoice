import {act, fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {findKey, resetFindChoices, useFindWaiting} from '../../lib/ha/find-music';
import {FAKE_OWN_PLAYLISTS, fakeRecentContexts} from '../../lib/ha/fixtures/music';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {createQueryClient} from '../../lib/query/client';
import {currentScreen, resetNav, useNav} from '../nav';
import {MusicLarge} from './MusicLarge';

function mount() {
  const fake = createFakeHass();
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  const client = createQueryClient();
  render(<Providers client={client}><MusicLarge /></Providers>);
  return {fake, client};
}

describe('Hjem · Musik L', () => {
  beforeEach(() => {
    resetNav();
    resetFindChoices();
  });

  it('opens Find musik even without shelves, without a read or playback command', async () => {
    const {fake} = mount();
    const tile = screen.getByRole('button', {name: /^Musik, Find musik/});
    expect(tile.id).toBe('home-music');
    expect(tile.dataset.opens).toBe('find');
    expect(tile.querySelector('img')).toBeNull();
    await userEvent.click(screen.getByText('Søg i musik'));
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(fake.calls).toEqual([]);
  });

  it('follows warm Find musik shelves in place and opens Find musik even when pressing a cover', async () => {
    const {client, fake} = mount();
    const tile = screen.getByRole('button');
    act(() => {
      client.setQueryData(findKey('recent'), {items: fakeRecentContexts()});
    });
    expect(screen.getByText('Hør igen')).toBeTruthy();
    expect(screen.getByText('Kind of Blue')).toBeTruthy();
    act(() => {
      client.setQueryData(findKey('playlists'), {items: [...FAKE_OWN_PLAYLISTS,
        {name: 'Fjerde liste', uri: 'spotify:playlist:AAAAAAAAAAAAAAAAAAAAAA', artwork: null}]});
    });
    expect(screen.getByRole('button', {name: /^Musik, Playlister/})).toBe(tile);
    expect(screen.queryByText('Kind of Blue')).toBeNull();
    expect(screen.queryByText('Fjerde liste')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect([...tile.querySelectorAll('img')].map(img => img.src)).toEqual(FAKE_OWN_PLAYLISTS.map(row => row.artwork));
    for (const row of FAKE_OWN_PLAYLISTS) expect(screen.getByText(row.name)).toBeTruthy();
    act(() => {
      useFindWaiting.setState({reads: {playlists: true}});
    });
    expect(screen.getByText('Sidst hentet')).toBeTruthy();
    const cover = tile.querySelector('img');
    if (!cover) throw new Error('no artwork');
    fireEvent.load(cover);
    expect(cover.dataset.loaded).toBe('');
    fireEvent.error(cover);
    expect(cover.dataset.loaded).toBeUndefined();
    expect(cover.parentElement?.querySelector('svg')).toBeTruthy();
    await userEvent.click(cover);
    expect(currentScreen(useNav.getState())).toBe('find');
    expect(fake.calls).toEqual([]);
  });
});

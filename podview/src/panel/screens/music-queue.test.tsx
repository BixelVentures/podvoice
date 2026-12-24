import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {resetNav} from '../nav';
import {Queue} from './music-queue';

const room = 'media_player.kokkenalrum';
const same = {title: 'Samme sang', uri: 'spotify:track:1234567890123456789012', artist: 'Samme kunstner'};
const first = {...same, order: 1, id: 'a'.repeat(24)};
const second = {...same, order: 2, id: 'b'.repeat(24)};

function mount() {
  const fake = createFakeHass();
  fake.handle('podvoice.music_queue', () => ({
    response: {ok: true, status: 'ready', items: [first, second], selectable: true},
  }));
  fake.handle('podvoice.music_queue_play', () => ({response: {ok: true, outcome: 'accepted'}}));
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><Queue entityId={room} /></Providers>);
  return fake;
}

describe('Kø in Find musik', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    commands.store.setState({wishes: {}});
  });

  it('leaves scrolling to Find musik and never offers another Find musik or Edit button', async () => {
    mount();
    await screen.findByRole('button', {name: /^Afspil 3 · Samme sang/});
    const queue = screen.getByRole('group', {name: 'Kø'});
    expect(queue.id).toBe('queue');
    expect(queue.hasAttribute('data-pv-scroll')).toBe(false);
    expect(screen.queryByRole('button', {name: /Find musik|Rediger/})).toBeNull();
  });

  it('uses the selected occurrence once, even with identical tracks, without offering unsupported edits', async () => {
    const fake = mount();
    await userEvent.click(await screen.findByRole('button', {name: /^Flere valg · 3 · Samme sang/}));
    const menu = within(await screen.findByRole('dialog', {name: same.title}));
    expect(menu.queryByRole('button', {name: /Fjern fra kø|Rediger|favorit/})).toBeNull();
    expect(fake.calls.some(call => call.service === 'music_queue_play')).toBe(false);
    await userEvent.click(menu.getByRole('button', {name: 'Afspil nu'}));
    expect(fake.calls.filter(call => call.service === 'music_queue_play').map(call => call.data))
      .toEqual([{entity_id: room, option_id: second.id, uri: second.uri}]);
    expect(screen.getByRole('button', {name: /^Afspil 3 · Samme sang/}).dataset.mark).toBe('starting');
    expect(fake.calls.some(call => call.service === 'play_media')).toBe(false);
  });

  it('drops an open action sheet if another account takes over', async () => {
    const fake = mount();
    await userEvent.click(await screen.findByRole('button', {name: /^Flere valg · 2 · Samme sang/}));
    expect(await screen.findByRole('dialog', {name: same.title})).toBeTruthy();
    act(() => {
      fake.patch(room, 'playing', {podconnect_account: 'other'});
      transport.setHass(fake.hass);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fake.calls.some(call => call.service === 'music_queue_play')).toBe(false);
  });

  it('never says there are no more songs while Spotify still picks what follows a single song', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const fake = createFakeHass();
      let picked = false;
      fake.handle('podvoice.music_queue', () => ({response: picked
        ? {ok: true, status: 'ready', items: [first], selectable: true}
        : {ok: true, status: 'pending', items: [], selectable: false}}));
      transport.setPanel(FAKE_PANEL);
      transport.setHass(fake.hass);
      transport.resync();
      render(<Providers><Queue entityId={room} /></Providers>);
      for (let second = 0; second < 8; second++) {
        await act(() => vi.advanceTimersByTimeAsync(1000));
        expect(screen.queryByText('Ingen flere sange i køen.')).toBeNull();
      }
      picked = true;
      await act(() => vi.advanceTimersByTimeAsync(3500));
      expect(screen.getByRole('button', {name: /^Afspil 2 · Samme sang/})).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

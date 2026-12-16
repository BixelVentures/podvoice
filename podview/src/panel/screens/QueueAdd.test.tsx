import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import type {FindItem} from '../../lib/ha/find-music';
import {createFakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {QueueAdd, QueueAddNotice} from './QueueAdd';

const item: FindItem = {kind: 'track', uri: 'spotify:track:1234567890123456789012', name: 'Sol',
  byline: null, artwork: null};
const room = 'media_player.kokkenalrum';
const spotify = {podconnect_account: 'own', podconnect_source: 'spotify'};

function setup() {
  const fake = createFakeHass({onChange: hass => { act(() => { transport.setHass(hass); }); }});
  transport.setHass(fake.hass);
  transport.resync();
  fake.patch(room, 'playing', spotify);
  const view = (destination: string | null) => (
    <Providers>
      <QueueAddNotice destination={destination} />
      <QueueAdd item={item} destination={destination} />
      <QueueAdd item={{...item, kind: 'album'}} destination={destination} />
      <QueueAdd item={{...item, uri: 'spotify:track:invalid'}} destination={destination} />
    </Providers>
  );
  const {rerender} = render(view(room));
  return {fake, user: userEvent.setup(), move: (to: string | null) => { rerender(view(to)); }};
}

describe('Sæt i kø', () => {
  it('offers tracks only, with no request per result or action on another account', async () => {
    const {fake, move} = setup();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(fake.calls).toHaveLength(0);
    move(null);
    expect(screen.queryByRole('button')).toBeNull();
    fake.patch(room, 'playing', {podconnect_account: 'other'});
    move(room);
    expect(screen.queryByRole('button')).toBeNull();
    fake.patch(room, 'playing', spotify);
    await screen.findByRole('button');
    fake.setConnected(false);
    await waitFor(() => { expect(screen.queryByRole('button')).toBeNull(); });
    expect(fake.calls).toHaveLength(0);
  });

  it.each(['paused', 'buffering'])('hides the key when the speaker is %s', async state => {
    const {fake} = setup();
    expect(screen.getByRole('button')).toBeTruthy();
    fake.patch(room, state);
    await waitFor(() => { expect(screen.queryByRole('button')).toBeNull(); });
    fake.patch(room, 'playing');
    await screen.findByRole('button', {name: 'Sæt Sol i kø'});
    expect(fake.calls).toHaveLength(0);
  });

  it('keeps the key active and only shows a check after a positive receipt for this room', async () => {
    const {fake, user, move} = setup();
    let answer: () => void = () => { throw new Error('No request'); };
    fake.handle('podvoice.music_queue_add', () => new Promise(resolve => {
      answer = () => { resolve({response: {ok: true, outcome: 'confirmed'}}); };
    }));
    const button = screen.getByRole('button', {name: 'Sæt Sol i kø'});
    await user.click(button);
    expect(button.getAttribute('data-busy')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('data-confirmed')).toBeNull();
    act(() => { answer(); });
    await screen.findByRole('button', {name: /Sol er sat i kø/});
    expect(button.getAttribute('data-confirmed')).toBe('true');
    fake.patch('media_player.stue', 'playing', {...spotify, media_title: 'Her'});
    move('media_player.stue');
    expect(screen.getByRole('button').getAttribute('data-confirmed')).toBeNull();
    expect(fake.calls.map(call => call.service)).toEqual(['music_queue_add']);
  });

  it('explains uncertainty once and accepts a fresh tap after it', async () => {
    const {fake, user} = setup();
    fake.handle('podvoice.music_queue_add', () => ({response: {ok: false, outcome: 'unknown'}}));
    const button = screen.getByRole('button');
    await user.click(button);
    await screen.findByText(/Tjek køen/);
    expect(button.getAttribute('data-confirmed')).toBeNull();
    expect(fake.calls).toHaveLength(1);
    fake.handle('podvoice.music_queue_add', () => ({response: {ok: false, outcome: 'rejected', reason: 'read_only'}}));
    await user.click(button);
    await screen.findByText(/kan ikke ændres/);
    expect(fake.calls).toHaveLength(2);
  });
});

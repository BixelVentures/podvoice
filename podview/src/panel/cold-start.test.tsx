// Cold start after an HA restart, as on HA Green 29 Nov (2.1.66): the wall is Køkkenalrum's, no Standardrum is set,
// PodConnect's speaker rooms do not answer yet, and HA's own areas make Stue the room with the most lamps (six, no
// placed speaker). The wall must show Køkkenalrum from its first frame, never Stue, and Lys never a count of the
// wrong room.
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../app/Providers';
import {resetSpeakers} from '../lib/ha/podconnect';
import {createFakeHass, entity, FAKE_PANEL} from '../lib/ha/ha-fixture';
import type {FakeHass} from '../lib/ha/ha-fixture';
import {transport} from '../lib/ha/transport';
import {resetNav} from './nav';
import {useWallRoom} from './room';
import {Shell} from './Shell';

const ROOM_KEY = /^Højttaler: (.*) · Vælg højttaler$/;
const STUE_LAMPS = ['light.stue_1', 'light.stue_2', 'light.stue_3', 'light.stue_4'];

let fake: FakeHass;
let seen: string[] = [];
let observer: MutationObserver | null = null;

// Every room name the player's room key and Hjem's heading ever show, frame by frame.
function watchRooms() {
  const look = () => {
    const key = document.querySelector('aside[aria-label="Rummets musik"] [aria-label^="Højttaler: "]');
    const label = ROOM_KEY.exec(key?.getAttribute('aria-label') ?? '')?.[1];
    if (label) seen.push(label);
    const heading = document.querySelector('#now-title')?.textContent;
    if (heading && heading !== 'Hjem') seen.push(heading);
  };
  observer = new MutationObserver(look);
  observer.observe(document.body, {subtree: true, childList: true, attributes: true, characterData: true});
  look();
}

function mount() {
  let answers = 0;
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (!own || fake !== own) return;
    act(() => {
      transport.setHass(hass);
    });
  }});
  fake = own;
  // PodConnect is not set up the first time; then it places Køkkenalrum's speaker (as on Green: no HA area).
  fake.handle('podvoice.speaker_rooms', () => {
    answers += 1;
    return {response: answers === 1 ? {ok: false, speakers: [], errors: ['podconnect_unavailable']}
      : {ok: true, speakers: [{entity_id: 'media_player.kokkenalrum', area_id: 'kokken', area_name: 'Køkkenalrum'}],
        errors: []}};
  });
  fake.addEntities(
    STUE_LAMPS.map(id => entity(id, 'on', {friendly_name: id, brightness: 200}, Date.now())),
    {
      ...Object.fromEntries(STUE_LAMPS.map(id => [id, {entity_id: id, area_id: 'stue', platform: 'hue'}])),
      'media_player.kokkenalrum': {entity_id: 'media_player.kokkenalrum', platform: 'podconnect'},
      'media_player.stue': {entity_id: 'media_player.stue', platform: 'podconnect'},
    },
  );
  transport.setPanel({...FAKE_PANEL, config: {...FAKE_PANEL.config, default_area: null}});
  transport.setHass(fake.hass);
  transport.resync();
  const view = render(
    <Providers>
      <Shell />
    </Providers>,
  );
  watchRooms();
  return {view, answers: () => answers};
}

describe('the wall after an HA restart', () => {
  beforeEach(() => {
    resetNav();
    resetSpeakers();
    seen = [];
  });
  afterEach(() => {
    observer?.disconnect();
  });

  it('shows the room it last showed from the first frame, quietly connecting, never Stue', async () => {
    useWallRoom.setState({room: {id: 'kokken', name: 'Køkkenalrum'}});
    const {answers} = mount();
    expect(seen[0]).toBe('Køkkenalrum');
    const player = screen.getByRole('article', {name: 'Forbinder til højttalerne'});
    expect(player.textContent).toContain('Forbinder…');
    await waitFor(() => {
      expect(answers()).toBeGreaterThan(1);
    }, {timeout: 7000});
    await waitFor(() => {
      expect(screen.queryByRole('article', {name: 'Forbinder til højttalerne'})).toBeNull();
    });
    expect(new Set(seen)).toEqual(new Set(['Køkkenalrum']));
  }, 12_000);

  it('fills an already open speaker sheet when PodConnect comes back', async () => {
    useWallRoom.setState({room: {id: 'kokken', name: 'Køkkenalrum'}});
    mount();
    fireEvent.click(screen.getByRole('button', {name: ROOM_KEY}));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Forbinder til højttalerne…');
    await waitFor(() => {
      expect(dialog.querySelector('[data-speaker-id]')).toBeTruthy();
    }, {timeout: 7000});
    expect(dialog.textContent).not.toContain('Forbinder til højttalerne…');
  }, 12_000);

  it('without a kept room it waits for PodConnect rather than guessing Stue, then keeps Køkkenalrum', async () => {
    useWallRoom.setState({room: null});
    const {answers} = mount();
    expect(screen.getByRole('article', {name: 'Forbinder til højttalerne'})).toBeTruthy();
    await waitFor(() => {
      expect(answers()).toBeGreaterThan(1);
    }, {timeout: 7000});
    await waitFor(() => {
      expect(seen).toContain('Køkkenalrum');
    });
    expect(seen).not.toContain('Stue');
    // Hjem's Lys never counted Stue's five lamps as this room's.
    expect(document.querySelector('#home-lights')?.textContent ?? '').not.toMatch(/5 af 5/);
    expect(useWallRoom.getState().room).toEqual({id: 'kokken', name: 'Køkkenalrum'});
  }, 12_000);
});

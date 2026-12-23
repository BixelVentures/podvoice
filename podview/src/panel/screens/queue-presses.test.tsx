// Quick presses in the queue, as the family makes them (owner, 23 Dec): the newest press wins, the wall shows the
// wanted song until its outcome is known, a press that is refused says why, and an old read never wins. The room's
// engine is slow and out of step (fixtures/queue-engine.ts).
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {ENGINE_TRACKS, installQueueEngine} from '../../lib/ha/fixtures/queue-engine';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {media} from '../../lib/ha/media';
import {resetSpeakers, startMusic, START_KEY} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';

const room = 'media_player.kokkenalrum';
let live: FakeHass | null = null;
// Whether PodConnect tells what was heard before.
let history = false;

async function mount(options: Parameters<typeof installQueueEngine>[3] = {}, tracks = ENGINE_TRACKS) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (!own || live !== own) return;
    act(() => { transport.setHass(hass); });
  }});
  live = own;
  const engine = installQueueEngine(own, room, tracks, {history, ...options});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(own.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => { useNav.getState().push('music'); });
  await waitFor(() => { expect(titles()).toHaveLength(tracks.length); }, {timeout: 5000});
  return {fake: own, engine};
}

const all = () => [...document.querySelectorAll<HTMLElement>('#queue [data-row]')];
const heard = () => all().filter(row => row.dataset.part === 'heard').map(songOf);
// The song that plays and what comes.
const rows = () => all().filter(row => row.dataset.part !== 'heard');
const songOf = (row: HTMLElement) => ENGINE_TRACKS.find(track => row.textContent.includes(track.title))?.title ?? '?';
const titles = () => rows().map(songOf);
const pressRow = (title: string, which = 0) => {
  const row = rows().filter(item => item.dataset.current !== 'true' && songOf(item) === title).at(which);
  if (!row) throw new Error(`${title} is not a row: ${titles().join(', ')}`);
  fireEvent.click(row.matches('button') ? row : row.querySelector('button') ?? row);
};
// What the full player says: the song's name and whether it plays or starts.
const player = () => {
  const article = document.querySelector<HTMLElement>('article[data-player-state]');
  const cover = [...article?.querySelectorAll('[aria-label^="Vis kø · "]') ?? []].at(-1);
  const state = article?.dataset.playerState === 'starting' ? 'Starter afspilning' : 'Spiller';
  return cover ? `${cover.getAttribute('aria-label')?.replace(/^Vis kø · | af .*$/g, '') ?? ''} · ${state}` : '';
};
const press = (name: 'Næste' | 'Forrige') => { fireEvent.click(screen.getByRole('button', {name})); };
const sleep = (ms: number) => act(async () => { await new Promise(resolve => { setTimeout(resolve, ms); }); });

// Every name the player has had, in order, without repeats.
function watchPlayer() {
  const seen = [player()];
  new MutationObserver(() => {
    const now = player();
    if (now && now !== seen.at(-1)) seen.push(now);
  }).observe(document.body, {subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label', 'data-player-state']});
  return seen;
}

// The wall and the room agree: the engine's song and queue, no press left, no row twice.
async function settled(engine: ReturnType<typeof installQueueEngine>) {
  await waitFor(() => {
    expect(titles()).toEqual([engine.now(), ...engine.upcoming()].map(track => track?.title));
    expect(heard()).toEqual(history ? engine.past().map(track => track.title) : []);
    expect(Object.keys(commands.store.getState().wishes)).toEqual([]);
  }, {timeout: 8000});
  const keys = all().map(item => item.dataset.row);
  expect(new Set(keys).size).toBe(keys.length);
}

describe.each([['an older PodConnect', false], ['one that tells what was heard', true]])(
  'quick presses in the queue, with %s', (_name, tells) => {
  beforeEach(() => {
    history = tells;
    queryClient.clear();
    resetNav();
    resetSpeakers();
    commands.store.setState({wishes: {}});
  });
  afterEach(() => {
    live = null;
  });

  it('number 8, then the new number 2 at once, then one more: each is shown until it plays, the last one plays',
    async () => {
      const {fake, engine} = await mount({closedMs: 900});
      const seen = watchPlayer();
      pressRow('Towers');
      await waitFor(() => { expect(player()).toBe('Towers · Spiller'); }, {timeout: 4000});
      // The new number 2, before PodConnect offers a new jump and before the queue is read again.
      pressRow('Jumpman');
      expect(player()).toBe('Jumpman · Starter afspilning');
      await waitFor(() => { expect(player()).toBe('Jumpman · Spiller'); }, {timeout: 4000});
      pressRow('Michicant');
      await waitFor(() => { expect(player()).toBe('Michicant · Spiller'); }, {timeout: 4000});
      await settled(engine);
      expect(seen).toEqual(['Holocene · Spiller', 'Towers · Starter afspilning', 'Towers · Spiller',
        'Jumpman · Starter afspilning', 'Jumpman · Spiller', 'Michicant · Starter afspilning', 'Michicant · Spiller']);
      expect(fake.calls.filter(call => call.service === 'music_queue_play')).toHaveLength(3);
      expect(engine.heard).toEqual(['Holocene', 'Towers', 'Jumpman', 'Michicant']);
    }, 30_000);

  it('number 2 and one more while number 8 is still on its way: number 8 landing never takes the player back', async () => {
    const {engine} = await mount({landMs: 700, closedMs: 1500, lagReads: 1});
    pressRow('Towers');
    await waitFor(() => { expect(engine.jumps).toEqual(['Towers']); });
    const seen = watchPlayer();
    pressRow('Jumpman');
    await sleep(100);
    pressRow('Michicant');
    await waitFor(() => { expect(player()).toBe('Michicant · Spiller'); }, {timeout: 6000});
    expect(seen.slice(1)).toEqual(['Jumpman · Starter afspilning', 'Michicant · Starter afspilning',
      'Michicant · Spiller']);
    expect(engine.heard).toEqual(['Holocene', 'Towers', 'Michicant']);
    await settled(engine);
  }, 30_000);

  it('a press that is refused after the list was read again says why on its row', async () => {
    const {engine} = await mount({landMs: 700, closedMs: 1500});
    pressRow('Towers');
    await waitFor(() => { expect(engine.jumps).toHaveLength(1); });
    engine.refuse = 'spotify_paused';
    pressRow('Jumpman');
    expect(await screen.findByRole('button', {name: /^Blev afvist · .*Jumpman/}, {timeout: 4000})).toBeTruthy();
    expect(player()).toBe('Towers · Spiller');
  }, 30_000);

  it('a press that is refused when its row is not shown says why in the player', async () => {
    const {engine} = await mount({playMs: 500});
    engine.refuse = 'spotify_paused';
    pressRow('Jumpman');
    act(() => { resetNav(); });
    expect(await screen.findByText(/Spotify holder en pause/, {}, {timeout: 4000})).toBeTruthy();
  }, 30_000);

  it.each([
    ['previous six times', 8, ['Forrige', 'Forrige', 'Forrige', 'Forrige', 'Forrige', 'Forrige'] as const],
    ['next six times', 0, ['Næste', 'Næste', 'Næste', 'Næste', 'Næste', 'Næste'] as const],
    ['next and previous mixed', 5, ['Næste', 'Forrige', 'Forrige', 'Næste', 'Næste', 'Forrige'] as const],
  ])('%s, quickly: every press is sent once and the list ends as the room’s queue', async (_, from, keys) => {
    // Answers come out of order, and the first read after a move still has the queue before it.
    const {fake, engine} = await mount({lagReads: 1, readMs: read => (read % 2 ? 500 : 60)});
    act(() => { engine.moveTo(from); });
    await settled(engine);
    for (const key of keys) {
      press(key);
      await sleep(120);
    }
    await settled(engine);
    expect(fake.calls.filter(call => call.service.endsWith('_track'))).toHaveLength(6);
    // The covers cross-fade: the old one is gone a moment later.
    await waitFor(() => { expect(player()).toBe(`${engine.now()?.title ?? ''} · Spiller`); });
  }, 30_000);

  it('a song that is played again never brings back the queue it had the last time', async () => {
    const {engine} = await mount();
    press('Næste');
    await settled(engine);
    // Another list from a phone, with the first song again.
    act(() => { engine.replace([0, 9, 4].flatMap(index => ENGINE_TRACKS[index] ?? [])); });
    await settled(engine);
    expect(titles()).toEqual(['Holocene', 'Wash.', 'Hey, Ma']);
  }, 30_000);

  it('previous right after a press in the queue takes its place, and nothing waits for the row', async () => {
    const {engine} = await mount({closedMs: 3000, landMs: 200});
    pressRow('Towers');
    await waitFor(() => { expect(player()).toBe('Towers · Spiller'); }, {timeout: 4000});
    pressRow('Michicant');
    press('Forrige');
    await sleep(100);
    expect(player()).not.toContain('Michicant');
    await settled(engine);
    expect(engine.jumps).toEqual(['Towers']);
  }, 30_000);

  it('a row the jump passed over can be pressed as long as it is shown', async () => {
    const {engine} = await mount({landMs: 700});
    pressRow('Towers');
    await waitFor(() => { expect(engine.jumps).toEqual(['Towers']); });
    pressRow('Flume');
    await waitFor(() => { expect(player()).toBe('Flume · Spiller'); }, {timeout: 6000});
    expect(engine.heard).toEqual(['Holocene', 'Towers', 'Flume']);
    await settled(engine);
  }, 30_000);

  it('songs the family added stay right after a chosen row, also before the queue is read again', async () => {
    const [now, added, ...rest] = ENGINE_TRACKS;
    const {engine} = await mount({readMs: 800}, [now, added && {...added, origin: 'queued' as const}, ...rest]
      .flatMap(song => song ?? []));
    pressRow('Towers');
    await waitFor(() => { expect(player()).toBe('Towers · Spiller'); }, {timeout: 4000});
    // The rows that leave fade out; the added song is never one of them.
    await waitFor(() => { expect(titles().slice(0, 3)).toEqual(['Towers', 'Re: Stacks', 'Jumpman']); }, {timeout: 700});
    await settled(engine);
    expect(titles().slice(0, 3)).toEqual(['Towers', 'Re: Stacks', 'Jumpman']);
  }, 30_000);

  it('a song added from a phone, and the same song twice in a row, are read when PodConnect says so', async () => {
    const {engine} = await mount({marks: true}, [0, 1, 1, 2, 3].flatMap(index => ENGINE_TRACKS[index] ?? []));
    act(() => { engine.add(ENGINE_TRACKS[8] ?? {title: '', artist: '', uri: ''}); });
    await settled(engine);
    expect(titles()).toEqual(['Holocene', 'Jumpman', 'Re: Stacks', 'Re: Stacks', 'Skinny Love', 'Flume']);
    act(() => { engine.moveTo(2); });
    await settled(engine);
    act(() => { engine.moveTo(3); });
    await settled(engine);
    expect(titles()).toEqual(['Re: Stacks', 'Skinny Love', 'Flume']);
  }, 30_000);

  it('the same row pressed twice is one jump', async () => {
    const {fake, engine} = await mount();
    pressRow('Towers');
    pressRow('Towers');
    await settled(engine);
    expect(fake.calls.filter(call => call.service === 'music_queue_play')).toHaveLength(1);
  }, 30_000);

  it('the song that plays may come again in the queue: nothing between is hidden, and that row can be chosen',
    async () => {
      const {engine} = await mount({}, [0, 1, 0, 2, 1, 3].flatMap(index => ENGINE_TRACKS[index] ?? []));
      await settled(engine);
      pressRow('Re: Stacks', -1);
      await settled(engine);
      expect(titles()).toEqual(['Re: Stacks', 'Flume']);
    }, 30_000);

  it('a pause from any player while a chosen song is on its way takes it back and says nothing later', async () => {
    const {fake} = await mount();
    fake.handle('media_player.play_media', () => ({context: {id: 'late'}}));
    act(() => {
      startMusic(room, {uri: 'spotify:track:new', kind: 'music', title: 'Ny sang', artist: '', artwork: null},
        'search');
    });
    await sleep(50);
    act(() => { media.playPause(room, false); });
    await sleep(200);
    expect(commands.store.getState().wishes[START_KEY]).toBeUndefined();
  }, 30_000);

  it('a row pressed right after pause is the newer press: the pause landing does not take it away', async () => {
    const {fake, engine} = await mount({playMs: 500});
    fake.handle('media_player.media_pause', () => {
      setTimeout(() => { fake.patch(room, 'paused'); }, 150);
      return {context: {id: 'pause'}};
    });
    act(() => { media.playPause(room, false); });
    pressRow('Towers');
    await sleep(300);
    expect(player()).toBe('Towers · Starter afspilning');
    await settled(engine);
    expect(player()).toBe('Towers · Spiller');
  }, 30_000);

  it('a phone that plays another song while a row is on its way: the wall ends on what plays', async () => {
    const {engine} = await mount({landMs: 100});
    pressRow('Towers');
    await waitFor(() => { expect(engine.jumps).toHaveLength(1); });
    act(() => { engine.moveTo(12, 150); });
    await settled(engine);
    expect(engine.now()?.title).toBe('Creature Fear');
    expect(player()).toBe('Creature Fear · Spiller');
  }, 30_000);
});

// Kø, »Før og nu« (owner, 23 Dec: »'nu spiller' skal ligesom stå øverst og så kan man så scrolle modsat og se
// afspilte«): the song that plays stands at the top, what was heard lies above it, and the list never moves under
// somebody who touches or reads it. jsdom has no layout, so the page's few measures are given here.
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {ENGINE_TRACKS, installQueueEngine} from '../../lib/ha/fixtures/queue-engine';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {resetSpeakers} from '../../lib/ha/podconnect';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {QUIET_MS} from './queue-place';

const room = 'media_player.kokkenalrum', SEARCH = 100, CARD = 140, HEIGHT = 700, ROW = 80;
let live: FakeHass | null = null;

async function mount(options: Parameters<typeof installQueueEngine>[3] = {}, tracks = ENGINE_TRACKS, heard = 0,
  setup?: (own: FakeHass) => void) {
  let own: FakeHass | null = null;
  own = createFakeHass({confirmMs: 50, onChange: hass => {
    if (!own || live !== own) return;
    act(() => { transport.setHass(hass); });
  }});
  live = own;
  const engine = installQueueEngine(own, room, tracks, {history: true, ...options});
  for (let n = 1; n <= heard; n += 1) engine.moveTo(n, 0);
  await sleep(20);
  setup?.(own);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(own.hass);
  transport.resync();
  render(<Providers><Shell /></Providers>);
  act(() => { useNav.getState().push('music'); });
  await waitFor(() => { expect(titles('next')).toHaveLength(tracks.length - heard - 1); }, {timeout: 5000});
  return {fake: own, engine};
}

const rows = () => [...document.querySelectorAll<HTMLElement>('#queue [data-row]')];
const songOf = (row: HTMLElement) => ENGINE_TRACKS.find(track => row.textContent.includes(track.title))?.title ?? '?';
const titles = (part?: string) => rows().filter(row => !part || row.dataset.part === part).map(songOf);
const row = (title: string) => {
  const found = rows().find(item => songOf(item) === title);
  if (!found) throw new Error(`${title} is not a row: ${titles().join(', ')}`);
  return found;
};
const port = () => {
  const found = document.querySelector<HTMLElement>('[data-screen="find"]');
  if (!found) throw new Error('Find musik is not open');
  return found;
};
const sleep = (ms: number) => act(async () => { await new Promise(resolve => { setTimeout(resolve, ms); }); });
const scrollTo = (top: number) => {
  port().scrollTop = top;
  fireEvent.scroll(port());
};
/** How far below the search the song that plays stands. */
const top = () => CARD + 8 + rows().findIndex(item => item.dataset.part === 'now') * ROW - port().scrollTop - SEARCH;
const atTop = () => waitFor(() => { expect(top()).toBe(26); }, {timeout: 4000});

describe('what was heard, now and next', () => {
  beforeEach(() => {
    queryClient.clear();
    resetNav();
    resetSpeakers();
    commands.store.setState({wishes: {}});
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function offset(this: HTMLElement) {
      return this.id === 'queue' ? CARD : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height(this: HTMLElement) {
      return this.className.includes('sticky top-0') ? SEARCH : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
  });
  afterEach(() => {
    live = null;
    cleanup();
    vi.restoreAllMocks();
  });

  it('opens with the song that plays at the top; what was heard lies above it, newest nearest', async () => {
    await mount({}, ENGINE_TRACKS, 3);
    expect(titles()).toEqual(ENGINE_TRACKS.map(track => track.title));
    expect(titles('heard')).toEqual(['Holocene', 'Re: Stacks', 'Skinny Love']);
    expect(titles('now')).toEqual(['Flume']);
    await atTop();
    expect(screen.getByRole('button', {name: 'Afspil igen · Skinny Love · Bon Iver'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: /^Flere valg · .*Skinny Love/})).toBeNull();
  }, 30_000);

  it('a heard song whose name comes a read later is not drawn before it has it, and is read again soon', async () => {
    let reads = 0;
    const late = (own: FakeHass) => {
      const answer = own.handlerOf('podvoice.music_queue');
      own.handle('podvoice.music_queue', async (...call) => {
        const {response} = await answer?.(...call) as {response: {played?: {title: string}[]}};
        const nameless = (reads += 1) === 1;
        return {response: {...response, played: response.played?.map((song, index) =>
          nameless && index === 2 ? {...song, title: ''} : song)}};
      });
    };
    await mount({}, ENGINE_TRACKS, 3, late);
    expect(titles('heard')).not.toContain('?');
    await waitFor(() => { expect(titles('heard')).toEqual(['Holocene', 'Re: Stacks', 'Skinny Love']); },
      {timeout: 9000});
    expect(document.querySelector('#queue [data-placeholder]')).toBeNull();
    await atTop();
  }, 30_000);

  it('has nothing above the song that plays when none was heard, and with an older PodConnect', async () => {
    await mount();
    expect(titles('heard')).toEqual([]);
    expect(port().scrollTop).toBe(0);
    cleanup();
    resetNav();
    queryClient.clear();
    const {engine} = await mount({history: false}, ENGINE_TRACKS, 2);
    act(() => { engine.moveTo(3); });
    await waitFor(() => { expect(titles('now')).toEqual(['Flume']); });
    await sleep(700);
    expect(titles()).toEqual(ENGINE_TRACKS.slice(3).map(track => track.title));
    expect(port().scrollTop).toBe(0);
  }, 30_000);

  it('the next song: nothing changes places, the mark moves one row down and the list follows to the top', async () => {
    const {engine} = await mount({}, ENGINE_TRACKS, 3);
    await atTop();
    const ended = row('Flume'), begins = row('Hey, Ma'), stood = port().scrollTop;
    act(() => { engine.moveTo(4); });
    await waitFor(() => { expect(titles('now')).toEqual(['Hey, Ma']); });
    expect(titles()).toEqual(ENGINE_TRACKS.map(track => track.title));
    await atTop();
    expect(port().scrollTop).toBe(stood + ROW);
    expect(row('Flume')).toBe(ended);
    expect(row('Hey, Ma')).toBe(begins);
    expect(ended.dataset.part).toBe('heard');
  }, 30_000);

  it('a song chosen far down goes to the top when it plays, and only what was heard lies above it', async () => {
    const {engine} = await mount({}, ENGINE_TRACKS, 1);
    await atTop();
    const chosen = row('Creature Fear');
    scrollTo(600);
    fireEvent.click(chosen);
    // The row answers at once, and nothing moves before the speaker plays it.
    expect(chosen.dataset.busy).toBe('true');
    expect(port().scrollTop).toBe(600);
    await waitFor(() => { expect(engine.now()?.title).toBe('Creature Fear'); });
    await waitFor(() => { expect(titles('heard')).toEqual(['Holocene', 'Re: Stacks']); }, {timeout: 4000});
    await atTop();
    expect(row('Creature Fear')).toBe(chosen);
    expect(titles('next')).toEqual(['Team', 'For Emma', 'Blindsided']);
  }, 30_000);

  it('a heard song plays again, and the songs the family added are still there', async () => {
    const {engine} = await mount({readMs: 400}, ENGINE_TRACKS, 3);
    act(() => { engine.add({title: 'Beth/Rest', artist: 'Bon Iver', uri: ENGINE_TRACKS[11]?.uri ?? ''}); });
    await sleep(500);
    scrollTo(0);
    fireEvent.click(row('Re: Stacks'));
    expect(row('Re: Stacks').dataset.busy).toBe('true');
    await waitFor(() => { expect(titles('now')).toEqual(['Re: Stacks']); }, {timeout: 4000});
    await waitFor(() => { expect(titles('heard')).toEqual(['Holocene']); }, {timeout: 4000});
    await atTop();
    expect(titles('next')).toEqual(engine.upcoming().map(track => track.title));
    expect(titles('next').slice(0, 3)).toEqual(['Beth/Rest', 'Skinny Love', 'Flume']);
  }, 30_000);

  it('previous goes to the row above, and the songs that were jumped over come again', async () => {
    const {engine} = await mount({}, ENGINE_TRACKS, 1);
    await atTop();
    scrollTo(400);
    fireEvent.click(row('Towers'));
    await waitFor(() => { expect(titles('heard')).toEqual(['Holocene', 'Re: Stacks']); }, {timeout: 4000});
    fireEvent.click(screen.getByRole('button', {name: 'Forrige'}));
    await waitFor(() => { expect(titles('now')).toEqual(['Re: Stacks']); });
    await waitFor(() => { expect(titles('next')).toEqual(engine.upcoming().map(track => track.title)); });
    expect(titles('next').slice(0, 2)).toEqual(['Skinny Love', 'Flume']);
    await atTop();
  }, 30_000);

  it('stands still under somebody who reads, and goes home after a quiet while', async () => {
    const {engine} = await mount({}, ENGINE_TRACKS, 3);
    await atTop();
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      scrollTo(40);
      const order = titles();
      act(() => { engine.moveTo(4); });
      await waitFor(() => { expect(titles('now')).toEqual(['Hey, Ma']); });
      await act(() => vi.advanceTimersByTimeAsync(QUIET_MS - 5000));
      expect(port().scrollTop).toBe(40);
      expect(titles()).toEqual(order);
      await act(() => vi.advanceTimersByTimeAsync(6000));
      await atTop();
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('never moves under a finger', async () => {
    const {engine} = await mount({}, ENGINE_TRACKS, 3);
    await atTop();
    const stood = port().scrollTop;
    fireEvent.touchStart(row('Hey, Ma'), {touches: [{clientX: 0, clientY: 0}]});
    act(() => { engine.moveTo(4); });
    await waitFor(() => { expect(titles('now')).toEqual(['Hey, Ma']); });
    await sleep(600);
    expect(port().scrollTop).toBe(stood);
    fireEvent.touchEnd(row('Hey, Ma'), {touches: []});
    await atTop();
  }, 30_000);

  it('opens at the song that plays again, however far somebody had read', async () => {
    await mount({}, ENGINE_TRACKS, 3);
    await atTop();
    scrollTo(0);
    act(() => { useNav.getState().push('home'); });
    await sleep(300);
    act(() => { useNav.getState().push('music'); });
    await atTop();
  }, 30_000);

  it('a short queue has room for the song that plays to stand at the top', async () => {
    await mount({}, ENGINE_TRACKS.slice(0, 5), 4);
    await atTop();
    const page = document.querySelector<HTMLElement>('#queue')?.closest<HTMLElement>('[style*="min-height"]');
    expect(parseInt(page?.style.minHeight ?? '0', 10)).toBe(port().scrollTop + HEIGHT - 24);
  }, 30_000);
});

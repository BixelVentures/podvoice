// Find musik (design B, Hylder.dc.html): one long page of horizontal cover shelves, without tabs and without a page
// card, composed of the kit's shelf pieces (src/ui/Shelf.tsx). From the top: the 56-px search field (Spotify search
// through PodConnect, podvoice.music_search; PARITY decision 5), the grid of six quick picks (the newest of what was
// played, the AI's first picks and the top tracks), then the shelves in Hylder's order: the »AI-valgt« shelves (podvoice.music_picks: the
// PodVoice add-on chooses search ideas from the time of day, the weekday, the season, the weather and the top artists,
// and says why; the playlists are real ones found by Spotify search), PodConnect's own library reads (»For dig«: the
// top tracks, podvoice.music_shelf; »Fortsæt med at lytte«: what was listened to as contexts, podvoice.music_recent,
// the recently played tracks only when there is no context) and the old Find musik's Stemning and Humør themes as
// chip rows (podvoice.music_moods), each opening a shelf of real playlists for that theme. Every shelf is read once,
// on request, and kept in the query cache (Spotify's shared quota): nothing is read again before it is ten minutes
// old. Without the add-on only »AI-valgt« is missing, and the page says so.
// A tap starts the track (or the playlist, as a context) on the next destination (»Afspil på«), else on the room's
// speaker, through HA's media_player.play_media on that PodConnect room; the speaker playing it confirms the start.
// Last tap wins, nothing is locked while a start runs, and an unknown outcome is said once and never resent.
import {useDeferredValue, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {create, useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import type {AiShelf, DayPart, FindItem, LibraryShelfKind, MoodGroup} from '../../lib/ha/find-music';
import {
  continueItems, DAY_PART_THEME, dayPartOf, dayPartTitle, ERROR_TEXT, FIND_WAITING_TEXT, FindFailure, failureText,
  KIND_LABEL, orderByDayPart, playedWhen, SHELVES, startItemOf, useFindChoices, useFindWaiting, useLibraryShelf,
  useMoods, usePicks, usePlaylists, useRecentContexts, useSearch, useTheme,
} from '../../lib/ha/find-music';
import {useNow, useRefreshAt} from '../../lib/hooks/clock';
import {ownMusic, START_KEY, startMusic} from '../../lib/ha/podconnect';
import {EMPTY_CATALOG} from '../../lib/ha/catalog';
import {useCatalog, useEntity, useLink} from '../../lib/ha/transport';
import {Button, Chip, Choices} from '../../ui';
import {QuickPick, SearchBox, Shelf, ShelfTile, ShelfTileSpace} from '../../ui/Shelf';
import {ScreenHeading, useStartDestination} from './Music';
import {nameOf, StartFailed} from './music-speakers';

const SHELF_ITEMS = 12;
const EMPTY = 'Ingen forslag matcher. Prøv en anden retning.';

// ---- Cards and shelves ------------------------------------------------------------------------------------------

function useStarting(): string | null {
  const start = useStore(commands.store, state => state.wishes[START_KEY]);
  return start?.phase === 'sending' || start?.phase === 'awaiting' ? (start.value as string) : null;
}

// The last start this page sent: where and what (a playlist's speaker reports its tracks, not the playlist).
const useLastStart = create<{entityId: string | null; uri: string | null}>(() => ({entityId: null, uri: null}));

// One tap, one start; a newer tap replaces it (last tap wins).
export const startItem = (destination: string | null, item: FindItem, source: string) => {
  if (!destination) return;
  useLastStart.setState({entityId: destination, uri: item.uri});
  startMusic(destination, startItemOf(item), source);
};

// What plays now from this page (G7 #14): the track the destination reports, or the last start once the speaker
// confirmed it and while it still plays the family's music there. A start that was refused or unknown marks nothing.
function usePlaying(destination: string | null): (item: FindItem) => boolean {
  const target = useEntity(destination);
  const start = useStore(commands.store, state => state.wishes[START_KEY]);
  const last = useLastStart();
  const failed = start?.phase === 'rejected' || start?.phase === 'unknown' || start?.phase === 'not_sent';
  useEffect(() => {
    if (failed) useLastStart.setState({entityId: null, uri: null});
  }, [failed]);
  const live = ownMusic(target) && target?.state === 'playing';
  const content = target?.attributes.media_content_id;
  const started = live && !start && last.entityId === destination ? last.uri : null;
  return item => live && (item.uri === content || item.uri === started);
}

// A track's artist; a context's kind and, on »Fortsæt med at lytte«, when it was played (»Album · i går«).
const bylineOf = (item: FindItem, detail?: string) =>
  item.kind === 'track' ? (item.byline ?? detail ?? '')
    : [KIND_LABEL[item.kind], playedWhen(item.played_at)].filter(Boolean).join(' · ');

interface ShelfProps {
  id: string;
  title: string;
  items: readonly FindItem[] | undefined;
  destination: string | null;
  why?: string | undefined;
  ai?: boolean;
  detail?: string | undefined;
  busy?: boolean;
  status?: string;
  retry?: (() => void) | undefined;
  /** Keep one card's height while busy (a chosen theme's shelf). */
  hold?: boolean;
  /** Opened under its chip: the chip is the title (no heading of its own). */
  bare?: boolean;
  /** A key at the heading's right (»Andre forslag«). */
  action?: ReactNode;
}

const STATUS = 'text-pv-body leading-[normal] text-pv-ink-2';

function ShelfView({id, title, items, destination, why, ai = false, detail, busy, status, retry, hold = false,
  bare = false, action}:
  ShelfProps) {
  const starting = useStarting();
  const playing = usePlaying(destination);
  const cards = (items ?? []).slice(0, SHELF_ITEMS);
  const source = `shelf:${id}`;
  return (
    <>
    <Shelf id={id} title={title} ai={ai} why={why} bare={bare} {...(status ? {status} : {})} retry={retry}
      {...(busy === undefined ? {} : {busy})} action={action}>
      {described => (
        <>
          {cards.map(item => (
            // An AI card is described by the shelf's badge and reason (»AI-valgt · Fordi …«).
            <ShelfTile key={item.uri} kind={item.kind} round={item.kind === 'artist'} title={item.name} ai={ai}
              line={ai ? 'AI-valgt' : bylineOf(item, detail)} cover={item.artwork}
              label={`Afspil ${[item.name, bylineOf(item, detail)].filter(Boolean).join(' · ')}`}
              describedBy={described} busy={starting === item.uri} playing={playing(item)}
              disabled={!destination}
              onPress={() => { startItem(destination, item, source); }} />
          ))}
          {hold && busy && !cards.length ? <ShelfTileSpace /> : null}
        </>
      )}
    </Shelf>
    <StartFailed source={source} />
    </>
  );
}

// The six quick picks (Hylder): what was played last, the AI's first pick for the moment and the time of day, and
// the top tracks; each once, in that order, from the shelves the page reads anyway (no extra Spotify call).
function QuickPicks({sources, destination}: {sources: {items: readonly FindItem[] | undefined; ai?: string}[];
  destination: string | null}) {
  const starting = useStarting();
  const playing = usePlaying(destination);
  const rows: {item: FindItem; ai?: string}[] = [];
  const queues = sources.map(source => [...(source.items ?? [])]);
  for (let round = 0; rows.length < 6 && queues.some(queue => queue.length); round++) {
    queues.forEach((queue, index) => {
      while (rows.length < 6 && queue.length) {
        const item = queue.shift();
        if (!item || rows.some(row => row.item.uri === item.uri)) continue;
        const ai = sources[index]?.ai;
        rows.push(ai ? {item, ai} : {item});
        break;
      }
    });
  }
  if (!rows.length) return null;
  return (
    <>
    <div className="grid grid-cols-3 gap-2.5" role="group" aria-label="Hurtige valg">
      {rows.map(({item, ai}) => (
        <QuickPick key={item.uri} title={item.name} badge={ai ?? ''} cover={item.artwork}
          label={`Afspil ${[item.name, ai ?? bylineOf(item)].filter(Boolean).join(' · ')}`}
          busy={starting === item.uri} playing={playing(item)} disabled={!destination}
          onPress={() => { startItem(destination, item, 'quick'); }} />
      ))}
    </div>
    <StartFailed source="quick" />
    </>
  );
}

function LibraryShelf({shelf, read, destination}: {shelf: LibraryShelfKind; read: ReturnType<typeof useLibraryShelf>;
  destination: string | null}) {
  const {data, isError, isPending, refetch} = read;
  // A failed refresh keeps the shelf it had (the page says once that it is from earlier).
  const failed = isError && !data?.items.length;
  // Never a busy shelf without cards: it stands once its read answered (the page reads it from its start).
  if (isPending) return null;
  return (
    <ShelfView id={shelf.kind} title={shelf.label} why={shelf.why} items={data?.items} destination={destination}
      detail={shelf.detail} busy={isPending} status={failed ? 'Forslagene kunne ikke hentes.' : ''}
      retry={failed ? () => void refetch() : undefined} />
  );
}

// »Fortsæt med at lytte« (Hylder): what was listened to as contexts (playlists, albums, artists, podcasts), newest
// first and each once, then the tracks played on their own (Spotify often names one context only), each album once.
// Without contexts it is the recently played tracks; while the contexts are read the shelf keeps its place.
function ContinueShelf({contexts, tracks, destination}: {contexts: ReturnType<typeof useRecentContexts>;
  tracks: ReturnType<typeof useLibraryShelf>; destination: string | null}) {
  const items = contexts.data?.items;
  if (contexts.isPending) return null;
  if (items?.length) {
    return (
      <ShelfView id="recent-contexts" title={SHELVES[1].label} destination={destination}
        items={continueItems(items, tracks.data?.items ?? [], SHELF_ITEMS)} />
    );
  }
  return <LibraryShelf shelf={SHELVES[1]} read={tracks} destination={destination} />;
}

// ---- Search ------------------------------------------------------------------------------------------------------

function Search({destination}: {destination: string | null}) {
  const [text, setText] = useState('');
  const query = useFindChoices(state => state.query);
  const submit = useFindChoices(state => state.submit);
  const clear = useFindChoices(state => state.clear);
  const {data, error, isError, isFetching} = useSearch(query);
  const status = isError ? failureText(error) : data?.length === 0 && !isFetching ? EMPTY : '';
  return (
    <>
      <SearchBox value={text} onChange={setText} onSubmit={() => { submit(text); }} onClear={clear}
        label="Søg efter en sang" placeholder="Søg efter en sang" />
      {query ? (
        <ShelfView id="search" title="Søgeresultater" items={isError ? [] : data} destination={destination}
          busy={isFetching} status={status} />
      ) : null}
    </>
  );
}

// ---- Stemning and Humør ------------------------------------------------------------------------------------------

function ThemeShelf({theme, destination}: {theme: {id: string; title: string}; destination: string | null}) {
  const {data, error, isError, isFetching, refetch} = useTheme(theme.id);
  const status = isError ? failureText(error) : data?.length === 0 && !isFetching ? EMPTY : '';
  return (
    <ShelfView id={`theme-${theme.id}`} title={theme.title} items={isError ? [] : data} destination={destination}
      busy={isFetching} status={status} hold bare retry={isError ? () => void refetch() : undefined} />
  );
}

// The scrolling ancestor of a node: the screen column in the stack.
function scrollParent(node: HTMLElement): HTMLElement | null {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const {overflowY} = getComputedStyle(el);
    if (overflowY === 'auto' || overflowY === 'scroll') return el;
  }
  return null;
}

function Moods({groups, part, destination}: {groups: readonly MoodGroup[]; part: DayPart;
  destination: string | null}) {
  const chosen = useFindChoices(state => state.theme);
  const choose = useFindChoices(state => state.choose);
  // The chip answers in the tap's own frame; the shelf it opens follows in a deferred render, so mounting a shelf
  // never holds up the choice.
  const shown = useDeferredValue(chosen);
  // One theme is open at a time. Choosing a Humør chip closes an open Stemning shelf above it, which would pull the
  // chip away under the finger; the tapped group stays where it was (WebKit has no CSS scroll anchoring).
  const anchor = useRef<{node: HTMLElement; top: number} | null>(null);
  const sections = useRef(new Map<string, HTMLElement>());
  const pick = (groupId: string, id: string) => {
    const node = sections.current.get(groupId);
    anchor.current = node ? {node, top: node.getBoundingClientRect().top} : null;
    choose(id);
  };
  useLayoutEffect(() => {
    const held = anchor.current;
    anchor.current = null;
    if (!held?.node.isConnected) return;
    const shift = held.node.getBoundingClientRect().top - held.top;
    const scroller = scrollParent(held.node);
    if (shift && scroller) scroller.scrollTop += shift;
  }, [shown]);
  return groups.map(group => {
    // Stemning follows the time of day (the old Find musik's rule), with or without AI; Humør keeps its order.
    const themes = group.id === 'mood' ? orderByDayPart(group.themes, part) : group.themes;
    const picked = group.themes.find(theme => theme.id === chosen);
    const open = group.themes.find(theme => theme.id === shown);
    return (
      <section key={group.id} className="flex min-w-0 flex-col gap-2.5" aria-labelledby={`find-group-${group.id}`}
        ref={node => {
          if (node) sections.current.set(group.id, node);
          else sections.current.delete(group.id);
        }}>
        <h2 id={`find-group-${group.id}`} className="text-[22px] leading-[1.2] font-extrabold tracking-[-0.4px]">
          {group.label}
        </h2>
        <Choices
          aria-label={group.label}
          className="flex flex-wrap gap-pv-s1"
          value={picked?.id ?? null}
          onChange={id => {
            pick(group.id, id);
          }}
          onClear={() => {
            if (picked) pick(group.id, picked.id);
          }}
        >
          {themes.map(theme => (
            <Chip key={theme.id} id={theme.id}>
              {theme.title}
            </Chip>
          ))}
        </Choices>
        {open ? <ThemeShelf key={open.id} theme={open} destination={destination} /> : null}
      </section>
    );
  });
}

// ---- The time of day, »Andre forslag« and »Jeres playlister« -------------------------------------------------

// Without AI the page still follows the time of day (the old Find musik's rule): the day part's own Stemning theme
// stands where the AI's first shelf would, under the old heading (»Til fredag eftermiddag«).
function DayPartShelf({part, now, title, destination, action}: {part: DayPart; now: number; title: string;
  destination: string | null; action: ReactNode}) {
  const {data, error, isError, isFetching, refetch} = useTheme(DAY_PART_THEME[part]);
  const status = isError && !data?.length ? failureText(error) : data?.length === 0 && !isFetching ? EMPTY : '';
  // Never a busy shelf without cards: the page reads this theme from its start (FindMusicPrefetch).
  if (isFetching && !data?.length) return null;
  return (
    <ShelfView id="daypart" title={dayPartTitle(now, part)} why={title} items={data} destination={destination}
      busy={isFetching} status={status} hold retry={isError && !data?.length ? () => void refetch() : undefined}
      action={action} />
  );
}

export const OTHER_FAILED = 'Kunne ikke hente nye forslag. De viste forslag er bevaret.';
export const OTHER_FAILED_EMPTY = 'Kunne ikke hente forslag. Prøv igen.';
export const OTHER_NONE = 'Ingen nye forslag i denne opdatering.';

// »Andre forslag« (the old Find musik's key on its time-of-day list): asked for on the time of day's shelf, it opens
// this shelf with the next Stemning theme in the day part's order; its own key brings the one after. On request only:
// one theme (one cached search) per press, never on opening the page. A press that brings nothing keeps the shown
// suggestions.
function OtherShelf({themes, destination}: {themes: readonly {id: string; title: string}[];
  destination: string | null}) {
  const [step, setStep] = useState(0);
  const [kept, setKept] = useState(0);
  const wanted = themes[step % themes.length];
  const shown = themes[kept % themes.length];
  const read = useTheme(wanted?.id ?? null);
  const before = useTheme(shown?.id ?? null);
  if (!wanted || !shown) return null;
  const fresh = !!read.data?.length;
  const items = fresh ? read.data : before.data;
  const failed = !read.isFetching && (read.isError || read.data?.length === 0);
  const status = !failed ? '' : step === kept || !before.data?.length
    ? (read.isError ? OTHER_FAILED_EMPTY : EMPTY) : read.isError ? OTHER_FAILED : OTHER_NONE;
  return (
    <ShelfView id="other" title="Andre forslag" why={(fresh ? wanted : shown).title} items={items}
      destination={destination} busy={read.isFetching} status={status} hold
      retry={read.isError && !before.data?.length ? () => void read.refetch() : undefined}
      action={themes.length > 1 ? (
        <Button variant="kant" size={44} busy={read.isFetching} onPress={() => {
          setKept(fresh ? step : kept);
          setStep(step + 1);
        }}>{read.isFetching ? 'Henter forslag' : 'Andre forslag'}</Button>
      ) : null} />
  );
}

// »Jeres playlister«: the account's own or followed playlists (Hjem's Musik promises »Dine playlister«).
function PlaylistsShelf({read, destination}: {read: ReturnType<typeof usePlaylists>; destination: string | null}) {
  const {data, error, isError, isPending, refetch} = read;
  const failed = isError && !data?.items.length;
  // Nothing to show yet (never a busy shelf without cards), no playlists on the account, or Spotify asks us to wait
  // (the page says so once).
  if (isPending || (!data?.items.length && (!failed || (error instanceof FindFailure
    && error.code === 'rate_limited')))) return null;
  return (
    <ShelfView id="playlists" title="Jeres playlister" why="Ejet eller fulgt på Spotify" items={data?.items}
      destination={destination} busy={isPending} status={failed ? failureText(error) : ''}
      retry={failed ? () => void refetch() : undefined} />
  );
}

// ---- The page ----------------------------------------------------------------------------------------------------

// The page keeps Find musik's reads warm from its start, as it does Robot's (RobotPrefetch): the same queries with the
// same keys and options, so Find musik's first frame has its shelves, never an empty busy one. Nothing more is read
// than Find musik reads when it opens: each read once now, then only when Find musik opens on an answer older than
// its staleTime (and the theme of the time of day once per session), never by itself; the integration caches them
// too (Spotify's shared quota). It waits for HA and the room catalogue, so the AI picks are read once with the weather
// they are read with on the page.
export function FindMusicPrefetch() {
  const {connected} = useLink();
  const catalog = useCatalog();
  const ready = connected && catalog !== EMPTY_CATALOG;
  const picks = usePicks(ready, catalog.weather[0] ?? null);
  const moods = useMoods(ready);
  useLibraryShelf(SHELVES[0], ready);
  useLibraryShelf(SHELVES[1], ready);
  useRecentContexts(ready);
  usePlaylists(ready);
  const part = dayPartOf(useNow());
  // The time of day's own shelf stands where AI-valgt has nothing (FindMusicScreen's noAi): read its theme then.
  const noAi = !picks.isPending && !picks.data?.shelves.length;
  const stemning = moods.data?.find(group => group.id === 'mood')?.themes.length ?? 0;
  useTheme(ready && noAi && stemning ? DAY_PART_THEME[part] : null);
  return null;
}

// The AI's quiet line when it has nothing to show: switched off, the add-on away, or a plan that failed. A Spotify
// rate limit is the page's own note (EARLIER_TEXT), not the AI's.
function AiStatus({error}: {error: unknown}) {
  if (error instanceof FindFailure && error.code === 'rate_limited') return null;
  return <p className={STATUS} role="status">{failureText(error)}</p>;
}

function AiShelfView({shelf, destination, action}: {shelf: AiShelf | undefined; destination: string | null;
  action?: ReactNode}) {
  if (!shelf) return null;
  return (
    <ShelfView id={shelf.id} title={shelf.title} why={shelf.why} ai items={shelf.items} destination={destination}
      action={action} />
  );
}

export function FindMusicScreen() {
  const destination = useStartDestination();
  const target = useEntity(destination);
  const {weather} = useCatalog();
  const picks = usePicks(true, weather[0] ?? null);
  const moods = useMoods(true);
  const ai = (id: AiShelf['id']) => picks.data?.shelves.find(shelf => shelf.id === id);
  const top = useLibraryShelf(SHELVES[0]);
  const recent = useLibraryShelf(SHELVES[1]);
  const contexts = useRecentContexts();
  const playlists = usePlaylists();
  const now = useNow();
  // The day part changes on a whole hour (Copenhagen is a whole number of hours from UTC).
  useRefreshAt(Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000);
  const part = dayPartOf(now);
  const stemning = moods.data?.find(group => group.id === 'mood')?.themes ?? [];
  const themeTitle = (id: string) => stemning.find(theme => theme.id === id)?.title ?? '';
  // AI-valgt has nothing to show (off, away or failed): the time of day's own shelf stands in its place.
  const noAi = !picks.isPending && !picks.data?.shelves.length;
  const others = orderByDayPart(stemning, part).filter(theme => !(noAi && theme.id === DAY_PART_THEME[part]));
  // »Andre forslag« is asked for on the time of day's shelf (the AI's first, else the day part's own).
  const [asked, setAsked] = useState(false);
  const askOther = asked || !others.length ? null : (
    <Button variant="kant" size={44} onPress={() => {
      setAsked(true);
    }}>Andre forslag</Button>
  );
  // Spotify asks us to wait: the shelves shown are the last that got through (said once, quietly).
  const waiting = useFindWaiting(state => Object.keys(state.reads).length > 0);
  // Nothing got through yet: the page says once that Spotify asks us to wait (no shelf repeats it).
  const limited = !waiting && [picks, top, recent, contexts, playlists].some(read => read.error instanceof FindFailure
    && read.error.code === 'rate_limited');
  return (
    // No page card (PARITY decision 2): the shelves stand on the page, 28 apart, as on Hylder.
    <section id="find-view" className="flex flex-col gap-7 pb-6" aria-labelledby="find-title">
      <ScreenHeading id="find-title" title="Find musik"
        line={destination ? `Næste afspilning: ${nameOf(target, destination)}` : 'Ingen højttaler i rummet'} />
      {waiting || limited ? (
        <p className={STATUS} role="status">{waiting ? FIND_WAITING_TEXT : ERROR_TEXT.rate_limited}</p>
      ) : null}
      <Search destination={destination} />
      <QuickPicks destination={destination} sources={[
        {items: contexts.data?.items.length ? contexts.data.items : recent.data?.items},
        {items: ai('ai_moment')?.items, ai: 'AI-valgt'},
        {items: top.data?.items},
        {items: ai('ai_daypart')?.items, ai: 'AI-valgt'},
      ]} />
      {picks.data?.none ? <AiStatus error={new FindFailure(picks.data.none)} />
        : picks.isError && !picks.data ? <AiStatus error={picks.error} /> : null}
      <AiShelfView shelf={ai('ai_moment')} destination={destination} action={askOther} />
      {noAi && stemning.length ? (
        <DayPartShelf part={part} now={now} title={themeTitle(DAY_PART_THEME[part])} destination={destination}
          action={askOther} />
      ) : null}
      {asked && others.length ? <OtherShelf key={part} themes={others} destination={destination} /> : null}
      <LibraryShelf shelf={SHELVES[0]} read={top} destination={destination} />
      <AiShelfView shelf={ai('ai_artist')} destination={destination} />
      <ContinueShelf contexts={contexts} tracks={recent} destination={destination} />
      <PlaylistsShelf read={playlists} destination={destination} />
      <AiShelfView shelf={ai('ai_daypart')} destination={destination} />
      <AiShelfView shelf={ai('ai_season')} destination={destination} />
      {moods.data ? <Moods groups={moods.data} part={part} destination={destination} /> : null}
    </section>
  );
}

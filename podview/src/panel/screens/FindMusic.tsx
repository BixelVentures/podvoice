// Find musik. One sticky toolbar, one navigation history, and the same queue and room as the player.
import {memo, useDeferredValue, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {useStore} from 'zustand';
import {useSpeakerFault} from '../../lib/diagnostics/speaker';
import {useQueryClient} from '@tanstack/react-query';
import {commands} from '../../lib/ha/commands';
import type {AiShelf, DayPart, FindItem, LibraryShelfKind, MixedResults, MoodGroup} from '../../lib/ha/find-music';
import {
  continueItems, DAY_PART_THEME, dayPartOf, dayPartTitle, ERROR_TEXT, FIND_WAITING_TEXT, FindFailure, failureText,
  KIND_LABEL, mixedCount, musicShortcuts, orderByDayPart, playedWhen, searchAgain, SHELVES, startItemOf, useFindChoices,
  useFindWaiting, useLibraryShelf, useMoods, usePicks, usePlaylists, useRecentContexts, useSearch, useTheme,
  isCollection, useCollectionTracks, useTopArtists,
} from '../../lib/ha/find-music';
import {useDocumentVisible, useNow, useRefreshAt} from '../../lib/hooks/clock';
import {useShown} from '../../lib/motion/shown';
import {playsNow, START_KEY, startMusic} from '../../lib/ha/podconnect';
import {useCatalog, useEntity} from '../../lib/ha/transport';
import {Button, Chip, Choices, Glyph, ScrollArea, ScrollFades} from '../../ui';
import {AiTag} from '../../ui/AiTag';
import {ViewSelector} from '../../ui/Controls';
import {directQueue, useNav} from '../nav';
import type {FindPage} from '../nav';
import {Queue} from './music-queue';
import {useFavorites} from './find-favorites';
import {QueueAdd, QueueAddNotice} from './QueueAdd';
import {
  QuickPick, SearchBox, Shelf, SHELF_SKELETON_TILES, ShelfHeading, ShelfTile, ShelfTileSkeleton, ShelfTileSpace,
  MixCover, MixStrip, ShelfCover, TopResult,
} from '../../ui/Shelf';
import {useSpeakerRoomsKnown} from '../../lib/ha/speaker-rooms';
import {ScreenHeading, speakerStatus, useStartDestination} from './Music';
import {nameOf, StartFailed} from './music-speakers';

const SHELF_ITEMS = 12;
// The AI's shelf (or the day part's own): a row that scrolls, 8-10 playlists.
const MOMENT_ITEMS = 10;
const EMPTY = 'Ingen forslag matcher. Prøv en anden retning.';
export const SEARCHING = 'Søger …';
export const SEARCH_EMPTY = 'Ingen resultater. Prøv et andet søgeord.';

// ---- Cards and shelves ------------------------------------------------------------------------------------------

function useStarting(): string | null {
  const start = useStore(commands.store, state => state.wishes[START_KEY]);
  return start?.phase === 'sending' || start?.phase === 'awaiting' ? (start.value as string) : null;
}

// One tap, one start; a newer tap replaces it (last tap wins).
export const startItem = (destination: string | null, item: FindItem, source: string) => {
  if (!destination) return;
  startMusic(destination, startItemOf(item), source);
};

// What plays now (G7 #14): only what the player's selected speaker reports right now (the one rule, playsNow).
function usePlaying(destination: string | null): (item: FindItem) => boolean {
  const target = useEntity(destination);
  return item => playsNow(target, item.uri);
}

// A track's artist; a context's kind and, on »Fortsæt med at lytte«, when it was played (»Album · i går«).
const bylineOf = (item: FindItem, detail?: string) =>
  item.kind === 'track' ? (item.byline ?? detail ?? '')
    : [KIND_LABEL[item.kind], playedWhen(item.played_at)].filter(Boolean).join(' · ');
const kindOf = (item: FindItem) => item.kind === 'track' ? item.byline ?? '' : KIND_LABEL[item.kind];
function choose(destination: string | null, item: FindItem, source: string) {
  if (isCollection(item)) {
    useNav.getState().openFind({kind: 'mix', title: item.name, item});
  } else {
    startItem(destination, item, source);
  }
}

const labelOf = (item: FindItem, line = bylineOf(item)) =>
  `${isCollection(item) ? 'Åbn' : 'Afspil'} ${[item.name, line].filter(Boolean).join(' · ')}`;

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
  /** Its tiles were cached when it opened: it stands at once (the kit's Shelf `settled`). */
  settled?: boolean;
  limit?: number;
}

const STATUS = 'text-pv-body leading-[normal] text-pv-ink-2';

// The command and speaker change several times per tap, even while the overview is hidden behind search.
// Only a card whose own state changed should ask the kit to render its controls again.
interface CardProps {
  item: FindItem;
  destination: string | null;
  busy: boolean;
  playing: boolean;
}

const ShelfCard = memo(function ShelfCard({item, destination, busy, playing, describedBy, line, source}: CardProps & {
  describedBy: string | undefined; line: string; source: string;
}) {
  return (
    <ShelfTile kind={item.kind} round={item.kind === 'artist'} title={item.name}
      line={line} cover={item.artwork} label={labelOf(item, line)}
      describedBy={describedBy} busy={busy} playing={playing}
      action={item.kind === 'track' && !playing ? <QueueAdd item={item} destination={destination} /> : null}
      disabled={!destination && !isCollection(item)}
      onPress={() => { choose(destination, item, source); }} />
  );
});

function ShelfView({id, title, items, destination, why, ai = false, detail, busy, status, retry, hold = false,
  bare = false, settled = false, limit = SHELF_ITEMS}: ShelfProps) {
  const starting = useStarting();
  const playing = usePlaying(destination);
  const cards = (items ?? []).slice(0, limit);
  const source = `shelf:${id}`;
  return (
    <>
    <Shelf id={id} title={title} ai={ai} why={why} bare={bare} settled={settled} {...(status ? {status} : {})}
      retry={retry}
      {...(busy === undefined ? {} : {busy})}>
      {described => (
        <>
          {cards.map(item => (
            // An AI card is described by the shelf's tag and its line (»AI · Regnvejr og mandag eftermiddag«).
            <ShelfCard key={item.uri} item={item} destination={destination} source={source}
              line={bylineOf(item, detail)} describedBy={described}
              busy={starting === item.uri} playing={playing(item)} />
          ))}
          {cards.length ? null : bare ? (
            // Under its chip the row has its final height from the first frame: the kit's skeleton tiles while it is
            // read, the space of one tile behind a status (green-check F5: nothing below moves twice).
            busy ? Array.from({length: SHELF_SKELETON_TILES}, (_, index) => <ShelfTileSkeleton key={index} />)
              : <ShelfTileSpace />
          ) : hold && busy ? <ShelfTileSpace /> : null}
        </>
      )}
    </Shelf>
    <StartFailed source={source} />
    </>
  );
}

const TrackCard = memo(function TrackCard({item, destination, busy, playing, cover}: CardProps & {
  cover: string | null;
}) {
  return (
    <QuickPick title={item.name} line={busy ? 'Starter…' : kindOf(item)} cover={cover} roomy
      label={labelOf(item, kindOf(item))} busy={busy} playing={playing}
      disabled={!destination} onPress={() => { startItem(destination, item, 'quick'); }}
      action={<QueueAdd item={item} destination={destination} />} />
  );
});

// Four quick picks or the full collection, from the same reads. Actions are siblings of the play target.
function TrackGrid({items, destination, title, detail = false, cover}: {items: readonly FindItem[];
  destination: string | null; title: string; detail?: boolean; cover?: string | null}) {
  const starting = useStarting();
  const playing = usePlaying(destination);
  return (
    <div className={detail ? 'flex flex-col gap-pv-s2' : 'grid grid-cols-2 gap-x-pv-s3 gap-y-pv-s2'}
      role="group" aria-label={title}>
      {items.map((item, index) => (
        <TrackCard key={`${item.uri}:${String(index)}`} item={item} destination={destination}
          cover={item.artwork ?? cover ?? null} busy={starting === item.uri} playing={playing(item)} />
      ))}
    </div>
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
    <ShelfView id={shelf.kind} title={shelf.label} items={data?.items} destination={destination}
      detail={shelf.detail} busy={isPending} status={failed ? 'Forslagene kunne ikke hentes.' : ''}
      retry={failed ? () => void refetch() : undefined} />
  );
}

function Shortcuts({items, destination}: {items: FindItem[]; destination: string | null}) {
  const starting = useStarting();
  const playing = usePlaying(destination);
  if (!items.length) return null;
  return (
    <>
      <section aria-label="Genveje" className="grid grid-cols-3 gap-x-pv-s3 gap-y-pv-s2">
        {items.map(item => (
          <QuickPick key={item.uri} title={item.name} line={kindOf(item)} cover={item.artwork} roomy
            properName={item.kind === 'artist'} label={labelOf(item, kindOf(item))}
            busy={starting === item.uri} playing={playing(item)}
            disabled={!destination && !isCollection(item)}
            onPress={() => { choose(destination, item, 'shortcuts'); }} />
        ))}
      </section>
      <StartFailed source="shortcuts" />
    </>
  );
}

// ---- Search ------------------------------------------------------------------------------------------------------

const SONGS = 8;
const FILTERS = [
  ['all', 'Alt'], ['track', 'Sange'], ['playlist', 'Playlister'],
  ['artist', 'Kunstnere'], ['album', 'Album'], ['show', 'Podcasts'],
] as const;
type SearchFilter = typeof FILTERS[number][0];

// Spotify's own order: the top result followed by songs, then rows of playlists, albums, artists and podcasts.
function SearchResults({results, destination, busy, status}: {results: MixedResults | undefined;
  destination: string | null; busy: boolean; status: string}) {
  const starting = useStarting();
  const playing = usePlaying(destination);
  const [filter, select] = useState<SearchFilter>('all');
  const active = useNav(state => state.findPages.at(-1)?.kind === 'search');
  if (!active) return null;

  // The mixed read lifts the top hit out of its category. Put it back once when narrowing the search.
  const top = filter === 'all' ? results?.top : null;
  const rows = (kind: FindItem['kind'], items: FindItem[] = []) => {
    if (filter === 'all') return items;
    if (filter !== kind) return [];
    return results?.top?.kind === kind ? [results.top, ...items] : items;
  };
  const songs = rows('track', results?.tracks).slice(0, SONGS);
  const playlists = rows('playlist', results?.playlists);
  const albums = rows('album', results?.albums);
  const artists = rows('artist', results?.artists);
  const shows = rows('show', results?.shows);
  const hasResults = results && mixedCount(results) > 0;
  const empty = !top && !songs.length && !playlists.length && !albums.length && !artists.length && !shows.length;
  const what = (item: FindItem) => item.kind === 'track' ? ['Sang', item.byline].filter(Boolean).join(' · ')
    : KIND_LABEL[item.kind];
  return (
    <div className="flex min-w-0 flex-col gap-7" role="group" aria-label="Søgeresultater" aria-busy={busy}>
      {hasResults ? (
        <Choices<SearchFilter> aria-label="Filtrér søgeresultater" value={filter} onChange={select}>
          {FILTERS.map(([id, label]) => <Chip key={id} id={id} size="sm">{label}</Chip>)}
        </Choices>
      ) : null}
      {status ? <p className={STATUS} role="status">{status}</p> : null}
      {!busy && hasResults && empty ? (
        <p className={STATUS} role="status">
          Ingen {FILTERS.find(([id]) => id === filter)?.[1].toLowerCase()} fundet. Prøv Alt eller et andet søgeord.
        </p>
      ) : null}
      {top || songs.length ? (
        <div className="flex flex-col gap-pv-s4">
          {top ? (
            <section className="flex min-w-0 flex-col gap-2.5" aria-labelledby="find-search-top">
              <ShelfHeading id="find-search-top" title="Topresultat" />
              <div className="flex items-center gap-pv-s2 rounded-[16px] bg-pv-surface pr-pv-s2 [&>button:first-child]:flex-1">
              <TopResult title={top.name} line={what(top)} cover={top.artwork} round={top.kind === 'artist'}
                label={labelOf(top, top.kind === 'track' ? top.byline ?? '' : KIND_LABEL[top.kind])}
                busy={starting === top.uri} playing={playing(top)}
                disabled={!destination && !isCollection(top)}
                onPress={() => { choose(destination, top, 'search'); }} />
              <QueueAdd item={top} destination={destination} />
              </div>
            </section>
          ) : null}
          {songs.length ? (
            <section className="flex min-w-0 flex-col gap-2.5" aria-labelledby="find-search-songs">
              <ShelfHeading id="find-search-songs" title="Sange" />
              <div className="grid grid-cols-2 gap-x-pv-s3 gap-y-pv-s2" role="group" aria-label="Sange">
                {songs.map(item => (
                  <QuickPick key={item.uri} title={item.name} line={item.byline ?? ''} cover={item.artwork}
                    action={<QueueAdd item={item} destination={destination} />}
                    label={labelOf(item, item.byline ?? '')} busy={starting === item.uri} playing={playing(item)}
                    disabled={!destination} onPress={() => { startItem(destination, item, 'search'); }} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
      <StartFailed source="search" />
      {playlists.length ? (
        <ShelfView id="search-playlists" title="Playlister" items={playlists} destination={destination} />
      ) : null}
      {albums.length ? (
        <ShelfView id="search-albums" title={filter === 'all' ? 'Albums' : 'Album'}
          items={albums} destination={destination} />
      ) : null}
      {artists.length ? (
        <ShelfView id="search-artists" title="Kunstnere" items={artists} destination={destination} />
      ) : null}
      {/* A podcast is its show: a tap starts it as a context on the speaker (PodConnect's play_context). */}
      {shows.length ? (
        <ShelfView id="search-shows" title="Podcasts" items={shows} destination={destination} />
      ) : null}
    </div>
  );
}

// Typing searches by itself, as search fields elsewhere do: from two letters, once the typing has paused. One Spotify
// search per pause, not per letter (Spotify's shared quota), and none for a text already answered (the query cache).
const AUTO_SEARCH_LETTERS = 2;
export const AUTO_SEARCH_PAUSE_MS = 400;

function SearchField() {
  const input = useRef<HTMLInputElement>(null);
  const pages = useFindPages();
  const active = pages.at(-1)?.kind === 'search';
  const searching = pages.some(page => page.kind === 'search');
  const [text, setText] = useState(() => useFindChoices.getState().query ?? '');
  const submit = useFindChoices(state => state.submit);
  const clear = useFindChoices(state => state.clear);
  const client = useQueryClient();
  const pause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { clearTimeout(pause.current); }, []);
  useLayoutEffect(() => {
    if (searching) return;
    clearTimeout(pause.current);
    clear();
  }, [searching, clear]);
  const enter = () => {
    if (active) return;
    if (!searching) setText('');
    useNav.getState().openFind({kind: 'search', title: 'Søg'});
  };
  const change = (value: string) => {
    if (!active) enter();
    setText(value);
    clearTimeout(pause.current);
    const typed = value.trim();
    // An emptied field brings the shelves back, as the × does; one letter leaves what stands.
    if (!typed) clear();
    else if (typed.length >= AUTO_SEARCH_LETTERS) {
      pause.current = setTimeout(() => { submit(value); }, AUTO_SEARCH_PAUSE_MS);
    }
  };
  // Return submits immediately and cancels the pending debounce.
  const search = () => {
    clearTimeout(pause.current);
    submit(text);
    searchAgain(client, text);
    input.current?.blur();
  };
  return (
    <SearchBox value={active ? text : ''} onChange={change} onSubmit={search}
      inline={{input, active, enter, leave: () => {
        input.current?.blur();
        if (active) useNav.getState().back();
      }}}
      onClear={() => {
        change('');
        input.current?.focus();
      }}
      label="Søg efter musik" placeholder="Søg efter sang, kunstner eller album" />
  );
}

function Search({query, destination}: {query: string; destination: string | null}) {
  const {data, error, isError, isFetching} = useSearch(query);
  // Nothing to show yet: the first search, or one asked again after it failed.
  const status = isFetching && (isError || !data) ? SEARCHING
    : isError ? failureText(error) : data && !mixedCount(data) && !isFetching ? SEARCH_EMPTY : '';
  return <SearchResults key={query} results={isError ? undefined : data} destination={destination}
    busy={isFetching} status={status} />;
}

// ---- Stemning and Humør ------------------------------------------------------------------------------------------

function ThemeShelf({theme, destination}: {theme: {id: string; title: string}; destination: string | null}) {
  const {data, error, isError, isFetching, refetch} = useTheme(theme.id);
  // While it is read (again, after a failure) the skeleton tiles stand in the row's place, without the old status.
  const status = isFetching ? '' : isError ? failureText(error) : data?.length === 0 ? EMPTY : '';
  // A row opened again shows its cached tiles at once, without a fade.
  const [settled] = useState(() => data !== undefined);
  return (
    <ShelfView id={`theme-${theme.id}`} title={theme.title} items={isError ? [] : data} destination={destination}
      busy={isFetching} status={status} hold bare settled={settled}
      retry={isError ? () => void refetch() : undefined} />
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

// The planner's daypart and season searches already resolved to real playlists. A theme only selects those
// results locally, never sending a model title or an invented catalogue key to music_search.
interface ThemeChoice {
  id: string;
  title: string;
  shelf?: AiShelf;
}

function themeGroups(groups: readonly MoodGroup[], part: DayPart, shelves: readonly AiShelf[]) {
  return groups.map(group => {
    const themes: ThemeChoice[] = group.id === 'mood' ? orderByDayPart(group.themes, part) : [...group.themes];
    const slot = group.id === 'mood' ? 'ai_daypart' : 'ai_season';
    const shelf = shelves.find(row => row.id === slot);
    const sameName = (title: string) =>
      title.trim().toLocaleLowerCase('da') === shelf?.title.trim().toLocaleLowerCase('da');
    if (themes.length && shelf && !themes.some(theme => sameName(theme.title))) {
      // The first default stays in place even when a plan arrives after the user has chosen another theme.
      themes.splice(1, 0, {id: shelf.id, title: shelf.title, shelf});
    }
    return {...group, themes};
  });
}

function Moods({groups, destination}: {groups: ReturnType<typeof themeGroups>;
  destination: string | null}) {
  const chosen = useFindChoices(state => state.themes);
  const choose = useFindChoices(state => state.choose);
  // The chip answers in the tap's own frame; the shelf it opens follows in a deferred render, so mounting a shelf
  // never holds up the choice.
  const shown = useDeferredValue(chosen);
  // Anchor only an explicit choice. Filling the initial rows must not move the page.
  const anchor = useRef<{node: HTMLElement; top: number} | null>(null);
  const sections = useRef(new Map<string, HTMLElement>());
  const pick = (groupId: MoodGroup['id'], id: string) => {
    const node = sections.current.get(groupId);
    anchor.current = node ? {node, top: node.getBoundingClientRect().top} : null;
    choose(groupId, id);
  };
  // In the same frame, the row the chip opened (at its final height from its first frame: its tiles or the kit's
  // skeleton tiles) is brought fully into view, in one move. A smooth scroll after the row stood would first push the
  // shelves below out of view and then bring them back (green-check F5, Green 1 Dec); one move never does.
  useLayoutEffect(() => {
    const held = anchor.current;
    anchor.current = null;
    if (!held?.node.isConnected) return;
    const scroller = scrollParent(held.node);
    if (!scroller) return;
    const shift = held.node.getBoundingClientRect().top - held.top;
    const row = held.node.querySelector<HTMLElement>('[data-bare-row]');
    const view = scroller.getBoundingClientRect();
    const box = row?.getBoundingClientRect();
    // The row's bottom where it will be once the anchor holds the group still; never past the row's own top.
    const below = box ? Math.min(box.bottom - shift - view.bottom, box.top - shift - view.top - 92) : 0;
    const move = shift + Math.max(0, below);
    if (move) scroller.scrollTop += move;
  }, [shown]);
  return groups.map(group => {
    const {themes} = group;
    const first = themes[0];
    if (!first) return null;
    const picked = themes.find(theme => theme.id === chosen[group.id]) ?? first;
    const open = themes.find(theme => theme.id === shown[group.id]) ?? first;
    return (
      <section key={group.id} data-mood-group={group.id} className="flex min-w-0 flex-col gap-pv-s2"
        aria-labelledby={`find-group-${group.id}`}
        ref={node => {
          if (node) sections.current.set(group.id, node);
          else sections.current.delete(group.id);
        }}>
        <ShelfHeading id={`find-group-${group.id}`} title={group.label} />
        <ScrollArea axis="x" bare>
        <Choices
          aria-label={group.label}
          className="flex w-max gap-pv-s1"
          value={picked.id}
          onChange={id => { pick(group.id, id); }}
        >
          {themes.map(theme => (
            <Chip key={theme.id} id={theme.id} size="sm">
              {theme.shelf ? <span>{theme.title}<AiTag data-badge="ai" /></span> : theme.title}
            </Chip>
          ))}
        </Choices>
        </ScrollArea>
        {open.shelf ? (
          <ShelfView key={open.id} id={open.id} title={open.title} why={open.shelf.line ?? open.shelf.why}
            ai bare settled items={open.shelf.items} destination={destination} />
        ) : <ThemeShelf key={open.id} theme={open} destination={destination} />}
      </section>
    );
  });
}

// ---- The moment, and »Jeres playlister« ---------------------------------------------------------------------------

// The same tall covers open the same details whether the playlists came from AI or the day part's theme.
function MomentShelf({shelf, part, title, stale, destination}: {
  shelf: AiShelf | undefined; part: DayPart; title: string; stale: boolean; destination: string | null;
}) {
  const playing = usePlaying(destination);
  const paused = useEntity(destination)?.state === 'paused';
  const fallback = useTheme(shelf ? null : DAY_PART_THEME[part]);
  const items = shelf?.items ?? fallback.data;
  if (!items?.length) {
    if (fallback.isPending) return null;
    return (
      <ShelfView id="daypart" title={title} items={items} destination={destination} busy={fallback.isFetching}
        status={fallback.isError ? failureText(fallback.error) : EMPTY}
        retry={fallback.isError ? () => void fallback.refetch() : undefined} />
    );
  }
  return (
    <section className="flex min-w-0 flex-col gap-pv-s2" aria-labelledby="find-moment">
      <ShelfHeading id="find-moment" title={title} why={stale ? undefined : shelf?.line ?? shelf?.why} ai={!!shelf} />
      <MixStrip aria-label={title}>
        {items.slice(0, MOMENT_ITEMS).map(item => (
          <MixCover key={item.uri} title={item.name} cover={item.artwork} line={item.byline ?? ''}
            playing={playing(item) && !paused} paused={playing(item) && paused}
            onPress={() => { useNav.getState().openFind({kind: 'mix', title: item.name, item}); }} />
        ))}
      </MixStrip>
    </section>
  );
}

function MixDetail({item, destination}: {item: FindItem; destination: string | null}) {
  const starting = useStarting();
  const read = useCollectionTracks(item.uri);
  const pages = read.data?.pages;
  const tracks = pages?.flatMap(page => page.items) ?? [];
  const limited = read.error instanceof FindFailure && read.error.code === 'rate_limited';
  const empty = pages?.[0]?.total === 0;
  const message = limited ? ERROR_TEXT.rate_limited
    : read.isFetchNextPageError ? 'Resten af sangene kunne ikke hentes.'
      : read.isError ? 'Sangene kan ikke vises lige nu.'
        : empty ? 'Her er ingen sange endnu.'
          : pages && !tracks.length && !read.hasNextPage ? 'Ingen tilgængelige sange.'
            : pages?.some(page => page.stale) ? FIND_WAITING_TEXT : '';
  return (
    <section aria-label={item.name} className="flex min-w-0 flex-col gap-pv-s4">
      <div className="flex items-center gap-pv-s3">
        <ShelfCover src={item.artwork} title={item.name} />
        <div className="flex min-w-0 flex-col items-start gap-pv-s2">
          <ShelfHeading id="find-release" title={item.name}
            why={[kindOf(item), item.byline].filter(Boolean).join(' · ')} className="max-w-full break-words" />
          <Button variant="primaer" size={44} icon="play" isDisabled={!destination || empty}
            onPress={() => { startItem(destination, item, 'mix'); }}>
            {starting === item.uri ? 'Starter…' : 'Afspil alle'}
          </Button>
        </div>
      </div>
      <StartFailed source="mix" />
      {read.isPending ? <p role="status" className={STATUS}>Henter sange…</p> : null}
      {tracks.length ? (
        <div className="flex flex-col gap-pv-s2">
          <TrackGrid items={tracks} title="Sange" destination={destination} detail
            cover={item.kind === 'album' ? item.artwork : null} />
          <StartFailed source="quick" />
        </div>
      ) : null}
      {message ? <p role="status" className={STATUS}>{message}</p> : null}
      {!limited && (read.hasNextPage || read.isError) ? (
        <Button variant="sekundaer" size={44} className="self-center" isDisabled={read.isFetching}
          onPress={() => { void (read.hasNextPage ? read.fetchNextPage() : read.refetch()); }}>
          {read.isFetching ? 'Henter sange…' : read.isError ? 'Prøv igen' : 'Vis flere'}
        </Button>
      ) : null}
    </section>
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
    <ShelfView id="playlists" title="Jeres playlister" items={data?.items}
      destination={destination} busy={isPending} status={failed ? failureText(error) : ''}
      retry={failed ? () => void refetch() : undefined} />
  );
}

// ---- The page ----------------------------------------------------------------------------------------------------

// A previous direct queue can still be mounted behind Hjem. Prepare the overview on
// the music tile's pointerdown, before the slide. A cover only preloads the chunk.
// A cancelled touch never mutates navigation or replaces an interrupted search.
const overviewPages: FindPage[] = [];
function useFindPages() {
  return useNav(state => state.warm === 'find' && directQueue(state.findPages.at(-1))
    ? overviewPages : state.findPages);
}

export function FindMusicScreen() {
  const destination = useStartDestination();
  const roomsKnown = useSpeakerRoomsKnown();
  const target = useEntity(destination);
  const query = useFindChoices(state => state.query);
  const pages = useFindPages();
  const open = useNav(state => state.openFind);
  const push = useNav(state => state.push);
  const page = pages.at(-1);
  const queue = page?.kind === 'queue';
  useSpeakerFault(!!destination, roomsKnown);
  const overview = !page || (page.kind === 'search' && !query);
  const root = useRef<HTMLElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  // Keep the search and queue bar out of the area the browser targets for focus and scrollIntoView.
  // Its height includes any notice. Scroll padding leaves the visible layout and saved positions alone.
  useLayoutEffect(() => {
    const bar = toolbar.current;
    const port = bar?.closest<HTMLElement>('[data-screen="find"]');
    if (!bar || !port) return;
    const previous = port.style.scrollPaddingTop;
    const measure = () => { port.style.scrollPaddingTop = String(bar.offsetHeight) + 'px'; };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(bar, {box: 'border-box'});
    return () => {
      observer?.disconnect();
      port.style.scrollPaddingTop = previous;
    };
  }, []);
  const scroll = useRef(new Map<string, number>());
  const location = overview ? 'home' : page.kind === 'mix' ? page.item.uri : page.kind;
  // Keep the home shelves mounted so that their horizontal scroll positions survive a detour to the queue.
  useLayoutEffect(() => {
    const port = root.current?.closest<HTMLElement>('[data-screen="find"]');
    if (!port) return;
    port.scrollTop = scroll.current.get(location) ?? 0;
    const save = () => { scroll.current.set(location, port.scrollTop); };
    port.addEventListener('scroll', save, {passive: true});
    return () => { port.removeEventListener('scroll', save); };
  }, [location]);
  useLayoutEffect(() => {
    const port = root.current?.closest<HTMLElement>('[data-screen="find"]');
    if (port && query && useNav.getState().findPages.at(-1)?.kind === 'search') port.scrollTop = 0;
  }, [query]);
  return (
    <section ref={root} id="find-view" className="flex min-w-0 flex-1 flex-col pb-6" aria-labelledby="find-title">
      <ScreenHeading id="find-title" title={page?.title ?? 'Find musik'}
        line={destination ? `Næste afspilning: ${nameOf(target, destination)}` : ''} />
      <div ref={toolbar} className="sticky top-0 z-[6] -mt-4 bg-pv-bg pt-4 [&>.sticky]:mr-0">
        <div className="flex items-center gap-pv-s2 pb-pv-s3">
          <SearchField />
          <ViewSelector screen="music" value={queue ? 'Kø' : 'Lyt nu'}
            options={[{id: 'Lyt nu', label: 'Lyt nu'},
              {id: 'Kø', label: <span className="flex items-center gap-2"><Glyph name="queue" size={19} />Kø</span>}]}
            onChange={value => {
              if (value === 'Kø') open({kind: 'queue', title: 'Kø'});
              else if (queue) push('find');
            }} />
        </div>
        <QueueAddNotice destination={destination} />
        <ScrollFades at="start" />
      </div>
      {!destination ? <p className={STATUS} role="status">{speakerStatus(roomsKnown)}</p> : null}
      {queue && destination ? <Queue key={destination} entityId={destination} /> : null}
      {/* A direct visit to Kø needs no discovery calls, AI requests or hidden album art. */}
      {!directQueue(page) ? <Listen destination={destination} /> : null}
    </section>
  );
}

function Listen({destination}: {destination: string | null}) {
  const {weather} = useCatalog();
  const query = useFindChoices(state => state.query);
  const moods = useMoods(true);
  const top = useLibraryShelf(SHELVES[0]);
  const recent = useLibraryShelf(SHELVES[1]);
  const contexts = useRecentContexts();
  const artists = useTopArtists();
  const playlists = usePlaylists();
  const now = useNow();
  // The day part changes on a whole hour (Copenhagen is a whole number of hours from UTC).
  useRefreshAt(Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000);
  const part = dayPartOf(now);
  const visible = useDocumentVisible();
  const shown = useShown();
  const picks = usePicks(visible && shown, weather[0] ?? null, part);
  const moment = picks.data?.shelves.find(shelf => shelf.id === 'ai_moment');
  const dayTheme = moods.data?.find(group => group.id === 'mood')?.themes.some(row => row.id === DAY_PART_THEME[part]);
  const stale = !!picks.data?.stale;
  const title = moment && stale ? 'Seneste forslag' : dayPartTitle(now, part);
  // Spotify asks us to wait: the shelves shown are the last that got through (said once, quietly).
  const waiting = useFindWaiting(state => Object.keys(state.reads).length > 0);
  // Nothing got through yet: the page says once that Spotify asks us to wait (no shelf repeats it).
  const limited = !waiting && [picks, top, recent, contexts, playlists, artists].some(read =>
    read.error instanceof FindFailure && read.error.code === 'rate_limited');
  const pages = useFindPages();
  const open = useNav(state => state.openFind);
  const page = pages.at(-1);
  const queue = page?.kind === 'queue';
  const shortcuts = musicShortcuts(playlists.data?.items ?? [], artists.data?.items ?? []);
  const favorites = useFavorites();
  const history = recent.data?.items ?? [];
  const previous = contexts.data?.items ?? [];
  const items = history.length ? history : previous;
  const collection = 'Hør igen';
  const groups = themeGroups(moods.data ?? [], part, picks.data?.shelves ?? []);
  const hasSeason = groups.some(group => group.themes.some(theme => theme.shelf?.id === 'ai_season'));
  const extra = picks.data?.shelves.find(shelf => shelf.id === 'ai_artist')
    ?? (!hasSeason ? picks.data?.shelves.find(shelf => shelf.id === 'ai_season') : undefined);
  const overview = !page || (page.kind === 'search' && !query);
  const empty = 'Her vises musik, når I har lyttet på Spotify.';
  return (
    <>
      {!queue && page?.kind !== 'mix' && (waiting || limited) ? (
        <p className={STATUS} role="status">{waiting ? FIND_WAITING_TEXT : ERROR_TEXT.rate_limited}</p>
      ) : null}
      {pages.some(entry => entry.kind === 'search') && query ? <Search query={query} destination={destination} /> : null}
      {page?.kind === 'mix' ? <MixDetail key={page.item.uri} item={page.item} destination={destination} /> : null}
      {page?.kind === 'collection' ? (
        <>
          <TrackGrid items={items} title={collection} destination={destination} detail />
          {!items.length ? <p className={STATUS}>{empty}</p> : null}
          <StartFailed source="quick" />
        </>
      ) : null}
      <div hidden={!overview}>
        <div className="flex min-w-0 flex-col gap-10">
          <Shortcuts items={shortcuts} destination={destination} />
          {moment || dayTheme ? (
            <MomentShelf shelf={moment} stale={stale} part={part} title={title} destination={destination} />
          ) : null}
          {moods.data ? <Moods groups={groups} destination={destination} /> : null}
          {extra ? <ShelfView id={extra.id} title={stale ? 'Flere forslag' : extra.title}
            why={stale ? undefined : extra.line ?? extra.why} ai
            items={extra.items} destination={destination} /> : null}
          <LibraryShelf shelf={SHELVES[0]} read={top} destination={destination} />
          {items.length ? (
            <section className="flex flex-col gap-pv-s3">
              <ShelfHeading id="recent-six" title={collection} action={items.length > 4 ? (
                <Button variant="quiet" size={44} onPress={() => { open({kind: 'collection', title: collection}); }}>
                  Vis alle<Glyph name="chevron" size={16} />
                </Button>
              ) : null} />
              <TrackGrid items={items.slice(0, 4)} title={collection} destination={destination} />
              <StartFailed source="quick" />
            </section>
          ) : recent.isError ? (
            <ShelfView id="recent" title={collection} items={[]} destination={destination}
              status="Historikken kunne ikke hentes." retry={() => void recent.refetch()} />
          ) : null}
          {history.length && previous.length ? (
            <ShelfView id="recent-contexts" title={SHELVES[1].label} destination={destination}
              items={continueItems(previous, [], SHELF_ITEMS)} />
          ) : null}
          {favorites.length ? <ShelfView id="favorites" title="Favoritter" items={favorites}
            destination={destination} limit={favorites.length} /> : null}
          {artists.data?.items.length ? <ShelfView id="artists" title="Kunstnere"
            items={artists.data.items} destination={destination} /> : null}
          <PlaylistsShelf read={playlists} destination={destination} />
        </div>
      </div>
    </>
  );
}

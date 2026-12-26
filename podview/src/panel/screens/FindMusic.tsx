// Find musik. One sticky toolbar, one navigation history, and the same queue and room as the player.
import {memo, useDeferredValue, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {useSpeakerFault} from '../../lib/diagnostics/speaker';
import type {AiShelf, DayPart, FindItem, LibraryTab, MixedResults, MoodGroup} from '../../lib/ha/find-music';
import {
  continueItems, DAY_PART_THEME, dayPartOf, dayPartTitle, ERROR_TEXT, FIND_WAITING_TEXT, FindFailure, failureText,
  KIND_LABEL, lostLoginText, mixedCount, orderByDayPart, playedWhen, searchAgain, SHELVES, useFindChoices,
  useLibraryShelf, useMoods, usePicks, usePlaylists, useRecentContexts, useSearch, useTheme,
  isCollection, useCollectionTracks, useTopArtists, useWaitingReads,
} from '../../lib/ha/find-music';
import {useDocumentVisible, useNow, useRefreshAt} from '../../lib/hooks/clock';
import {useShown} from '../../lib/motion/shown';
import {useProfile, useProfileAccount} from '../../lib/ha/profile';
import {playsFrom, playsNow} from '../../lib/ha/podconnect';
import {useCatalog, useEntity, useLink} from '../../lib/ha/transport';
import {Button, Chip, Choices, Glyph, ScrollArea, ScrollFades, SongList, SongRow} from '../../ui';
import {AiTag} from '../../ui/AiTag';
import {ViewSelector} from '../../ui/Controls';
import {directQueue, queueAt, useNav} from '../nav';
import type {FindPage} from '../nav';
import {Queue} from './music-queue';
import {ProfileKey, ProfileNotice} from './Profiles';
import {QueueAdd, QueueAddNotice} from './QueueAdd';
import {
  CoverPick, MixCoverSkeleton, MixMessage, PlaceMessage, QuickPickSkeleton, SearchBox, Shelf,
  SHELF_SKELETON_TILES, ShelfHeading, ShelfTile, ShelfTileSkeleton,
  ShelfTileSpace, MixCover, MixStrip, ShelfCover, TopResult,
} from '../../ui/Shelf';
import {useSpeakerRoomsKnown} from '../../lib/ha/speaker-rooms';
import {ScreenHeading, speakerStatus, useStartDestination} from './Music';
import {nameOf, StartFailed} from './music-speakers';
import {openMix, startItem, useStarting} from './start-music';

const SHELF_ITEMS = 12;
// The AI's shelf (or the day part's own): a row that scrolls, 8-10 playlists.
const MOMENT_ITEMS = 10;
const EMPTY = 'Ingen forslag matcher. Prøv en anden retning.';
export const SEARCHING = 'Søger …';
export const SEARCH_EMPTY = 'Ingen resultater. Prøv et andet søgeord.';

// Whether this page's lists may be read. Where there are several accounts a change asks for every list again, so a page
// that waits out of sight behind another reads nothing until it is shown.
function useReads(): boolean {
  const shown = useShown();
  const {connected} = useLink();
  return (useProfile() === null || shown) && connected;
}

// ---- Cards and shelves ------------------------------------------------------------------------------------------

// What plays now (G7 #14): only what the player's selected speaker reports right now (the one rule, playsNow).
function usePlaying(destination: string | null): (item: FindItem) => boolean {
  const target = useEntity(destination);
  return item => playsNow(target, item.uri);
}

// A track's artist; a context's kind and, in »Fortsæt«, when it was played (»Album · i går«).
const bylineOf = (item: FindItem, detail?: string) =>
  item.kind === 'track' ? (item.byline ?? detail ?? '')
    : [KIND_LABEL[item.kind], playedWhen(item.played_at)].filter(Boolean).join(' · ');
const kindOf = (item: FindItem) => item.kind === 'track' ? item.byline ?? '' : KIND_LABEL[item.kind];
function choose(destination: string | null, item: FindItem, source: string, list?: string) {
  if (isCollection(item)) {
    openMix(item);
  } else {
    startItem(destination, item, source, list);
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

const TrackRow = memo(function TrackRow({item, destination, busy, playing, cover, list, index}: CardProps & {
  cover: string | null; list: string | undefined; index: number;
}) {
  return (
    <SongRow title={item.name} line={bylineOf(item)} cover={cover} {...(list ? {index} : {})}
      label={labelOf(item)} busy={busy} playing={playing}
      disabled={!destination && !isCollection(item)} onPress={() => { choose(destination, item, 'quick', list); }}
      action={<QueueAdd item={item} destination={destination} />} />
  );
});

// A collection's songs (`list`: a song starts it there and the music goes on), or all of »Fortsæt«. Actions are
// siblings of the play target.
function TrackGrid({items, destination, title, cover, list}: {items: readonly FindItem[];
  destination: string | null; title: string; cover?: string | null; list?: string}) {
  const starting = useStarting();
  const playing = usePlaying(destination);
  return (
    <SongList label={title}>
      {items.map((item, index) => (
        <TrackRow key={`${item.uri}:${String(index)}`} item={item} destination={destination} index={index + 1}
          cover={item.artwork ?? cover ?? null} list={list} busy={starting === item.uri} playing={playing(item)} />
      ))}
    </SongList>
  );
}

// ---- »Fortsæt« ---------------------------------------------------------------------------------------------------

const LATEST = 6;
export const CONTINUE = 'Fortsæt';

const LatestCard = memo(function LatestCard({item, destination, busy, playing}: CardProps) {
  return (
    <CoverPick title={item.name} line={busy ? 'Starter…' : bylineOf(item)} cover={item.artwork}
      properName={item.kind === 'artist'} label={labelOf(item)} busy={busy} playing={playing}
      disabled={!destination && !isCollection(item)}
      play={isCollection(item) ? {busy, isDisabled: !destination, onPress: () => {
        startItem(destination, item, 'continue');
      }} : null}
      onPress={() => { choose(destination, item, 'continue'); }} />
  );
});

// What was heard last, first on the page: the six latest, and the whole history behind »Vis alle«.
function Continue({contexts, recent, destination}: {contexts: ReturnType<typeof useRecentContexts>;
  recent: ReturnType<typeof useLibraryShelf>; destination: string | null}) {
  const open = useNav(state => state.openFind);
  const starting = useStarting();
  const playing = usePlaying(destination);
  const previous = contexts.data?.items ?? [];
  const songs = recent.data?.items ?? [];
  // The contexts lead, so the songs wait for them: a card never changes place once it stands.
  const items = contexts.isPending ? [] : continueItems(previous, songs, LATEST);
  const waiting = contexts.isPending || recent.isPending ? LATEST - items.length : 0;
  const failed = [contexts, recent].filter(read => read.isError);
  if (!items.length && !waiting) {
    return failed.length ? (
      <section className="flex min-w-0 flex-col gap-3" aria-labelledby="find-continue">
        <ShelfHeading id="find-continue" title={CONTINUE} />
        <PlaceMessage className="h-48" retry={() => { for (const read of failed) void read.refetch(); }}>
          {failed.map(read => lostLoginText(read.error)).find(Boolean) ?? 'Historikken kunne ikke hentes.'}
        </PlaceMessage>
      </section>
    ) : null;
  }
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="find-continue">
      <ShelfHeading id="find-continue" title={CONTINUE} action={previous.length + songs.length > items.length ? (
        <Button variant="quiet" size={44} onPress={() => { open({kind: 'collection', title: CONTINUE}); }}>
          Vis alle<Glyph name="chevron" size={16} />
        </Button>
      ) : null} />
      <div className="grid grid-cols-3 gap-pv-s2" role="group" aria-label={CONTINUE} aria-busy={waiting > 0}>
        {items.map(item => (
          <LatestCard key={item.uri} item={item} destination={destination} busy={starting === item.uri}
            playing={playing(item)} />
        ))}
        {Array.from({length: waiting}, (_, index) => <QuickPickSkeleton key={index} />)}
      </div>
      <StartFailed source="continue" />
    </section>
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
              <SongList label="Sange" columns={2}>
                {songs.map(item => (
                  <SongRow key={item.uri} title={item.name} line={item.byline ?? ''} cover={item.artwork}
                    action={<QueueAdd item={item} destination={destination} />}
                    label={labelOf(item, item.byline ?? '')} busy={starting === item.uri} playing={playing(item)}
                    disabled={!destination} onPress={() => { startItem(destination, item, 'search'); }} />
                ))}
              </SongList>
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

const asSearched = (text: string) => text.split(/\s+/).filter(Boolean).join(' ').slice(0, 160);

function SearchField() {
  const input = useRef<HTMLInputElement>(null);
  const pages = useFindPages();
  const active = pages.at(-1)?.kind === 'search';
  const searching = pages.some(page => page.kind === 'search');
  const query = useFindChoices(state => state.query);
  const [text, setText] = useState(query ?? '');
  // A search that began elsewhere (»Gå til kunstneren« in Kø) stands in the field as if it was typed.
  const [known, setKnown] = useState(query);
  if (known !== query) {
    setKnown(query);
    if (query && query !== asSearched(text)) setText(query);
  }
  const submit = useFindChoices(state => state.submit);
  const clear = useFindChoices(state => state.clear);
  const client = useQueryClient();
  const account = useProfileAccount();
  const profile = useProfile();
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
    searchAgain(client, text, account);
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
      {...(profile ? {lead: <ProfileKey now={profile} />} : {})}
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

// ---- One row of covers under one row of chips --------------------------------------------------------------------

function ThemeShelf({theme, destination}: {theme: {id: string; title: string}; destination: string | null}) {
  const {data, error, isError, isFetching, refetch} = useTheme(theme.id, useReads());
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

interface ChipOption<Id extends string> {
  id: Id;
  title: string;
  ai?: boolean;
}

// A heading, its chips and the one row the chosen chip opens: »Humør« and »Jeres musik« look and move the same.
function ChipRow<Id extends string>({id, title, options, value, onChange, children}: {id: string; title: string;
  options: readonly ChipOption<Id>[]; value: Id; onChange: (id: Id) => void; children: (shown: Id) => ReactNode}) {
  // The chip answers in the tap's own frame; the shelf it opens follows in a deferred render, so mounting a shelf
  // never holds up the choice.
  const shown = useDeferredValue(value);
  const section = useRef<HTMLElement>(null);
  // Anchor only an explicit choice. Filling the initial rows must not move the page.
  const anchor = useRef<number | null>(null);
  // In the same frame, the row the chip opened (at its final height from its first frame: its tiles or the kit's
  // skeleton tiles) is brought fully into view, in one move. A smooth scroll after the row stood would first push the
  // shelves below out of view and then bring them back (green-check F5, Green 1 Dec); one move never does.
  useLayoutEffect(() => {
    const top = anchor.current;
    const node = section.current;
    anchor.current = null;
    const scroller = top === null || !node ? null : scrollParent(node);
    if (top === null || !node || !scroller) return;
    const shift = node.getBoundingClientRect().top - top;
    const view = scroller.getBoundingClientRect();
    const box = node.querySelector<HTMLElement>('[data-bare-row]')?.getBoundingClientRect();
    // The row's bottom where it will be once the anchor holds the group still; never past the row's own top.
    const below = box ? Math.min(box.bottom - shift - view.bottom, box.top - shift - view.top - 92) : 0;
    const move = shift + Math.max(0, below);
    if (move) scroller.scrollTop += move;
  }, [shown]);
  return (
    <section ref={section} data-chip-row={id} className="flex min-w-0 flex-col gap-pv-s2"
      aria-labelledby={`find-group-${id}`}>
      <ShelfHeading id={`find-group-${id}`} title={title} />
      <ScrollArea axis="x" bare>
        <Choices<Id> aria-label={title} className="flex w-max gap-pv-s1" value={value}
          onChange={next => {
            anchor.current = section.current?.getBoundingClientRect().top ?? null;
            onChange(next);
          }}>
          {options.map(option => (
            <Chip key={option.id} id={option.id} size="sm">
              {option.ai ? <span>{option.title}<AiTag data-badge="ai" /></span> : option.title}
            </Chip>
          ))}
        </Choices>
      </ScrollArea>
      {children(shown)}
    </section>
  );
}

const TILES_WAITING = Array.from({length: SHELF_SKELETON_TILES}, (_, index) => <ShelfTileSkeleton key={index} />);

// ---- »Humør« -----------------------------------------------------------------------------------------------------

// The planner's daypart and season searches already resolved to real playlists. A theme only selects those
// results locally, never sending a model title or an invented catalogue key to music_search.
interface ThemeChoice {
  id: string;
  title: string;
  shelf?: AiShelf;
}

const sameName = (one: string, other: string) =>
  one.trim().toLocaleLowerCase('da') === other.trim().toLocaleLowerCase('da');

/** One row of moods: the AI's two, then the day part's own order, then the feelings. */
function moodRow(groups: readonly MoodGroup[], part: DayPart, shelves: readonly AiShelf[]) {
  const catalogue: ThemeChoice[] = groups.flatMap(group =>
    group.id === 'mood' ? orderByDayPart(group.themes, part) : group.themes);
  const ai = shelves.filter(shelf => (shelf.id === 'ai_daypart' || shelf.id === 'ai_season')
    && !catalogue.some(theme => sameName(theme.title, shelf.title)))
    .map((shelf): ThemeChoice => ({id: shelf.id, title: shelf.title, shelf}));
  return {ai, catalogue};
}

function Moods({ai, catalogue, destination}: ReturnType<typeof moodRow> & {destination: string | null}) {
  const chosen = useFindChoices(state => state.theme);
  const choose = useFindChoices(state => state.choose);
  // The row's first default stays in place even when a plan arrives after the page opened: its chips then come in
  // after it, never in front of the row that stands.
  const [first] = useState(() => (ai[0] ?? catalogue[0])?.id);
  const lead = catalogue.filter(theme => theme.id === first);
  const themes = [...lead, ...ai, ...catalogue.filter(theme => theme.id !== first)];
  const option = (id: string | null) => themes.find(theme => theme.id === id);
  const picked = option(chosen) ?? option(first ?? null) ?? themes[0];
  if (!picked) return null;
  return (
    <ChipRow id="mood" title="Humør" value={picked.id} onChange={choose}
      options={themes.map(theme => ({id: theme.id, title: theme.title, ai: !!theme.shelf}))}>
      {shown => {
        const open = option(shown) ?? picked;
        return open.shelf ? (
          <ShelfView key={open.id} id={open.id} title={open.title} why={open.shelf.line ?? open.shelf.why}
            ai bare settled items={open.shelf.items} destination={destination} />
        ) : <ThemeShelf key={open.id} theme={open} destination={destination} />;
      }}
    </ChipRow>
  );
}

// The row's place while the themes are read for the first time.
function MoodsWaiting() {
  return (
    <section className="flex min-w-0 flex-col gap-pv-s2 overflow-hidden" aria-labelledby="find-group-mood"
      aria-busy="true">
      <ShelfHeading id="find-group-mood" title="Humør" />
      <div className="h-12" />
      <div className="flex gap-pv-s2">{TILES_WAITING}</div>
    </section>
  );
}

// ---- The moment --------------------------------------------------------------------------------------------------

// The same tall covers open the same details whether the playlists came from AI or the day part's theme.
function MomentShelf({shelf, theme, title, stale, waiting, destination}: {shelf: AiShelf | undefined;
  theme: {id: string; title: string} | undefined; title: string; stale: boolean; waiting: boolean;
  destination: string | null;
}) {
  const playing = usePlaying(destination);
  const paused = useEntity(destination)?.state === 'paused';
  const starting = useStarting();
  const fallback = useTheme(shelf ? null : theme?.id ?? null, useReads());
  const items = shelf?.items ?? fallback.data;
  if (!shelf && !theme && !waiting) return null;
  // The headline has the day and time; the small line is the AI's own title for the moment.
  const line = !shelf ? theme?.title ?? '\u00a0'
    : stale ? 'Nye forslag kommer senere' : sameName(shelf.title, title) ? shelf.line ?? shelf.why : shelf.title;
  const busy = !items?.length && (fallback.isFetching || waiting);
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="find-moment" aria-busy={busy}>
      <ShelfHeading id="find-moment" title={title} why={line} ai={!!shelf} />
      {items?.length ? (
        <MixStrip aria-label={title}>
          {items.slice(0, MOMENT_ITEMS).map(item => (
            <MixCover key={item.uri} title={item.name} cover={item.artwork} line={item.byline ?? ''}
              playing={playing(item) && !paused} paused={playing(item) && paused}
              play={{busy: starting === item.uri, isDisabled: !destination, onPress: () => {
                startItem(destination, item, 'moment');
              }}}
              onPress={() => { openMix(item); }} />
          ))}
        </MixStrip>
      ) : busy ? (
        <div className="flex gap-pv-s3"><MixCoverSkeleton /><MixCoverSkeleton /><MixCoverSkeleton /></div>
      ) : (
        <MixMessage retry={fallback.isError ? () => void fallback.refetch() : undefined}>
          {fallback.isError ? failureText(fallback.error) : EMPTY}
        </MixMessage>
      )}
      <StartFailed source="moment" />
    </section>
  );
}

// ---- »Jeres musik« -----------------------------------------------------------------------------------------------

const LIBRARY: readonly (ChipOption<LibraryTab> & {none: string})[] = [
  {id: 'playlists', title: 'Playlister', none: 'Ingen playlister på kontoen endnu.'},
  {id: 'artists', title: 'Kunstnere', none: 'Jeres kunstnere vises, når I har lyttet på Spotify.'},
  {id: 'top', title: SHELVES[0].label, none: 'Jeres topsange vises, når I har lyttet på Spotify.'},
];

interface LibraryRead {
  data?: {items: readonly FindItem[]} | undefined;
  error?: Error | null;
  isPending?: boolean;
  isFetching?: boolean;
  isError?: boolean;
  refetch?: () => unknown;
}

// One row of one height that switches between the account's lists, artists and songs.
function Library({reads, destination}: {reads: Record<LibraryTab, LibraryRead>; destination: string | null}) {
  const chosen = useFindChoices(state => state.library);
  const choose = useFindChoices(state => state.chooseLibrary);
  const known = (tab: LibraryTab) => (reads[tab].data?.items.length ?? 0) > 0;
  // An account without playlists starts on the first row that has something.
  const first = known('playlists') || reads.playlists.isPending || reads.playlists.isError ? undefined
    : LIBRARY.find(tab => known(tab.id));
  return (
    <ChipRow<LibraryTab> id="library" title="Jeres musik" options={LIBRARY} onChange={choose}
      value={chosen ?? first?.id ?? 'playlists'}>
      {shown => {
        const tab = LIBRARY.find(row => row.id === shown);
        const {data, error, isPending, isFetching, isError, refetch} = reads[shown];
        const items = data?.items ?? [];
        // A failed refresh keeps the row it had. While Spotify asks us to wait, the page says why once.
        const failed = !items.length && isError && !isFetching;
        const limited = error instanceof FindFailure && error.code === 'rate_limited';
        const busy = !items.length && [isPending, isFetching].includes(true);
        return (
          <ShelfView key={shown} id={`library-${shown}`} title={tab?.title ?? ''} items={items} bare settled
            destination={destination} busy={busy}
            detail={shown === 'top' ? SHELVES[0].detail : undefined}
            status={busy || items.length ? '' : !failed ? tab?.none ?? ''
              : limited ? 'Kan ikke hentes lige nu.' : failureText(error)}
            retry={failed ? () => void refetch?.() : undefined} />
        );
      }}
    </ChipRow>
  );
}

function MixDetail({item, destination}: {item: FindItem; destination: string | null}) {
  const starting = useStarting();
  // The list that plays now starts over: said so, and quietly, so nobody restarts the party by accident.
  const again = playsFrom(useEntity(destination), item.uri);
  const read = useCollectionTracks(item.uri);
  const pages = read.data?.pages;
  const tracks = pages?.flatMap(page => page.items) ?? [];
  const limited = read.error instanceof FindFailure && read.error.code === 'rate_limited';
  const empty = pages?.[0]?.total === 0;
  const message = limited ? ERROR_TEXT.rate_limited
    : read.isFetchNextPageError ? 'Resten af sangene kunne ikke hentes.'
      : read.isError ? lostLoginText(read.error) || 'Sangene kan ikke vises lige nu.'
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
          <Button variant={again ? 'lys' : 'primaer'} size={44} icon={again ? 'restart' : 'play'}
            isDisabled={!destination || empty} onPress={() => { startItem(destination, item, 'mix'); }}>
            {starting === item.uri ? 'Starter…' : again ? 'Start forfra' : 'Afspil alle'}
          </Button>
        </div>
      </div>
      <StartFailed source="mix" />
      {read.isPending ? <p role="status" className={STATUS}>Henter sange…</p> : null}
      {tracks.length ? (
        <div className="flex flex-col gap-pv-s2">
          <TrackGrid items={tracks} title="Sange" destination={destination} list={item.uri}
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

// ---- The page ----------------------------------------------------------------------------------------------------

// A previous direct queue can still be mounted behind Hjem. Prepare the overview on
// the music tile's pointerdown, before the slide. A cover prepares nothing.
// A cancelled touch never mutates navigation or replaces an interrupted search.
const overviewPages: FindPage[] = [];
function useFindPages() {
  return useNav(state => state.warm === 'find' && state.findPages.some(directQueue)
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
  // A visit that began in Kø needs no discovery calls, AI requests or hidden album art, neither for Kø itself nor for
  // the one page that was opened from it.
  const direct = pages.some(directQueue) && (queue || page?.kind === 'mix' || (page?.kind === 'search' && !!query));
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
    // Kø finds its own place: the song that plays stands at the top (queue-place.ts).
    if (!port || location === 'queue') return;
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
            }}
            // Kø lies under this page: the shelves are one tap away here too, not only past Kø.
            onAgain={!queue && queueAt(pages) >= 0 ? () => { push('find'); } : undefined} />
        </div>
        <QueueAddNotice destination={destination} />
        <ProfileNotice />
        <ScrollFades at="start" />
      </div>
      {!destination ? <p className={STATUS} role="status">{speakerStatus(roomsKnown)}</p> : null}
      {queue && destination ? <Queue key={destination} entityId={destination} /> : null}
      {!direct ? <Listen destination={destination} /> : queue ? null : <Opened destination={destination} />}
    </section>
  );
}

// The search and the playlist or album that lie on the page now.
function Opened({destination}: {destination: string | null}) {
  const query = useFindChoices(state => state.query);
  const pages = useFindPages();
  const page = pages.at(-1);
  return (
    <>
      {pages.some(entry => entry.kind === 'search') && query
        ? <Search query={query} destination={destination} /> : null}
      {page?.kind === 'mix' ? <MixDetail key={page.item.uri} item={page.item} destination={destination} /> : null}
    </>
  );
}

function Listen({destination}: {destination: string | null}) {
  const {weather} = useCatalog();
  const query = useFindChoices(state => state.query);
  const reads = useReads();
  const moods = useMoods(reads);
  const recent = useLibraryShelf(SHELVES[1], reads);
  const contexts = useRecentContexts(reads);
  const playlists = usePlaylists(reads);
  // »Jeres musik« shows one row at a time. With several accounts the two behind it wait until they are asked for, or
  // the first has nothing to show; with one account they are there from the start.
  const oneAccount = useProfile() === null;
  const library = useFindChoices(state => state.library);
  const spare = reads && (oneAccount || (!library && playlists.data?.items.length === 0));
  const top = useLibraryShelf(SHELVES[0], spare || (reads && library === 'top'));
  const artists = useTopArtists(spare || (reads && library === 'artists'));
  const now = useNow();
  // The day part changes on a whole hour (Copenhagen is a whole number of hours from UTC).
  useRefreshAt(Math.floor(now / 3_600_000) * 3_600_000 + 3_600_000);
  const part = dayPartOf(now);
  const visible = useDocumentVisible();
  const shown = useShown();
  const picks = usePicks(visible && shown && reads, weather[0] ?? null, part);
  const shelves = picks.data?.shelves ?? [];
  const moment = shelves.find(shelf => shelf.id === 'ai_moment');
  const dayTheme = moods.data?.find(group => group.id === 'mood')?.themes.find(row => row.id === DAY_PART_THEME[part]);
  const stale = !!picks.data?.stale;
  const title = moment && stale ? 'Seneste forslag' : dayPartTitle(now, part);
  // Spotify asks us to wait: the shelves shown are the last that got through (said once, quietly).
  const waiting = useWaitingReads()();
  // Nothing got through yet: the page says once that Spotify asks us to wait (no shelf repeats it).
  const limited = !waiting && [picks, top, recent, contexts, playlists, artists].some(read =>
    read.error instanceof FindFailure && read.error.code === 'rate_limited');
  const pages = useFindPages();
  const page = pages.at(-1);
  const queue = page?.kind === 'queue';
  const songs = recent.data?.items ?? [];
  // Each context, then every song heard, so nothing of the history is only on the six cards.
  const history = [...contexts.data?.items ?? [], ...songs];
  const row = moodRow(moods.data ?? [], part, shelves);
  const artist = shelves.find(shelf => shelf.id === 'ai_artist');
  const overview = !page || (page.kind === 'search' && !query);
  const empty = 'Her vises musik, når I har lyttet på Spotify.';
  // What lies under the screen's bottom edge is built right after its first frame, in small pieces: the press that
  // opens Find musik waits only for what it shows.
  const below = useDeferredValue(true, false);
  return (
    <>
      {!queue && page?.kind !== 'mix' && (waiting || limited) ? (
        <p className={STATUS} role="status">{waiting ? FIND_WAITING_TEXT : ERROR_TEXT.rate_limited}</p>
      ) : null}
      <Opened destination={destination} />
      {page?.kind === 'collection' ? (
        <>
          {history.length ? <TrackGrid items={history} title={CONTINUE} destination={destination} />
            : <p className={STATUS}>{empty}</p>}
          <StartFailed source="quick" />
        </>
      ) : null}
      <div hidden={!overview}>
        <div className="flex min-w-0 flex-col gap-pv-s4">
          <Continue contexts={contexts} recent={recent} destination={destination} />
          <MomentShelf shelf={moment} theme={dayTheme} stale={!!moment && stale} title={title}
            waiting={moods.isPending || picks.isFetching} destination={destination} />
          {below ? <>
            {moods.isPending ? <MoodsWaiting /> : row.ai.length || row.catalogue.length ? (
              // The day part decides the order and the default.
              <Moods key={part} {...row} destination={destination} />
            ) : null}
            {/* Its title (»Fordi I hører …«) is its reason: no line that says it again. */}
            {artist ? <ShelfView id={artist.id} title={stale ? 'Flere forslag' : artist.title} ai
              items={artist.items} destination={destination} /> : null}
            <Library destination={destination}
              reads={{playlists, artists, top}} />
          </> : null}
        </div>
      </div>
    </>
  );
}

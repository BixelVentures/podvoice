// Kø (Find musik, design canvas Musik-Koe): what comes next in the room, as PodConnect's native queue has it
// (podvoice.music_queue), on the kit's queue card. Texts are the pre-React player's (presentation.ts queueFaces).
import {useEffect, useRef, useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {motion} from 'motion/react';
import {useStore} from 'zustand';
import {commands, failed, inFlight} from '../../lib/ha/commands';
import {enginePlaying, media, playKey, wishedPlay} from '../../lib/ha/media';
import {accountOf, isActive, listOf, playQueueRow, queueRows, queueKey, queueKeyOf, sourceOf, trackKey, TRANSIENT_QUEUE}
  from '../../lib/ha/podconnect';
import type {QueueItem, QueueRead} from '../../lib/ha/podconnect';
import {useLink} from '../../lib/ha/transport';
import type {FindItem} from '../../lib/ha/find-music';
import {useList} from '../../lib/ha/find-music';
import {useProfileAccount} from '../../lib/ha/profile';
import {canQueue} from '../../lib/ha/queue-add';
import {useDocumentVisible} from '../../lib/hooks/clock';
import {useShown} from '../../lib/motion/shown';
import {Button, QueueCard, QueueEmpty, QueueNote, QueuePlaceholder, QueueRow, Sheet, SheetBody,
  SheetMenu, SheetMenuRow} from '../../ui';
import {dropSecondTap} from '../../ui/double-tap';
import {useNav} from '../nav';
import {wishNotice} from '../ui';
import {OTHER_ACCOUNT} from './music-speakers';
import {useQueueAdd} from './QueueAdd';
import {usePlace} from './queue-place';
import {useQueueRead} from './queue-read';
import {heardOf, rowKeys, songOf} from './queue-rows';
import type {Row} from './queue-rows';
import {openMix, openSearch} from './start-music';

// The row last chosen per player (K6: the same song twice in the queue: the list moves at the chosen occurrence):
// its occurrence, its song, its title, the track that played when it was tapped, and whether a track change may
// still be this tap landing (for a start's wait).
interface Chosen {
  id: string;
  uri: string;
  title: string;
  /** The song after it, which tells the same song twice in the queue apart. */
  following: string | undefined;
  /** Its key on the screen: the row that moves up is the row that was pressed. */
  key: string;
  /** It was one of the songs heard before. */
  heard: boolean;
  from: string;
  open: boolean;
}
const chosenRow = new Map<string, Chosen>();
const CHOSEN_LANDS_MS = 30_000;
// The last name each song was shown with: a later read that has no name for it (the engine looks names up in the
// background) keeps it, so a row is never renamed and never shows a placeholder (owner, 30 Nov).
const knownNames = new Map<string, {title: string; artist: string; artwork: string | null}>();
export function resetQueueNames() {
  knownNames.clear();
}
const named = (item: QueueItem): QueueItem => {
  if (item.title) {
    knownNames.set(item.uri, {title: item.title, artist: item.artist, artwork: item.artwork ?? null});
    return item;
  }
  const known = knownNames.get(item.uri);
  return known ? {...item, ...known} : item;
};

const text = (value: unknown) => (typeof value === 'string' ? value : '');

// Why a room shows no rows, in the old player's words. A read that has not got through yet (TRANSIENT_QUEUE) is never
// a fact about the playback: the room's engine says what plays; the queue is read again within seconds.
const STATUS_TEXT: Partial<Record<QueueRead['status'], string>> = {
  other_account: OTHER_ACCOUNT,
  not_podconnect: 'Ingen kø for denne højttaler',
};
// No Spotify session in the room: a quiet fact, not an error.
export const QUEUE_NONE_TEXT = 'Intet i køen';
export const QUEUE_RADIO_TEXT = 'Radio har ingen kø';
const QUEUE_EMPTY_HELP = 'Vælg en sang, et album eller en playliste. Så vises de næste sange her.';
// A read that truly does not get through (never while the room's queue is known): short, and it recovers itself.
export const QUEUE_FAILED_TEXT = 'Køen svarer ikke lige nu · prøver igen';
// While Spotify asks PodConnect to wait (rate limit) and Speakers has no queue for the room either: calm, not failed.
export const QUEUE_LATER_TEXT = 'Køen kommer om lidt';
export const QUEUE_PENDING_TEXT = 'Spotify finder de næste sange…';

// PodConnect names the occurrences anew when the queue changes, so a pressed row is found again by its song: the one
// with the same song after it, else the first (the bridge chooses the same way).
function occurrenceOf(rows: readonly QueueItem[], row: Pick<Chosen, 'id' | 'uri' | 'following'>): number {
  const same = rows.findIndex(item => item.id === row.id);
  if (same >= 0) return same;
  const before = rows.findIndex((item, index) => item.uri === row.uri && rows[index + 1]?.uri === row.following);
  return before >= 0 ? before : rows.findIndex(item => item.uri === row.uri);
}

// PodConnect names a song's artists in one line; the first is the one searched for.
const singerOf = (artist: string) => artist.split(',')[0]?.trim() ?? '';

// The row's »…« as it was opened. What it offers stays while it is open: nothing moves under the finger.
interface Menu {
  room: string;
  track: string;
  account: string;
  /** The queue's occurrence, or null for the song that plays. */
  id: string | null;
  uri: string;
  /** The queue the song can be put next in, or null. */
  spot: {room: string; generation: number; track: string} | null;
  /** The page of the list it comes from, when it can be opened. */
  list: FindItem | null;
}

// After a start the room says which list it plays a moment after the queue was read, or before: the same song's rows
// are read once more when that changes. A new song is a new read already.
function useQueueOfList(room: string, track: string, generation: number, list: string | null) {
  const client = useQueryClient();
  const last = useRef({room, track, generation, list});
  useEffect(() => {
    const before = last.current;
    last.current = {room, track, generation, list};
    if (before.list === list || before.room !== room || before.track !== track || before.generation !== generation) {
      return;
    }
    void client.invalidateQueries({queryKey: queueKey(room, track, generation)});
  }, [client, room, track, generation, list]);
}

// How long the ✓ stands before the menu closes.
const DONE_SEEN_MS = 700;

/** »Afspil som næste«: one add for this menu, however fast it is tapped. It waits visibly on the row, and the menu
 * closes when the song is there (or could not be put there: the notice says why). */
function PlayNext({spot, song, onDone}: {spot: NonNullable<Menu['spot']>; song: {uri: string; name: string};
  onDone: () => void}) {
  const add = useQueueAdd(spot);
  const sent = useRef(false);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  return (
    <SheetMenuRow icon="queue" name="Afspil som næste" pending={state === 'busy'} done={state === 'done'}
      onPress={() => {
        if (sent.current) return;
        dropSecondTap();
        sent.current = true;
        setState('busy');
        void add(song).then(added => {
          if (added) setState('done');
          setTimeout(onDone, added ? DONE_SEEN_MS : 0);
        });
      }} />
  );
}

// Musik-Koe, »Før og nu« (owner, 23 Dec): the songs heard before, the one that plays, what comes, in one list. The one
// that plays stands at the top of the view, and what was heard lies above it (queue-place.ts). A tap on any other row
// plays that occurrence once; its picture waits until the speaker plays it (its words stay), and the song that plays
// keeps its mark until then. Only when the speaker confirms does the list move, once. A tap on the song that plays
// pauses or resumes. Radio and nothing playing have no queue.
export function Queue({entityId}: {entityId: string}) {
  // The shell keeps this read warm from the page's start (QueuePrefetch), so the player opens with its queue.
  const {entity, readable, data, isError, isFetching, naming, before, isPlaceholderData} = useQueueRead(entityId, true);
  const push = useNav(state => state.push);
  const {generation} = useLink();
  const account = useProfileAccount();
  const [menu, setMenu] = useState<Menu | null>(null);
  const play = useStore(commands.store, state => state.wishes[playKey(entityId)]);
  const wish = useStore(commands.store, state => state.wishes[queueKeyOf(entityId)]);
  const active = isActive(entity);
  const radio = sourceOf(entity) === 'radio';
  const other = accountOf(entity) === 'other';
  const wished = wishedPlay(play);
  const playing = enginePlaying(wished ?? entity?.state);
  // Only rows with a name are drawn: never a placeholder title (owner, 30 Nov). The bridge names them in the same read.
  const rows = readable && data?.status === 'ready' ? data.items.map(named).filter(item => !!item.title) : [];
  // Nothing known yet (the first read is on its way, or read again after one that did not get through): the kit's
  // quiet skeleton rows, no text. Only a read that has given up says so (owner, 8 Dec: »vise lazy load hvis den
  // staller«).
  const loading = readable && !data && (!isError || isFetching);
  // A read that did not get through, or Spotify still picking, with no list for this track yet.
  const transient = readable && !loading && !rows.length && (isError || (!!data && TRANSIENT_QUEUE.has(data.status)));
  const gaveUp = transient && data?.status !== 'pending';
  // The list the rows were read under. When the room says that it plays another one, or none, these rows' name is
  // yesterday's news: nothing is said until they are read again.
  const under = readable ? data?.context?.uri ?? null : null;
  const plays = listOf(entity);
  const fromList = under === plays ? under : null;
  useQueueOfList(entityId, trackKey(entity), generation, plays);
  // Asked for only while somebody can see Kø; the rows stand without it.
  const visible = useDocumentVisible(), shown = useShown();
  const from = useList(readable ? plays : null, visible && shown);
  const listed = (item: QueueItem) => item.origin === 'context' && fromList ? from : null;
  // The speaker confirmed a row (it plays that track): the rows up to it leave now.
  const playingUri = text(entity?.attributes.media_content_id);
  const playingTitle = text(entity?.attributes.media_title);
  let chosen = chosenRow.get(entityId);
  // The engine left the track it played at the tap for one the queue does not list: that is the chosen row
  // playing under another track id (Spotify plays a relinked copy of a song: go-librespot reports the copy's id).
  // Its row moves up, never back to »Afspil« (Green check 30 Nov: Afspil → Starter → Afspil). A named row only
  // when the speaker's title is its title, so another song started from elsewhere never takes its place.
  if (chosen?.open && chosen.uri !== playingUri && playingUri && chosen.from !== playingUri &&
    !rows.some(item => item.uri === playingUri) && (chosen.heard || occurrenceOf(rows, chosen) >= 0) &&
    (!chosen.title || chosen.title === playingTitle)) {
    chosen = {...chosen, uri: playingUri};
    chosenRow.set(entityId, chosen);
  }
  // Rows read while the song before played still have the song that plays now, and those above it, which have left. In
  // the song's own list, the song that plays may come again further down: that is a row like the others.
  const landed = chosen?.uri === playingUri ? chosen : null;
  const at = !before || landed?.heard ? -1
    : landed ? occurrenceOf(rows, landed) : rows.findIndex(item => item.uri === playingUri);
  // The songs the family added stay when a row below them is chosen (owner, 23 Dec): they come right after it.
  const added = landed && at >= 0 ? rows.slice(0, at).filter(item => item.origin === 'queued') : [];
  const coming = at >= 0 ? [...added, ...rows.slice(at + 1)] : rows;
  // Songs the engine is still naming (read again within seconds): skeleton rows under the named ones, never a
  // placeholder title, and never a list cut short to its first named rows.
  const unnamed = readable && naming && data
    ? Math.min(3, data.items.map(named).filter(item => !item.title).length) : 0;
  const later = gaveUp && data?.wait === 'rate_limited';
  const reason = !entity ? '' : other ? OTHER_ACCOUNT : !active ? QUEUE_NONE_TEXT
    : radio ? QUEUE_RADIO_TEXT : later ? '' : gaveUp ? QUEUE_FAILED_TEXT
      : data && !transient ? STATUS_TEXT[data.status] ?? '' : '';
  // Only a read that does not get through is an error; no session, radio or another login are quiet facts.
  const failing = reason === QUEUE_FAILED_TEXT;
  const pending = transient && data?.status === 'pending';
  // The heading's line says only why the rows are missing or late (owner, 30 Nov: no »21 numre · Køkkenalrum«).
  const meta = reason || (pending ? QUEUE_PENDING_TEXT : '') || (later ? QUEUE_LATER_TEXT : '');
  const title = text(entity?.attributes.media_title), artist = text(entity?.attributes.media_artist);
  const cover = text(entity?.attributes.entity_picture);
  const showCurrent = !!entity && active && !radio && !!title;
  const track = playingUri || title;
  const picture = /^(?:\/api\/|https:\/\/)/.test(cover) ? cover : null;
  const nowSong = showCurrent ? songOf({uri: track, title, artist, artwork: picture}) : null;
  // PodConnect's own list of what was heard, read for this very song.
  const read = readable && (data?.status === 'ready' || data?.status === 'empty') && !before && !isPlaceholderData;
  const played = readable ? data?.played : undefined;
  const past = heardOf(entityId, nowSong, {known: !!played, ahead: at >= 0, back: landed?.heard ?? false,
    told: read && played ? played.map(named).filter(item => !!item.title) : null});
  const items = [...past.again, ...coming];
  const keys = rowKeys(entityId, past.list, showCurrent ? track : null, items, landed?.key ?? null);
  const fresh: Row[] = [
    ...past.list.map((item, index) => ({key: keys.heard[index] ?? '', part: 'heard' as const, item})),
    ...(nowSong && keys.now ? [{key: keys.now, part: 'now' as const, item: nowSong}] : []),
    ...items.map((item, index) => ({key: keys.next[index] ?? '', part: 'next' as const, item})),
  ];
  // What follows a song that was heard is only known when it is read: until then only the mark moves.
  const unsure = !!landed?.heard && !!played && !read && !isError;
  const {setRoot, rows: list, glide, room, press} = usePlace(fresh, unsure);
  // The row that was pressed. It keeps its key when a newer read has given it another name.
  const tapped = chosen && chosen.id === wish?.value && (inFlight(wish) || failed(wish)) ? chosen : null;
  const pressed = tapped && (list.find(row => row.key === tapped.key && row.part !== 'now') ??
    list.find(row => row.item === items[occurrenceOf(items, tapped)]))?.key;
  const starting = inFlight(wish) ? pressed : null;
  // The row a tap did not play says so itself (and the music goes on as it was).
  const failedRow = failed(wish) ? {key: pressed, text: wishNotice(wish)} : null;
  const shownSongs = list.filter(row => row.part !== 'now').map(row => row.item.uri).join('|');
  useEffect(() => {
    queueRows.set(entityId, new Set(shownSongs.split('|')));
    return () => { queueRows.delete(entityId); };
  }, [entityId, shownSongs]);
  // An open menu belongs to this exact occurrence. Discard it when the room, song, profile or queue changes.
  const valid = menu?.room === entityId && menu.track === track && menu.account === account ? menu : null;
  const picked = valid ? items.find(item => item.id === valid.id && item.uri === valid.uri) : undefined;
  // The song that plays has a menu when there is somewhere to go from it.
  const now = showCurrent && readable && (singerOf(artist) || from?.canOpen) ? {title, artist} : null;
  const song = picked ?? (valid?.id === null ? now : null);
  if (menu && !song) setMenu(null);
  const openMenu = (item: QueueItem) => {
    dropSecondTap();
    // A song that somebody queued, or that is the next one, is where »Afspil som næste« would put it.
    const next = item.origin !== 'queued' && item.uri !== items[0]?.uri && canQueue(entity, item.uri);
    setMenu({room: entityId, track, account, id: item.id, uri: item.uri,
      spot: next ? {room: entityId, generation, track: trackKey(entity)} : null,
      list: listed(item)?.canOpen ? from?.item ?? null : null});
  };
  const openCurrentMenu = () => {
    dropSecondTap();
    setMenu({room: entityId, track, account, id: null, uri: playingUri, spot: null,
      list: from?.canOpen ? from.item : null});
  };
  const close = () => {
    dropSecondTap();
    setMenu(null);
  };
  const singer = singerOf(song?.artist ?? '');
  const choose = ({key, part, item}: Row) => {
    // Never locked: a tap on another row while one starts is the newer choice (last tap wins). The same row again while
    // it starts is a double tap: it is on its way.
    if (starting === key || !item.id) return;
    const following = part === 'next' ? items[items.findIndex(other => other.id === item.id) + 1]?.uri : undefined;
    const choice = {id: item.id, uri: item.uri, title: item.title, following, key, heard: part === 'heard',
      from: playingUri, open: true};
    chosenRow.set(entityId, choice);
    // A track change later than a start's wait is not this tap landing.
    setTimeout(() => {
      const now = chosenRow.get(entityId);
      if (now?.id !== choice.id || now.from !== choice.from) return;
      chosenRow.set(entityId, {...now, open: false});
    }, CHOSEN_LANDS_MS);
    press();
    // The song after it is only needed where the same song is there twice.
    playQueueRow(entityId, item, items.some(row => row.id !== item.id && row.uri === item.uri) ? following : undefined);
  };
  if (!showCurrent && !items.length && !loading && !unnamed && (reason === QUEUE_NONE_TEXT || radio)) {
    return (
      <QueueEmpty title={reason} text={QUEUE_EMPTY_HELP} action={
        <Button variant="primaer" size={56} icon="music" onPress={() => { push('find'); }}>Find musik</Button>} />
    );
  }
  const first = list.findIndex(row => row.part === 'now');
  // The stack owns the page transition. Only confirmed changes move the list.
  return (
    <div ref={setRoot} className="shrink-0" style={{minHeight: room}}>
      <motion.div className="flex flex-col" style={{y: glide}}>
        <QueueCard className="shrink-0" heading="Kø" meta={meta} busy={loading && isFetching}
          status={loading ? 'loading' : failing ? 'error' : reason ? 'quiet' : 'ready'}>
          {/* One list: a row keeps its element from »comes« to »plays« to »heard«. */}
          {list.map((row, index) => {
            const {key, part, item} = row;
            const line = index > 0 && part !== 'now' && list[index - 1]?.part !== 'now';
            if (part === 'now') {
              return (
                <QueueRow key={key} title={title} artist={artist} cover={picture} line={false}
                  mark={playing ? 'playing' : 'paused'} data-current="true" data-part="now"
                  data-playback={playing ? 'playing' : 'paused'} data-row={key}
                  label={`${playing ? 'Spiller nu:' : 'På pause:'} ${[title, artist].filter(Boolean).join(' · ')}` +
                    (other ? '' : ` · ${playing ? 'Sæt på pause' : 'Fortsæt'}`)}
                  isDisabled={other}
                  {...(now ? {options: {
                    label: ['Flere valg · 1', title, artist].filter(Boolean).join(' · '),
                    onPress: openCurrentMenu,
                  }} : {})}
                  onPress={() => {
                    media.playPause(entityId, !playing);
                  }} />
              );
            }
            const busy = starting === key;
            const failed = !busy && failedRow?.key === key ? failedRow.text : null;
            const heard = part === 'heard';
            // The place in the queue is said to those who cannot see it (the song that plays is 1). Nobody else needs
            // it.
            const copy = [heard ? '' : String(index - first + 1), item.title, item.artist].filter(Boolean).join(' · ');
            // Every row can be chosen (another login's queue is never shown): the bridge reads the queue again at the
            // tap and jumps only when PodConnect offers it then, so a read made a moment too early never locks it.
            const selectable = !other;
            return (
              <QueueRow key={key} title={item.title} artist={item.artist} cover={item.artwork ?? null} heard={heard}
                line={line} mark={busy ? 'starting' : null} data-track-id={item.id} data-current="false"
                data-part={part} data-row={key} data-playback={heard ? 'heard' : 'upcoming'} data-busy={busy ? 'true' : undefined}
                data-failed={failed ? 'true' : undefined} {...(failed ? {note: failed} : {})}
                // One change per action (owner, 1 Dec): a starting row keeps its words (its mark shows the wish) and
                // changes once, to »Spiller nu«, when the speaker confirms.
                label={`${failed ? `${failed}:` : heard ? 'Afspil igen ·' : 'Afspil'} ${copy}`}
                isDisabled={!selectable}
                {...(selectable && !heard ? {options: {
                  label: 'Flere valg · ' + copy,
                  onPress: () => { openMenu(item); },
                }} : {})}
                onPress={() => {
                  if (selectable) choose(row);
                }} />
            );
          })}
          {loading ? [0, 1, 2].map(index => <QueuePlaceholder key={index} line={index > 0} />) : null}
          {!loading && unnamed ? Array.from({length: unnamed}, (_, index) =>
            <QueuePlaceholder key={`naming:${String(index)}`} />) : null}
          {readable && data?.status === 'empty' ? (
            <QueueNote>{showCurrent ? 'Ingen flere sange i køen.' : 'Ingen sange i køen.'}</QueueNote>
          ) : null}
        </QueueCard>
      </motion.div>
      {readable ? (
        <Sheet isOpen={!!song} title={song?.title ?? ''} onClose={close}>
          {song && menu ? (
            <SheetBody>
              <SheetMenu>
                {picked ? <SheetMenuRow icon="play" name="Afspil nu" onPress={() => {
                  close();
                  const row = list.find(({item}) => item.id === picked.id);
                  if (row) choose(row);
                }} /> : null}
                {menu.spot && picked ? <PlayNext spot={menu.spot} song={{uri: picked.uri, name: picked.title}}
                  onDone={() => { setMenu(open => open === menu ? null : open); }} /> : null}
                {menu.list ? <SheetMenuRow icon="list" detail={menu.list.name}
                  name={menu.list.kind === 'album' ? 'Gå til albummet' : 'Gå til playlisten'} onPress={() => {
                    close();
                    if (menu.list) openMix(menu.list);
                  }} /> : null}
                {singer ? <SheetMenuRow icon="person" name="Gå til kunstneren" detail={singer} onPress={() => {
                  close();
                  openSearch(singer);
                }} /> : null}
              </SheetMenu>
            </SheetBody>
          ) : null}
        </Sheet>
      ) : null}
    </div>
  );
}

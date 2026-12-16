// Kø (Afspiller, design canvas Musik-Koe): what comes next in the room, as PodConnect's native queue has it
// (podvoice.music_queue), on the kit's queue card. Texts are the pre-React player's (presentation.ts queueFaces).
import {useState} from 'react';
import {useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import {enginePlaying, media, playKey, wishedPlay} from '../../lib/ha/media';
import {accountOf, isActive, playQueueRow, queueKeyOf, sourceOf, trackKey, TRANSIENT_QUEUE, useQueue}
  from '../../lib/ha/podconnect';
import type {QueueItem, QueueRead} from '../../lib/ha/podconnect';
import {useEntity, useLink} from '../../lib/ha/transport';
import {itemSchema} from '../../lib/ha/find-music';
import {Button, MotionList, MotionRow, QueueCard, QueueNote, QueuePlaceholder, QueueRow, Sheet, SheetBody,
  SheetRow} from '../../ui';
import {FavoriteAction} from './find-favorites';
import {useNav} from '../nav';
import {refusalReason, UNKNOWN_TEXT} from '../ui';
import {OTHER_ACCOUNT} from './music-speakers';

// The row last chosen per player (K6: the same song twice in the queue: the list moves at the chosen occurrence):
// its occurrence, its song, its title, the track that played when it was tapped, and whether a track change may
// still be this tap landing (for a start's wait).
const chosenRow = new Map<string, {id: string; uri: string; title: string; from: string; open: boolean}>();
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
// A read that truly does not get through (never while the room's queue is known): short, and it recovers itself.
export const QUEUE_FAILED_TEXT = 'Køen svarer ikke lige nu · prøver igen';
// While Spotify asks PodConnect to wait (rate limit) and Speakers has no queue for the room either: calm, not failed.
export const QUEUE_LATER_TEXT = 'Køen kommer om lidt';
export const QUEUE_PENDING_TEXT = 'Spotify finder de næste sange…';
// The queue of what a room plays, while it can be read: something plays or pauses there, it is not radio and not
// another Spotify login. A new track (or a resync) is a new read (the query key carries both); `follow` while
// Afspiller shows it (read on opening and once a minute).
export function useQueueRead(entityId: string | null, follow = false) {
  const entity = useEntity(entityId);
  const {generation} = useLink();
  const readable = isActive(entity) && sourceOf(entity) !== 'radio' && accountOf(entity) !== 'other';
  return {entity, readable, ...useQueue(entityId, trackKey(entity), generation, readable, follow)};
}

// The current row's identity per player: it keeps the key of the queue row it came from while that track plays, so
// the row that was chosen is the row that moves up into slot 1 (G7 #4), and a later read never re-mounts it.
const currentRow = new Map<string, {uri: string; key: string}>();

// A row's identity across reads: the track and its occurrence (K6: the same song twice is two rows). Read ids are
// not needed for it, so a new read with the same songs never re-mounts them.
function rowKeys(rows: readonly {uri: string}[]): string[] {
  const seen = new Map<string, number>();
  return rows.map(row => {
    const n = seen.get(row.uri) ?? 0;
    seen.set(row.uri, n + 1);
    return `${row.uri}#${String(n)}`;
  });
}

// Musik-Koe: the current song is row 1, the queue's rows follow. A tap on a later row plays that occurrence once;
// the row's number gives way to the pending mark until the speaker plays it (its words stay), and row 1 keeps its
// mark until then. Only when the speaker confirms does the list move, once (owner, 30 Nov: »blødere … elegant«): the
// chosen row becomes the one playing where it is (the same element: its key is row 1's now), the rows above it fade
// and close together on the kit's MotionList, and it and the rows under it glide up as one block with them. The
// numbers stay as they were until the rows above are gone (no row is ever numbered twice). A tap on row 1 pauses or
// resumes. Radio and nothing playing have no queue.
export function Queue({entityId, embedded = false}: {entityId: string; embedded?: boolean}) {
  // The shell keeps this read warm from the page's start (QueuePrefetch), so the player opens with its queue.
  const {entity, readable, data, isError, isFetching, naming} = useQueueRead(entityId, true);
  const [menu, setMenu] = useState<{room: string; track: string; id: string; uri: string} | null>(null);
  const push = useNav(state => state.push);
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
  const keys = rowKeys(rows);
  // The speaker confirmed a row (it plays that track): the rows up to it leave now.
  const playingUri = text(entity?.attributes.media_content_id);
  const playingTitle = text(entity?.attributes.media_title);
  let chosen = chosenRow.get(entityId);
  // The engine left the track it played at the tap for one the queue does not list: that is the chosen row
  // playing under another track id (Spotify plays a relinked copy of a song: go-librespot reports the copy's id).
  // Its row moves up, never back to »Afspil« (Green check 30 Nov: Afspil → Starter → Afspil). A named row only
  // when the speaker's title is its title, so another song started from elsewhere never takes its place.
  if (chosen?.open && chosen.uri !== playingUri && playingUri && chosen.from !== playingUri &&
    !rows.some(item => item.uri === playingUri) && rows.some(item => item.id === chosen?.id) &&
    (!chosen.title || chosen.title === playingTitle)) {
    chosen = {...chosen, uri: playingUri};
    chosenRow.set(entityId, chosen);
  }
  const chosenAt = chosen?.uri === playingUri ? rows.findIndex(item => item.id === chosen.id) : -1;
  const at = chosenAt >= 0 ? chosenAt : rows.findIndex(item => item.uri === playingUri);
  const items = at >= 0 ? rows.slice(at + 1) : rows;
  // Songs the engine is still naming (read again within seconds): skeleton rows under the named ones, never a
  // placeholder title, and never a list cut short to its first named rows.
  const unnamed = readable && naming && data
    ? Math.min(3, data.items.map(named).filter(item => !item.title).length) : 0;
  const itemKeys = at >= 0 ? keys.slice(at + 1) : keys;
  const starting = wish && (wish.phase === 'sending' || wish.phase === 'awaiting') ? (wish.value as string) : null;
  const later = gaveUp && data?.wait === 'rate_limited';
  const reason = !entity ? '' : other ? OTHER_ACCOUNT : !active ? QUEUE_NONE_TEXT
    : radio ? 'Radio har ingen kø' : later ? '' : gaveUp ? QUEUE_FAILED_TEXT
      : data && !transient ? STATUS_TEXT[data.status] ?? '' : '';
  // Only a read that does not get through is an error; no session, radio or another login are quiet facts.
  const failing = reason === QUEUE_FAILED_TEXT;
  // The row a tap did not play says so itself (and the music goes on as it was).
  const failedRow = wish && (wish.phase === 'rejected' || wish.phase === 'unknown' || wish.phase === 'not_sent')
    ? {id: wish.value as string, text: wish.phase === 'unknown' ? UNKNOWN_TEXT
      : ['Kunne ikke afspilles', refusalReason(wish)].filter(Boolean).join(' · ')} : null;
  const pending = transient && data?.status === 'pending';
  // The heading's line says only why the rows are missing or late (owner, 30 Nov: no »21 numre · Køkkenalrum«).
  const meta = reason || (pending ? QUEUE_PENDING_TEXT : '') || (later ? QUEUE_LATER_TEXT : '');
  const title = text(entity?.attributes.media_title), artist = text(entity?.attributes.media_artist);
  const cover = text(entity?.attributes.entity_picture);
  const showCurrent = !!entity && active && !radio && !!title;
  // Row 1's key: the chosen row's while its track plays (it moved up), else the track's own.
  const held = currentRow.get(entityId);
  const track = playingUri || title;
  const currentKey = held?.uri === track ? held.key : (at >= 0 ? keys[at] : undefined) ?? `now:${track}`;
  if (showCurrent && held?.key !== currentKey) currentRow.set(entityId, {uri: track, key: currentKey});
  // The numbers shown: while rows leave, the ones that stay keep the number they had (frozen), and take their new
  // place's number once the leaving rows are gone.
  const shownKeys = [...(showCurrent ? [currentKey] : []), ...itemKeys];
  const list = shownKeys.join('|');
  const numbers = new Map(itemKeys.map((key, index) => [key, index + 2]));
  const [numbering, setNumbering] = useState<{list: string; keys: string[]; numbers: Map<string, number>;
    frozen: Map<string, number> | null}>(() => ({list, keys: shownKeys, numbers, frozen: null}));
  if (numbering.list !== list) {
    const leaving = numbering.keys.some(key => !shownKeys.includes(key));
    setNumbering({list, keys: shownKeys, numbers, frozen: leaving ? numbering.numbers : numbering.frozen});
  }
  const numberOf = (key: string) => numbering.frozen?.get(key) ?? numbers.get(key) ?? 0;
  // An open menu belongs to this exact occurrence. Discard it when the room, song or queue changes.
  const picked = embedded && menu?.room === entityId && menu.track === track
    ? items.find(item => item.id === menu.id && item.uri === menu.uri) : undefined;
  if (menu && !picked) setMenu(null);
  const favorite = picked ? itemSchema.safeParse({
    kind: 'track', uri: picked.uri, name: picked.title, byline: picked.artist, artwork: picked.artwork ?? null,
  }).data : null;
  const choose = (item: QueueItem) => {
    // Never locked: a tap on another row while one starts is the newer choice (last tap wins).
    const choice = {id: item.id, uri: item.uri, title: item.title, from: playingUri, open: true};
    chosenRow.set(entityId, choice);
    // A track change later than a start's wait is not this tap landing.
    setTimeout(() => {
      const now = chosenRow.get(entityId);
      if (now?.id !== choice.id || now.from !== choice.from) return;
      chosenRow.set(entityId, {...now, open: false});
    }, CHOSEN_LANDS_MS);
    playQueueRow(entityId, item);
  };
  // The stack owns the page transition. Only confirmed changes animate inside the list.
  return (
    <div className={embedded ? 'flex shrink-0 flex-col' : 'flex min-h-0 flex-1 flex-col'}>
      <QueueCard embedded={embedded} className={embedded ? 'shrink-0' : 'flex-1'}
        heading="Kø" meta={meta} busy={loading && isFetching}
        status={loading ? 'loading' : failing ? 'error' : reason ? 'quiet' : 'ready'}
        // Afspiller's way to Find musik (G7 ruling): also when nothing plays here.
        action={embedded ? null : <Button variant="sekundaer" size={44} icon="disc" data-opens="find" onPress={() => {
          push('find');
        }}>Find musik</Button>}>
        {/* One list: row 1 and the queue. A row keeps its element when it moves from the queue into slot 1. */}
        <MotionList onSettled={() => {
          setNumbering(state => (state.frozen ? {...state, frozen: null} : state));
        }}>
          {showCurrent ? (
            <MotionRow key={currentKey} className="-mx-3 px-3">
              <QueueRow index={1} title={title} artist={artist}
                cover={/^(?:\/api\/|https:\/\/)/.test(cover) ? cover : null}
                mark={playing ? 'playing' : 'paused'} data-current="true"
                data-playback={playing ? 'playing' : 'paused'} data-row={currentKey}
                label={`${playing ? 'Spiller nu:' : 'På pause:'} ${[title, artist].filter(Boolean).join(' · ')}` +
                  (other ? '' : ` · ${playing ? 'Sæt på pause' : 'Fortsæt'}`)}
                isDisabled={other}
                onPress={() => {
                  media.playPause(entityId, !playing);
                }} />
            </MotionRow>
          ) : null}
          {items.map((item, index) => {
            const key = itemKeys[index] ?? item.id;
            const busy = starting === item.id;
            const failed = !busy && failedRow?.id === item.id ? failedRow.text : null;
            const number = numberOf(key);
            const copy = [String(number), item.title, item.artist].filter(Boolean).join(' · ');
            // Every row can be chosen (another login's queue is never shown): the bridge reads the queue again at the
            // tap and jumps only when PodConnect offers it then, so a read made a moment too early never locks it.
            const selectable = !other;
            return (
              // A fetched batch must be tappable at its final height immediately. Keep the exit on confirmation.
              <MotionRow enter={false} key={key} className={embedded
                ? '-mx-3 flex items-center gap-4 px-3' : '-mx-3 px-3'}>
                <QueueRow index={number} title={item.title} artist={item.artist} cover={item.artwork ?? null}
                  mark={busy ? 'starting' : null} data-track-id={item.id} data-current="false" data-row={key}
                  data-playback="upcoming" data-busy={busy ? 'true' : undefined}
                  data-failed={failed ? 'true' : undefined} {...(failed ? {note: failed} : {})}
                  // One change per action (owner, 1 Dec): a starting row keeps its words (its mark shows the wish)
                  // and changes once, to »Spiller nu«, when the speaker confirms.
                  label={`${failed ? `${failed}:` : 'Afspil'} ${copy}`}
                  isDisabled={!selectable}
                  {...(embedded && selectable ? {options: {
                    label: 'Flere valg · ' + copy,
                    onPress: () => { setMenu({room: entityId, track, id: item.id, uri: item.uri}); },
                  }} : {})}
                  onPress={() => {
                    if (selectable) choose(item);
                  }} />
              </MotionRow>
            );
          })}
        </MotionList>
        {loading ? [2, 3, 4].map(index => <QueuePlaceholder key={index} index={index} />) : null}
        {!loading && unnamed ? Array.from({length: unnamed}, (_, index) => items.length + 2 + index)
          .map(index => <QueuePlaceholder key={`naming:${String(index)}`} index={index} />) : null}
        {readable && data?.status === 'empty' ? (
          <QueueNote>{embedded && showCurrent ? 'Ingen flere sange i køen.' : 'Ingen sange i køen.'}</QueueNote>
        ) : null}
      </QueueCard>
      {embedded && readable ? (
        <Sheet isOpen={!!picked} title={picked?.title ?? ''} onClose={() => { setMenu(null); }}>
          {picked ? (
            <SheetBody>
              <SheetRow name="Afspil nu" icon="music" detail={picked.artist} onPress={() => {
                setMenu(null);
                choose(picked);
              }} />
              {favorite ? <FavoriteAction item={favorite} label onDone={() => { setMenu(null); }} /> : null}
            </SheetBody>
          ) : null}
        </Sheet>
      ) : null}
    </div>
  );
}

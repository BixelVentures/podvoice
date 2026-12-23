// Kø's rows as one line of time (»Før og nu«, owner, 23 Dec): the songs heard before, the one that plays, what comes.
// A song keeps its row from one part to the next, so when the next song begins nothing in the list moves: only the
// mark does.
import type {QueueItem} from '../../lib/ha/podconnect';

export interface Row {
  key: string;
  part: 'heard' | 'now' | 'next';
  /** The song that plays may have no more than what its speaker says. */
  item: QueueItem;
}

/** A song on its way from one read to the next: the speaker knows its name before the queue has named the row. */
export const songOf = (song: Pick<QueueItem, 'uri' | 'title' | 'artist' | 'artwork'>): QueueItem =>
  ({id: '', order: 1, ...song});

interface Heard {now: QueueItem; list: QueueItem[]; again: QueueItem[]}
const heardIn = new Map<string, Heard>();

/** The songs heard before the one that plays, and those that come again because somebody went back past them.
 * `told` is PodConnect's own list for this very song. Until it is read, the song that ended is put last in the list, or
 * the list is cut where somebody went back to. A PodConnect that does not tell (`known`) has none. */
export function heardOf(room: string, now: QueueItem | null, {known, told, ahead, back}: {known: boolean;
  told: QueueItem[] | null; ahead: boolean; back: boolean}): Pick<Heard, 'list' | 'again'> {
  const last = heardIn.get(room);
  if (!known || !now) {
    heardIn.delete(room);
    return {list: [], again: []};
  }
  let next: Heard = {now, list: last?.list ?? [], again: last?.again ?? []};
  if (told) next = {now, list: told, again: []};
  else if (last && last.now.uri !== now.uri) {
    const soon = last.again.findIndex(item => item.uri === now.uri);
    const place = last.list.findLastIndex(item => item.uri === now.uri);
    if (soon >= 0 && !back) {
      next = {now, list: [...last.list, last.now, ...last.again.slice(0, soon)], again: last.again.slice(soon + 1)};
    } else if (place >= 0 && (back || !ahead)) {
      next = {now, list: last.list.slice(0, place), again: [...last.list.slice(place + 1), last.now, ...last.again]};
    } else next = {now, list: [...last.list, last.now], again: []};
  }
  heardIn.set(room, next);
  return next;
}

interface Keyed {key: string; uri: string}
const keyed = new Map<string, {heard: Keyed[]; now: Keyed | null; next: Keyed[]}>();

/** Each row keeps its key while its song stays, through every part of the list: the row that was pressed is the row
 * that plays, and a new read never makes a row anew. The same song twice is two rows with two keys (K6). */
export function rowKeys(room: string, heard: readonly {uri: string}[], now: string | null,
  next: readonly {uri: string}[], chosen: string | null) {
  const last = keyed.get(room) ?? {heard: [], now: null, next: []};
  const before = [...last.heard, ...(last.now ? [last.now] : []), ...last.next];
  const nowAt = last.now ? last.heard.length : -1;
  const used = new Set<string>();
  const take = (uri: string, place: number): Keyed => {
    let key = before[place]?.key;
    for (let n = 0; !key; n += 1) {
      const fresh = `${uri}#${String(n)}`;
      if (!used.has(fresh) && !before.some(row => row.key === fresh)) key = fresh;
    }
    used.add(key);
    return {key, uri};
  };
  const free = (uri: string) => (row: Keyed) => row.uri === uri && !used.has(row.key);
  // The song that plays: the same as before, the row that was pressed, the first one ahead, or the last one heard.
  let at = -1;
  if (now !== null) {
    if (last.now?.uri === now) at = nowAt;
    else if (chosen) at = before.findIndex(row => row.key === chosen);
    if (at < 0) at = before.findIndex((row, index) => index > nowAt && row.uri === now);
    if (at < 0) at = before.findLastIndex(row => row.uri === now);
  }
  const current = now === null ? null : take(now, at);
  // What was heard was heard before it: the nearest rows above it, newest first.
  let above = at >= 0 ? at : nowAt + 1;
  const past = heard.toReversed().map(({uri}) => {
    const place = before.slice(0, above).findLastIndex(free(uri));
    if (place >= 0) above = place;
    return take(uri, place);
  }).reverse();
  let below = Math.max(at, nowAt) + 1;
  if (at >= 0 && at < nowAt) below = at + 1;
  const coming = next.map(({uri}) => {
    const ahead = before.findIndex((row, index) => index >= below && free(uri)(row));
    if (ahead >= 0) below = ahead + 1;
    return take(uri, ahead >= 0 ? ahead : before.findIndex(free(uri)));
  });
  keyed.set(room, {heard: past, now: current, next: coming});
  return {heard: past.map(row => row.key), now: current?.key ?? null, next: coming.map(row => row.key)};
}

/** The rows as they were drawn, with the mark on the song that plays now: nothing moves while somebody reads. Null when
 * that song is not among them (other music): then there is nothing to keep still. */
export function keepStill(drawn: readonly Row[], fresh: readonly Row[]): Row[] | null {
  const now = fresh.find(row => row.part === 'now');
  const at = drawn.findIndex(row => row.key === now?.key);
  if (at < 0) return null;
  const latest = new Map(fresh.map(row => [row.key, row.item]));
  return drawn.map((row, index) => ({key: row.key, part: index < at ? 'heard' : index === at ? 'now' : 'next',
    item: latest.get(row.key) ?? row.item}));
}

/** The way home: the rows above the song that plays stay as they were drawn until it stands at the top, so the ones
 * that are gone are never seen leaving. */
export function glideAlong(drawn: readonly Row[], fresh: readonly Row[]): Row[] | null {
  const still = keepStill(drawn, fresh);
  if (!still) return null;
  const after = fresh.slice(fresh.findIndex(row => row.part === 'now'));
  const keys = new Set(after.map(row => row.key));
  return [...still.slice(0, still.findIndex(row => row.part === 'now')).filter(row => !keys.has(row.key)), ...after];
}

// Pligter: Hjem and the full screen share a single subscription and write queue for this calendar week.
// A write always names the exact revision it was based on. Only a validated receipt advances the queue.
import type {FaultTrace} from '../diagnostics/cause';
import {commandTrace} from '../diagnostics/cause';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';
import {z} from 'zod';
import {recordFault} from '../diagnostics/faults';
import {failureCode} from './errors';
import {useNow, useRefreshAt, touchClock} from '../hooks/clock';
import {useTogether} from '../query/together';
import {callWs, haKeys, subscribeHa, transport, useLink} from './transport';
import type {Link} from './transport';

// IDs are stable slots. Display names arrive over the authenticated HA subscription.
const label = z.string().regex(/^\p{L}[\p{L} '’-]{0,15}$/u).refine(name => name.trim() === name);
const labels = z.tuple([label, label, label, label])
  .refine(names => new Set(names.map(name => name.toLowerCase())).size === names.length);
type People = z.infer<typeof labels>;
const unnamed: People = ['Barn 1', 'Barn 2', 'Voksen 1', 'Voksen 2'];

const day = z.number().int().min(0).max(6);
const person = z.number().int().min(0).max(unnamed.length - 1);
const fields = z.object({
  who: person,
  what: z.string().trim().min(1).max(50),
  when: z.string().regex(/^(?:I løbet af dagen|Kl\. (?:[01]\d|2[0-3])\.[0-5]\d)$/),
});
const row = fields.extend({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  day,
  done: z.boolean(),
  original: person.optional(),
  previous: person.optional(),
  moved: z.boolean().optional(),
  // A repeating chore's single day: the days of one series belong together from a date and on.
  repeat: z.enum(['weekly', 'daily']).optional(),
  series: z.string().optional(),
});
const snapshot = z.object({
  week: z.iso.date(),
  revision: z.number().int().nonnegative(),
  jobs: z.array(row).max(256).refine(rows => new Set(rows.map(job => job.id)).size === rows.length),
});
const subscription = snapshot.extend({people: labels.optional()});
type Board = z.infer<typeof snapshot>;
type Row = z.infer<typeof row>;
export type Job = Row & {date: string};
type Draft = z.infer<typeof fields>;
const daysSchema = z.array(day).min(1).max(7).refine(values => new Set(values).size === values.length);
const edits = fields.extend({done: z.boolean(), day}).partial().strict();
type Edit = z.infer<typeof edits>;
export type Repeat = NonNullable<Row['repeat']>;
interface Future {repeat?: 'future'}
type Change = ({op: 'add'; days: number[]; repeat?: Repeat} & Draft) |
  ({op: 'update'; taskId: string; changes: Edit} & Future) | ({op: 'delete'; taskId: string} & Future);

const suggestions = z.object({used: z.array(z.string()), hidden: z.array(z.string())});
type Suggestions = z.infer<typeof suggestions>;

const formatTime = (value: string) => value ? 'Kl. ' + value.replace(':', '.') : 'I løbet af dagen';
const readTime = (value: string) => value.startsWith('Kl. ') ? value.slice(4).replace('.', ':') : '';
const pad = (n: number) => String(n).padStart(2, '0');

// Calendar arithmetic in local time: a Sunday is not necessarily 24 hours long.
export function taskDates(now: Date): string[] {
  const monday = now.getDate() - (now.getDay() + 6) % 7;
  return Array.from({length: 7}, (_, d) => {
    const date = new Date(now.getFullYear(), now.getMonth(), monday + d, 12);
    return [String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  });
}

const key = (week: string) => ['ha', 'tasks', week] as const;
const conflict = 'Pligterne er ændret. Tjek listen igen.';
const unknown = 'Ikke bekræftet. Tjek listen, før du prøver igen.';
const offline = 'Ikke sendt. Tjek forbindelsen.';
const unavailable = 'Kunne ikke hente pligterne. Prøv igen.';
const invalid = 'Tjek opgaven, tidspunktet og de valgte dage.';
const unsaved = 'Listen er ikke ændret. Prøv igen.';
const waitMs = 10_000;

const everyday = ['Skrald', 'Opvask', 'Støvsug', 'Dæk bord', 'Vasketøj', 'Ryd op'];
const places = everyday.length;
export const sameChore = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// The family's own most used chores first, then everyday ones. A removed name never comes back, and what it leaves
// is only ever filled by another of the family's own: a removed everyday chore does not bring in the next one.
function offered({used, hidden}: Suggestions): string[] {
  const listed = (name: string) => !hidden.some(item => sameChore(item, name));
  const own = used.filter(listed).slice(0, places);
  const start = [...used, ...everyday.filter(name => !used.some(item => sameChore(item, name)))].slice(0, places);
  return [...own, ...start.filter(name => listed(name) && !own.includes(name))].slice(0, places);
}

// What a press added keeps its handle for as long as the page lives: first the row shown at once, then HA's own id.
const added = new Map<string, string>();
let serial = 0;
interface View {
  people: People;
  rows: Row[];
  pending: boolean;
  ready: boolean;
  loading: boolean;
  error: string;
  /** Null until HA has told what the family uses and has removed. */
  suggestions: Suggestions | null;
}

function matches(job: Job, current: Row | undefined) {
  return current?.day === job.day && current.what === job.what && current.who === job.who &&
    current.done === job.done && readTime(current.when) === job.when &&
    current.previous === job.previous && current.original === job.original && current.moved === job.moved;
}

// What a person sees of a chore; the days it has moved are HA's own notes.
const stands = ['day', 'who', 'what', 'when', 'done', 'repeat'] as const;

function session(client: QueryClient, week: string, generation: number) {
  const queryKey = key(week);
  let confirmed: Board | undefined;
  let pushed: Board | undefined;
  const last = client.getQueryData<View>(queryKey);
  let people = last?.people ?? unnamed;
  let rows = last?.rows ?? [];
  let ready = false;
  let error = '';
  let known = last?.suggestions ?? null;
  // Removals and returns on their way, in the order they were asked for.
  const wishes: {name: string; hide: boolean}[] = [];
  let closed = false;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // `seen`: the chore as it stood when it was pressed.
  const queue: {change: Change; ids: string[]; at: number; seen: Row | undefined}[] = [];
  const live = () => transport.connected() && client.getQueryData<Link>(haKeys.link)?.generation === generation;
  function show() {
    client.setQueryData<View>(queryKey, {
      people, rows, pending: !!queue.length, ready, loading: !ready && !error, error,
      suggestions: known && {
        used: known.used,
        hidden: wishes.reduce((names, {name, hide}) =>
          [...names.filter(item => !sameChore(item, name)), ...hide ? [name] : []], known.hidden),
      },
    });
  }

  // Read the family's suggestions, or take one off the list (or back on it). It never touches the board itself.
  async function suggest(name?: string, hide = true) {
    const wish = {name: name ?? '', hide};
    if (name !== undefined) {
      if (!live() || !known) {
        error = offline;
        show();
        return;
      }
      wishes.push(wish);
      error = '';
      show();
    }
    const result = await callWs({type: 'podvoice/tasks_suggestions', week,
      ...(name === undefined ? {} : {[hide ? 'hide' : 'show']: name})}, suggestions);
    if (closed) return;
    if (name !== undefined) wishes.splice(wishes.indexOf(wish), 1);
    if (result.ok) known = result.value;
    else if (name !== undefined) error = result.outcome === 'not_sent' ? offline : unsaved;
    show();
  }

  // Only the first queued write can have left the panel. Losing its receipt also discards later taps.
  function discard(code: string, trace?: FaultTrace) {
    queue.forEach((item, i) => {
      if (trace && i === 0) recordFault('task_write', code, Date.now() - item.at, undefined, trace);
      else recordFault('task_write', i === 0 ? code : 'not_sent', Date.now() - item.at);
    });
    queue.length = 0;
  }

  // Resubscribe for a fresh read, never to send the lost action again.
  function read(notice = '', code = 'unconfirmed', trace?: FaultTrace) {
    stop?.();
    clearTimeout(timer);
    ready = false;
    error = notice;
    discard(code, trace);
    if (pushed) confirmed = pushed;
    rows = confirmed?.jobs ?? rows;
    show();
    // A subscription is one read, regardless of pushes, subscribers or retries. Also report a newly broken feed.
    const at = Date.now();
    let waiting = true;
    const failed = (cause: string) => {
      if (waiting || ready) {
        const trace: FaultTrace = cause === 'unreadable' ? {stage: 'read_reply', cause: 'validation'}
          : {stage: 'read', cause: cause === 'timeout' ? 'timeout' : 'service'};
        recordFault('task_read', cause, waiting ? Date.now() - at : 0, undefined, trace);
      }
      waiting = false;
      error = notice || unavailable;
      ready = false;
      show();
    };
    if (!live()) return;
    timer = setTimeout(() => { failed('timeout'); }, waitMs);
    stop = subscribeHa({type: 'podvoice/tasks_subscribe', week}, message => {
      if (!live()) return;
      const parsed = subscription.safeParse(message);
      if (!parsed.success || parsed.data.week !== week) {
        if (!queue.length) failed('unreadable');
        return;
      }
      const next = parsed.data;
      if (pushed && pushed.revision > next.revision) return;
      pushed = next;
      people = next.people ?? unnamed;
      // HA may broadcast our own edit before answering. Keep later taps visible in the meantime.
      if (queue.length) {
        show();
        return;
      }
      clearTimeout(timer);
      if (waiting) recordFault('task_read', 'ok', Date.now() - at);
      waiting = false;
      confirmed = next;
      rows = next.jobs;
      ready = true;
      if (error === unavailable) error = '';
      show();
    }, () => { failed('unavailable'); });
  }

  // Another screen changed the board first, so HA did nothing with the first press and has not seen the rest. A press
  // on a chore that still stands as it was pressed counts on the new board; one on a changed or removed chore is
  // dropped and said, unless the other screen did the very same. A chore to add, and a repeating one, is asked for
  // again on the board they can see.
  function rebase(): boolean {
    if (!confirmed || !pushed || pushed.revision <= confirmed.revision ||
      queue.some(({change}) => change.op === 'add' || change.repeat)) return false;
    let next = pushed.jobs;
    const kept = queue.filter(({change, seen, at}) => {
      if (change.op === 'add') return false;
      const now = next.find(item => item.id === change.taskId);
      if (change.op === 'delete' ? !now
        : now && (Object.keys(change.changes) as (keyof Edit)[]).every(field => now[field] === change.changes[field])) {
        recordFault('task_write', 'ok', Date.now() - at);
        return false;
      }
      if (!now || !seen || !stands.every(field => now[field] === seen[field])) {
        recordFault('task_write', 'conflict', Date.now() - at);
        error = conflict;
        return false;
      }
      next = change.op === 'delete' ? next.filter(item => item !== now)
        : next.map(item => item === now ? {...item, ...change.changes} as Row : item);
      return true;
    });
    queue.splice(0, queue.length, ...kept);
    confirmed = pushed;
    rows = next;
    show();
    if (queue.length) void send();
    return true;
  }

  async function send() {
    const current = queue[0];
    if (!current || !confirmed) return;
    if (!live() || taskDates(new Date())[0] !== week) {
      read(offline, 'not_sent');
      return;
    }
    const revision = confirmed.revision;
    timer = setTimeout(() => { read(unknown, 'timeout', {stage: 'command_send', cause: 'timeout'}); }, waitMs);
    const result = await callWs({type: 'podvoice/tasks_change', week, revision, ...current.change}, snapshot);
    if (queue[0] !== current) return;
    clearTimeout(timer);
    if (!result.ok) {
      const code = failureCode(result);
      if (code === 'conflict' && rebase()) return;
      read(result.outcome === 'unknown' ? unknown : result.outcome === 'not_sent' ? offline :
        code === 'conflict' ? conflict : 'Ændringen blev afvist. Tjek listen igen.', code, commandTrace(result));
      return;
    }
    const next = result.value;
    if (next.week !== week || next.revision !== revision + 1) {
      read(unknown);
      return;
    }
    if (current.change.op !== 'add') {
      const change = current.change;
      const updated = next.jobs.find(job => job.id === change.taskId);
      const accepted = change.op === 'delete' ? !updated :
        updated && (Object.keys(change.changes) as (keyof Edit)[]).every(field =>
          updated[field] === change.changes[field]);
      if (!accepted) {
        read(unknown);
        return;
      }
    } else {
      // One new id per day, in request order. A repeating chore stands before the week's own.
      const before = new Set(confirmed.jobs.map(job => job.id));
      const created = next.jobs.filter(job => !before.has(job.id));
      if (created.length !== current.ids.length) {
        read(unknown);
        return;
      }
      for (const [index, id] of current.ids.entries()) {
        const job = created[index];
        const shown = rows.find(item => item.id === id);
        const {what, who, when, repeat} = current.change;
        if (!job || (shown && job.day !== shown.day) || job.what !== what || job.who !== who || job.when !== when ||
          job.repeat !== repeat || job.done) {
          read(unknown);
          return;
        }
        added.set(id, job.id);
        rows = rows.map(item => item.id === id ? {...item, ...(job.series ? {series: job.series} : {}), id: job.id}
          : item);
        for (const {change} of queue) {
          if (change.op !== 'add' && change.taskId === id) change.taskId = job.id;
        }
      }
    }
    recordFault('task_write', 'ok', Date.now() - current.at);
    queue.shift();
    confirmed = next;
    if (pushed && pushed.revision > next.revision) {
      if (queue.length) {
        if (!rebase()) read(conflict, 'conflict');
        return;
      }
      confirmed = pushed;
    }
    pushed = confirmed;
    if (!queue.length) rows = confirmed.jobs;
    show();
    if (queue.length) void send();
  }

  // A series has the same chore on later days too. An edit or a removal from now on takes those with it.
  const reaches = (change: Exclude<Change, {op: 'add'}>) => {
    const from = rows.find(item => item.id === change.taskId);
    return (item: Row) => item.id === change.taskId ||
      (!!change.repeat && !!from?.series && item.series === from.series && item.day >= from.day);
  };

  function enqueue(change: Change, job?: Job) {
    const dates = taskDates(new Date());
    if (!live() || !ready) {
      recordFault('task_write', 'not_sent');
      error = offline;
    } else if (dates[0] !== week || (job &&
      (job.date !== dates[job.day] || !matches(job, rows.find(item => item.id === job.id))))) {
      recordFault('task_write', 'conflict');
      error = conflict;
    } else if (job?.done && change.op === 'update' && Object.keys(change.changes).some(field => field !== 'done')) {
      recordFault('task_write', 'policy');
      error = 'Fjern fluebenet, før du ændrer pligten.';
    } else {
      const ids: string[] = [];
      const seen = change.op === 'add' ? undefined : rows.find(item => item.id === change.taskId);
      if (change.op === 'add') {
        const [first = 0] = change.days;
        const days = change.repeat === 'daily'
          ? Array.from({length: 7 - first}, (_, i) => first + i) : change.days;
        if (rows.length + days.length > 256) {
          recordFault('task_write', 'policy');
          error = 'Der er ikke plads til flere pligter i denne uge.';
          show();
          return;
        }
        const {what, when, who, repeat} = change;
        const series = 'pending-series-' + String(++serial);
        const additions = days.map(day => {
          const id = 'pending-' + String(++serial);
          ids.push(id);
          return {what, when, who, id, day, done: false, ...(repeat ? {repeat, series} : {})};
        });
        // Where HA will put them, so nothing moves when the answer is here.
        const at = repeat ? rows.findLastIndex(item => item.repeat) + 1 : rows.length;
        rows = [...rows.slice(0, at), ...additions, ...rows.slice(at)];
      } else if (change.op === 'delete') {
        const goes = reaches(change);
        rows = rows.filter(item => !goes(item));
      } else {
        const changes = reaches(change);
        rows = rows.map(item => changes(item) ? {...item, ...change.changes} as Row : item);
      }
      queue.push({change, ids, at: Date.now(), seen});
      error = '';
      if (queue.length === 1) void send();
    }
    show();
  }

  read(last?.error === unknown ? unknown : '');
  void suggest();
  return {
    week, generation, readers: 0,
    refresh() { if (!queue.length) read(); },
    suggest,
    /** The handle of what was added, or nothing when it could not be. */
    create(draft: Draft, days: number[], repeat?: Repeat): string | undefined {
      const parsed = fields.safeParse({...draft, when: formatTime(draft.when)});
      if (parsed.success && daysSchema.safeParse(days).success) {
        const last = queue.at(-1);
        enqueue({op: 'add', ...parsed.data, days: [...days], ...(repeat ? {repeat} : {})});
        const item = queue.at(-1);
        return item === last ? undefined : item?.ids[0];
      }
      error = invalid;
      show();
      return undefined;
    },
    /** Take back what a press just added, with every coming day when it repeats. */
    undo(handle: string) {
      const id = added.get(handle) ?? handle;
      const item = rows.find(row => row.id === id);
      if (item) enqueue({op: 'delete', taskId: id, ...(item.repeat ? {repeat: 'future' as const} : {})});
    },
    update(job: Job, changes: Edit, future = false) {
      const patch = {...changes};
      if (patch.when !== undefined) patch.when = formatTime(patch.when);
      const parsed = edits.safeParse(patch);
      if (parsed.success && Object.keys(parsed.data).length &&
        !Object.values(parsed.data).includes(undefined)) {
        enqueue({op: 'update', taskId: job.id, changes: parsed.data, ...(future ? {repeat: 'future' as const} : {})},
          job);
      } else {
        error = invalid;
        show();
      }
    },
    remove(job: Job, future = false) {
      enqueue({op: 'delete', taskId: job.id, ...(future ? {repeat: 'future' as const} : {})}, job);
    },
    close() {
      closed = true;
      wishes.length = 0;
      stop?.();
      clearTimeout(timer);
      ready = false;
      if (queue.length) {
        discard('unknown');
        rows = pushed?.jobs ?? [];
        error = unknown;
      }
      show();
    },
  };
}

const sessions = new WeakMap<QueryClient, ReturnType<typeof session>>();

export function useTasks() {
  const client = useQueryClient();
  const {connected, generation} = useLink();
  const clock = useNow();
  const now = new Date(clock);
  const today = (now.getDay() + 6) % 7;
  const dates = taskDates(now);
  const monday = dates[0] ?? '';
  useRefreshAt(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime());
  useEffect(() => { touchClock(); }, []);
  useEffect(() => {
    if (!connected) return;
    let board = sessions.get(client);
    if (board?.week !== monday || board.generation !== generation) {
      board?.close();
      board = session(client, monday, generation);
      sessions.set(client, board);
    }
    const shared = board;
    shared.readers++;
    return () => {
      if (--shared.readers === 0 && sessions.get(client) === shared) {
        sessions.delete(client);
        shared.close();
      }
    };
  }, [client, monday, generation, connected]);
  const read = useQuery<View>({
    queryKey: key(monday),
    enabled: false,
    gcTime: 60_000,
    queryFn: () => Promise.reject(new Error('pushed')),
  });
  const {data} = useTogether(read, !connected || read.data?.loading === false);
  const week = Array.from({length: 7}, () => [] as Job[]);
  for (const job of data?.rows ?? []) {
    const date = dates[job.day];
    if (date) week[job.day]?.push({...job, date, when: readTime(job.when)});
  }

  function active() {
    const board = sessions.get(client);
    return board?.week === monday && board.generation === generation ? board : undefined;
  }
  return {
    people: data?.people ?? unnamed, week, dates, today, connected, ready: connected && !!data?.ready,
    loading: connected && (data?.loading ?? true), pending: !!data?.pending,
    error: data?.error || (connected ? '' : 'Ingen forbindelse til Home Assistant.'),
    /** The names to offer for a new chore; nothing until HA has told which the family removed. */
    offers: data?.suggestions ? offered(data.suggestions) : [],
    hidden: data?.suggestions?.hidden ?? [],
    /** Whether what was added is on the board, and whether HA has confirmed it. */
    state(handle: string | undefined) {
      if (!handle) return null;
      const id = added.get(handle);
      if (!data?.rows.some(item => item.id === (id ?? handle))) return null;
      return id ? 'saved' : 'saving';
    },
    create(draft: Draft, days: number[], repeat?: Repeat) { return active()?.create(draft, days, repeat); },
    undo(handle: string) { active()?.undo(handle); },
    update(job: Job, changes: Edit, future = false) { active()?.update(job, changes, future); },
    remove(job: Job, future = false) { active()?.remove(job, future); },
    refreshOffers() { void active()?.suggest(); },
    hideOffer(name: string) { void active()?.suggest(name); },
    showOffer(name: string) { void active()?.suggest(name, false); },
    refresh() { active()?.refresh(); },
  };
}

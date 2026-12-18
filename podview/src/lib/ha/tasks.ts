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
type Change = ({op: 'add'; days: number[]} & Draft) |
  {op: 'update'; taskId: string; changes: Edit} | {op: 'delete'; taskId: string};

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
const unknown = 'Ændringen er ikke bekræftet. Tjek listen, før du prøver igen.';
const offline = 'Ikke sendt. Tjek forbindelsen.';
const unavailable = 'Kunne ikke hente pligterne. Prøv igen.';
const invalid = 'Tjek opgaven, tidspunktet og de valgte dage.';
const waitMs = 10_000;
interface View {
  people: People;
  rows: Row[];
  pending: boolean;
  ready: boolean;
  loading: boolean;
  error: string;
}

function matches(job: Job, current: Row | undefined) {
  return current?.day === job.day && current.what === job.what && current.who === job.who &&
    current.done === job.done && readTime(current.when) === job.when &&
    current.previous === job.previous && current.original === job.original && current.moved === job.moved;
}

function session(client: QueryClient, week: string, generation: number) {
  const queryKey = key(week);
  let confirmed: Board | undefined;
  let pushed: Board | undefined;
  const last = client.getQueryData<View>(queryKey);
  let people = last?.people ?? unnamed;
  let rows = last?.rows ?? [];
  let ready = false;
  let error = '';
  let serial = 0;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const queue: {change: Change; ids: string[]; at: number}[] = [];
  const live = () => transport.connected() && client.getQueryData<Link>(haKeys.link)?.generation === generation;
  function show() {
    client.setQueryData<View>(queryKey, {
      people, rows, pending: !!queue.length, ready, loading: !ready && !error, error,
    });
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
      read(result.outcome === 'unknown' ? unknown : result.outcome === 'not_sent' ? offline :
        'Ændringen blev afvist. Tjek listen igen.', failureCode(result), commandTrace(result));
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
      // The server appends one new id per selected day, in request order.
      const created = next.jobs.slice(confirmed.jobs.length);
      if (created.length !== current.ids.length) {
        read(unknown);
        return;
      }
      for (const [index, id] of current.ids.entries()) {
        const job = created[index];
        if (!job || job.day !== current.change.days[index] || job.what !== current.change.what ||
          job.who !== current.change.who || job.when !== current.change.when || job.done) {
          read(unknown);
          return;
        }
        rows = rows.map(item => item.id === id ? {...item, id: job.id} : item);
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
        read(conflict, 'conflict');
        return;
      }
      confirmed = pushed;
    }
    pushed = confirmed;
    if (!queue.length) rows = confirmed.jobs;
    show();
    if (queue.length) void send();
  }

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
      if (change.op === 'add') {
        if (rows.length + change.days.length > 256) {
          recordFault('task_write', 'policy');
          error = 'Der er ikke plads til flere pligter i denne uge.';
          show();
          return;
        }
        const {what, when, who} = change;
        const additions = change.days.map(day => {
          const id = 'pending-' + String(++serial);
          ids.push(id);
          return {what, when, who, id, day, done: false};
        });
        rows = [...rows, ...additions];
      } else if (change.op === 'delete') {
        rows = rows.filter(item => item.id !== change.taskId);
      } else {
        rows = rows.map(item => item.id === change.taskId ? {...item, ...change.changes} as Row : item);
      }
      queue.push({change, ids, at: Date.now()});
      error = '';
      if (queue.length === 1) void send();
    }
    show();
  }

  read(last?.error === unknown ? unknown : '');
  return {
    week, generation, readers: 0,
    refresh() { if (!queue.length) read(); },
    create(draft: Draft, days: number[]) {
      const parsed = fields.safeParse({...draft, when: formatTime(draft.when)});
      if (parsed.success && daysSchema.safeParse(days).success) {
        enqueue({op: 'add', ...parsed.data, days: [...days]});
      } else {
        error = invalid;
        show();
      }
    },
    update(job: Job, changes: Edit) {
      const patch = {...changes};
      if (patch.when !== undefined) patch.when = formatTime(patch.when);
      const parsed = edits.safeParse(patch);
      if (parsed.success && Object.keys(parsed.data).length &&
        !Object.values(parsed.data).includes(undefined)) {
        enqueue({op: 'update', taskId: job.id, changes: parsed.data}, job);
      } else {
        error = invalid;
        show();
      }
    },
    remove(job: Job) { enqueue({op: 'delete', taskId: job.id}, job); },
    close() {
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
  const {data} = useQuery<View>({
    queryKey: key(monday),
    enabled: false,
    gcTime: 60_000,
    queryFn: () => Promise.reject(new Error('pushed')),
  });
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
    create(draft: Draft, days: number[]) { active()?.create(draft, days); },
    update(job: Job, changes: Edit) { active()?.update(job, changes); },
    remove(job: Job) { active()?.remove(job); },
    refresh() { active()?.refresh(); },
  };
}

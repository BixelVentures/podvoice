import {act, renderHook, waitFor} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {recordFault} from '../diagnostics/faults';
import {Providers} from '../../app/Providers';
import {touchClock} from '../hooks/clock';
import {createFakeHass} from './ha-fixture';
import {taskDates, useTasks} from './tasks';
import {transport} from './transport';

vi.mock('../diagnostics/faults', () => ({recordFault: vi.fn()}));

const subscribe = 'podvoice/tasks_subscribe';
const change = 'podvoice/tasks_change';
const task = {id: 'a'.repeat(32), who: 1, what: 'Dæk bord', day: 0, when: 'Kl. 17.15', done: false};

function first(board: ReturnType<typeof useTasks>, day = 0) {
  const found = board.week[day]?.[0];
  if (!found) throw new Error('Expected a task');
  return found;
}

async function setup(board: () => {revision: number; jobs: object[]} = () => ({revision: 3, jobs: [task]})) {
  touchClock();
  const fake = createFakeHass({onChange: transport.setHass});
  transport.setHass(fake.hass);
  const read = vi.fn((message: Record<string, unknown>) => ({week: message.week, ...board()}));
  fake.subscribers.set(subscribe, read);
  const hook = renderHook(() => useTasks(), {wrapper: Providers});
  await waitFor(() => { expect(hook.result.current.ready).toBe(true); });
  const writes = () => fake.ws.filter(item => item.type === change);
  return {fake, read, writes, ...hook};
}

describe('household tasks', () => {
  it('counts the initial board once, a malformed write once and its resync without task text', async () => {
    vi.mocked(recordFault).mockClear();
    const {fake, result} = await setup();
    act(() => { fake.pushAll(subscribe); });
    fake.commands.set(change, () => ({invalid: true}));
    act(() => { result.current.create({what: 'Private', who: 0, when: '08:10'}, [0]); });
    await waitFor(() => { expect(result.current.error).toMatch(/ikke bekræftet/i); });
    expect(vi.mocked(recordFault).mock.calls).toEqual([
      ['task_read', 'ok', expect.any(Number)],
      ['task_write', 'unreadable', expect.any(Number), undefined, {stage: 'command_reply', cause: 'validation'}],
      ['task_read', 'ok', expect.any(Number)],
    ]);
  });

  it('uses calendar days from the actual Monday across the year boundary and daylight saving', () => {
    expect(taskDates(new Date(2027, 0, 3, 23, 59))).toEqual([
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
    ]);
    expect(taskDates(new Date(2027, 2, 29, 0, 1))[0]).toBe('2027-03-29');
  });

  it('takes names from the private subscription, even without a new task revision', async () => {
    const {fake, result, writes} = await setup();
    expect(result.current.people).toEqual(['Barn 1', 'Barn 2', 'Voksen 1', 'Voksen 2']);
    const people = ['Alma', 'Oscar', 'Ida', 'Emil'];
    fake.subscribers.set(subscribe, msg => ({week: msg.week, revision: 3, jobs: [task], people}));
    act(() => { fake.pushAll(subscribe); });
    expect(result.current.people).toEqual(people);
    expect(first(result.current).who).toBe(1);
    fake.subscribers.set(subscribe, msg => ({week: msg.week, revision: 3, jobs: [task], people: ['only one']}));
    act(() => { fake.pushAll(subscribe); });
    expect(result.current.people).toEqual(people);
    expect(result.current.ready).toBe(false);
    expect(writes()).toHaveLength(0);
  });

  it('shares the remote board and never overwrites an edit from another screen with a stale tap', async () => {
    const {fake, read, result, writes} = await setup();
    const other = renderHook(() => useTasks(), {wrapper: Providers});
    const before = first(result.current);
    expect(before.when).toBe('17:15');
    expect(before.date).toBe(result.current.dates[0]);
    expect(fake.ws.filter(item => item.type === subscribe)).toHaveLength(1);
    read.mockImplementation(message => ({week: message.week, revision: 4, jobs: [{...task, who: 3}]}));
    act(() => { fake.pushAll(subscribe); });
    expect(first(other.result.current).who).toBe(3);
    act(() => { result.current.remove(before); });
    expect(writes()).toHaveLength(0);
    expect(result.current.error).toBeTruthy();
  });

  it('says the list changed when another screen came first, shows its change and never sends again', async () => {
    const {fake, read, result, writes} = await setup();
    fake.commands.set(change, () => { throw Object.assign(new Error('Tasks changed'), {code: 'conflict'}); });
    read.mockImplementation(message => ({week: message.week, revision: 4, jobs: [{...task, who: 3}]}));
    act(() => { result.current.update(first(result.current), {done: true}); });
    await waitFor(() => { expect(result.current.error).toBe('Pligterne er ændret. Tjek listen igen.'); });
    expect(first(result.current)).toMatchObject({who: 3, done: false});
    expect(writes()).toHaveLength(1);
  });

  it('says nothing when another screen has already made the same change', async () => {
    const {fake, result, writes} = await setup();
    const elsewhere = (jobs: object[], revision: number) => {
      fake.subscribers.set(subscribe, msg => ({week: msg.week, revision, jobs}));
      fake.commands.set(change, () => {
        fake.pushAll(subscribe);
        throw Object.assign(new Error('Changed'), {code: 'conflict'});
      });
    };
    elsewhere([{...task, done: true}], 4);
    act(() => { result.current.update(first(result.current), {done: true}); });
    await waitFor(() => { expect(result.current.pending).toBe(false); });
    expect(first(result.current).done).toBe(true);
    expect(result.current.error).toBe('');
    elsewhere([], 5);
    act(() => { result.current.remove(first(result.current)); });
    await waitFor(() => { expect(result.current.pending).toBe(false); });
    expect(result.current.week[0]).toHaveLength(0);
    expect(result.current.error).toBe('');
    expect(writes()).toHaveLength(2);
  });

  it('keeps every tick on a chore nobody else touched when another screen changes the board in between', async () => {
    const chores = ['a', 'b', 'c', 'd'].map((letter, n) => ({...task, id: letter.repeat(32), what: `Pligt ${String(n)}`}));
    let board = {revision: 3, jobs: chores};
    const {fake, result, writes} = await setup(() => board);
    // The first tick is saved. Then a phone gives the third chore to another, just before the next tick arrives.
    fake.commands.set(change, message => {
      if (message.revision !== board.revision) throw Object.assign(new Error('Changed'), {code: 'conflict'});
      board = {revision: board.revision + 1, jobs: board.jobs.map(job => job.id === message.taskId
        ? {...job, ...message.changes as object} : job)};
      const reply = {week: message.week, ...board};
      if (board.revision === 4) {
        board = {revision: 5, jobs: board.jobs.map(job => job.what === 'Pligt 2' ? {...job, who: 3} : job)};
        fake.pushAll(subscribe);
      }
      return reply;
    });
    act(() => {
      for (const job of result.current.week[0] ?? []) result.current.update(job, {done: true});
    });
    await waitFor(() => { expect(result.current.pending).toBe(false); });
    expect(board.jobs.map(job => job.done)).toEqual([true, true, false, true]);
    expect(result.current.week[0]?.map(job => job.done)).toEqual([true, true, false, true]);
    // Only the chore that changed is said, and its tick was never sent.
    expect(result.current.error).toBe('Pligterne er ændret. Tjek listen igen.');
    expect(writes().map(item => item.taskId)).not.toContain('c'.repeat(32));
  });

  it('sends a tick refused as a conflict once more on the new board, and says nothing when its chore is the same',
    async () => {
      const other = {...task, id: 'b'.repeat(32), what: 'Pak taske'};
      let board = {revision: 3, jobs: [task, other]};
      const {fake, result, writes} = await setup(() => board);
      fake.commands.set(change, message => {
        if (message.revision === 3) {
          board = {revision: 4, jobs: [task]};
          fake.pushAll(subscribe);
          throw Object.assign(new Error('Changed'), {code: 'conflict'});
        }
        board = {revision: 5, jobs: [{...task, done: true}]};
        return {week: message.week, ...board};
      });
      act(() => { result.current.update(first(result.current), {done: true}); });
      await waitFor(() => { expect(result.current.pending).toBe(false); });
      expect(result.current.week[0]).toMatchObject([{id: task.id, done: true}]);
      expect(result.current.error).toBe('');
      expect(writes().map(item => item.revision)).toEqual([3, 4]);
    });

  it('queues rapid taps, displaying the latest choice until both revisions are acknowledged', async () => {
    const {fake, result, writes} = await setup();
    fake.commands.set(change, message => ({
      week: message.week, revision: Number(message.revision) + 1, jobs: [{...task, done: message.revision === 3}],
    }));
    act(() => { result.current.update(first(result.current), {done: true}); });
    expect(first(result.current).done).toBe(true);
    act(() => { result.current.update(first(result.current), {done: false}); });
    expect(first(result.current).done).toBe(false);
    expect(writes()).toHaveLength(1);
    await waitFor(() => { expect(result.current.pending).toBe(false); });
    expect(writes()).toMatchObject([
      {revision: 3, op: 'update', taskId: task.id, changes: {done: true}},
      {revision: 4, op: 'update', taskId: task.id, changes: {done: false}},
    ]);
    expect(result.current.error).toBe('');
  });

  it('adds on the selected days and resolves a queued action on a newly assigned id', async () => {
    const {fake, result, writes} = await setup();
    const thursday = {...task, day: 3, id: 'b'.repeat(32), when: 'I løbet af dagen'};
    const friday = {...thursday, day: 4, id: 'c'.repeat(32)};
    fake.commands.set(change, message => ({
      week: message.week, revision: Number(message.revision) + 1,
      jobs: message.op === 'add' ? [task, thursday, friday] : [task, thursday],
    }));
    act(() => { result.current.create({who: 1, what: task.what, when: ''}, [3, 4]); });
    const row = first(result.current, 4);
    expect(row.when).toBe('');
    act(() => { result.current.remove(row); });
    await waitFor(() => { expect(result.current.pending).toBe(false); });
    expect(writes()).toMatchObject([
      {op: 'add', days: [3, 4], who: 1, when: 'I løbet af dagen'},
      {op: 'delete', taskId: friday.id, revision: 4},
    ]);
    expect(result.current.week[4]).toEqual([]);
    expect(first(result.current, 3).id).toBe(thursday.id);
  });

  it('re-reads without replay after an unreadable receipt, a reconnect or an offline tap', async () => {
    const {fake, result, writes} = await setup();
    fake.commands.set(change, () => ({invalid: true}));
    act(() => { result.current.create({what: 'Pak taske', who: 0, when: '08:10'}, [0]); });
    await waitFor(() => { expect(result.current.error).toMatch(/ikke bekræftet/i); });
    expect(result.current.week[0]).toHaveLength(1);
    expect(writes()[0]?.when).toBe('Kl. 08.10');
    act(() => { fake.setConnected(false); });
    act(() => { result.current.remove(first(result.current)); });
    act(() => { fake.setConnected(true); });
    await waitFor(() => { expect(result.current.ready).toBe(true); });
    expect(writes()).toHaveLength(1);
  });

  it('retains an unknown outcome across a dropped connection and ignores its late reply', async () => {
    const {fake, result, writes} = await setup();
    let answer!: (value: unknown) => void;
    fake.commands.set(change, () => new Promise(resolve => { answer = resolve; }));
    act(() => { result.current.update(first(result.current), {done: true}); });
    act(() => { result.current.update(first(result.current), {done: false}); });
    act(() => { fake.setConnected(false); });
    expect(result.current.ready).toBe(false);
    act(() => { fake.setConnected(true); });
    await waitFor(() => { expect(result.current.ready).toBe(true); });
    await act(async () => {
      answer({week: result.current.dates[0], revision: 4, jobs: [{...task, done: true}]});
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(first(result.current).done).toBe(false);
    expect(result.current.error).toMatch(/ikke bekræftet/i);
    expect(result.current.pending).toBe(false);
    expect(writes()).toHaveLength(1);
  });

  it('keeps the newest remote revision if an older confirmation arrives after it', async () => {
    const {fake, result, read, writes} = await setup();
    fake.commands.set(change, message => {
      read.mockImplementation(m => ({week: m.week, revision: 5, jobs: [{...task, who: 3}]}));
      fake.pushAll(subscribe);
      return {week: message.week, revision: 4, jobs: [{...task, done: true}]};
    });
    act(() => { result.current.update(first(result.current), {done: true}); });
    await waitFor(() => { expect(result.current.pending).toBe(false); });
    expect(first(result.current)).toMatchObject({done: false, who: 3});
    expect(writes()).toHaveLength(1);
  });

  it('requires confirmation of the intended change, not just an incremented revision', async () => {
    const {fake, result, writes} = await setup();
    fake.commands.set(change, message => ({week: message.week, revision: 4, jobs: [task]}));
    act(() => { result.current.remove(first(result.current)); });
    await waitFor(() => { expect(result.current.pending).toBe(false); });
    expect(result.current.error).toMatch(/ikke bekræftet/i);
    expect(result.current.week[0]).toHaveLength(1);
    expect(writes()).toHaveLength(1);
  });

  it('rejects a stale assignment history, a mismatched date and changes to completed entries', async () => {
    const {fake, result, writes} = await setup();
    const before = first(result.current);
    act(() => { result.current.remove({...before, date: '2000-01-01'}); });
    act(() => { result.current.update({...before, previous: 3}, {who: 0}); });
    expect(writes()).toHaveLength(0);
    fake.subscribers.set(subscribe, message => ({week: message.week, revision: 4, jobs: [{...task, done: true}]}));
    act(() => { fake.pushAll(subscribe); });
    act(() => { result.current.update(first(result.current), {who: 0}); });
    expect(writes()).toHaveLength(0);
    expect(result.current.error).toBeTruthy();
  });

  it('unsubscribes on disconnect, ignores old pushes and does not send a held offline action', async () => {
    const {fake, result, writes} = await setup();
    const old = Array.from(fake.subscriptions.values()).find(entry => entry.message.type === subscribe);
    const before = first(result.current);
    act(() => { fake.setConnected(false); });
    await waitFor(() => {
      expect(Array.from(fake.subscriptions.values()).some(entry => entry.message.type === subscribe)).toBe(false);
    });
    act(() => {
      old?.push({week: result.current.dates[0], revision: 100, jobs: []});
      result.current.update(before, {done: true});
      result.current.refresh();
    });
    expect(first(result.current).done).toBe(false);
    expect(fake.ws.filter(item => item.type === subscribe)).toHaveLength(1);
    act(() => { fake.setConnected(true); });
    await waitFor(() => { expect(result.current.ready).toBe(true); });
    expect(writes()).toHaveLength(0);
  });
});

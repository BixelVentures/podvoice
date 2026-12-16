// Browser fixture only. Real household data always comes from the HA subscription.
import type {FakeHass} from '../ha-fixture';

interface ExampleTask {
  id: string;
  day: number;
  who: number;
  what: string;
  when: string;
  done: boolean;
  previous?: number;
  moved?: boolean;
  original?: number;
}

export function installTaskFake(fake: FakeHass) {
  const boards = new Map<string, {revision: number; jobs: ExampleTask[]}>();
  let serial = 0;
  const id = () => (++serial).toString(16).padStart(32, '0');
  function board(week: string) {
    const saved = boards.get(week);
    if (saved) return saved;
    const day = (new Date().getDay() + 6) % 7;
    const jobs: ExampleTask[] = [
      {who: 2, what: 'Tøm opvaskeren', when: 'Kl. 16.00', done: true},
      {who: 2, what: 'Smør madpakker', when: 'Kl. 20.00', done: false},
      {who: 3, what: 'Lav aftensmad', when: 'Kl. 17.15', done: false},
      {who: 3, what: 'Tag skraldet ud', when: 'I løbet af dagen', done: true},
      {who: 1, what: 'Giv katten mad', when: 'I løbet af dagen', done: true},
      {who: 1, what: 'Bær ud', when: 'Kl. 18.30', done: false},
      {who: 0, what: 'Dæk bord', when: 'Kl. 17.50', done: false},
      {who: 0, what: 'Pak taske', when: 'I løbet af dagen', done: false},
    ].map(row => ({...row, day, id: id()}));
    const first = {revision: 0, jobs};
    boards.set(week, first);
    return first;
  }
  const snapshot = ({week}: Record<string, unknown>) => ({
    week, people: ['Alma', 'Oscar', 'Ida', 'Emil'], ...board(String(week)),
  });
  fake.subscribers.set('podvoice/tasks_subscribe', snapshot);
  fake.commands.set('podvoice/tasks_change', msg => {
    const current = board(String(msg.week));
    if (msg.revision !== current.revision) throw Object.assign(new Error('Changed'), {code: 'conflict'});
    const {jobs} = current;
    if (msg.op === 'add' && Array.isArray(msg.days)) {
      current.jobs = [...jobs, ...msg.days.map((day: number) => ({
        id: id(), day, who: Number(msg.who), what: String(msg.what), when: String(msg.when), done: false,
      }))];
    } else if (msg.op === 'delete') {
      current.jobs = jobs.filter(job => job.id !== msg.taskId);
    } else if (msg.op === 'update') {
      const changes = msg.changes as Partial<ExampleTask>;
      current.jobs = jobs.map(job => {
        if (job.id !== msg.taskId) return job;
        if (changes.who === undefined || changes.who === job.who) return {...job, ...changes};
        const original = job.original ?? job.who;
        return {...job, ...changes, original, previous: job.who, moved: changes.who !== original};
      });
    } else {
      throw Object.assign(new Error('Invalid'), {code: 'invalid_task'});
    }
    current.revision++;
    fake.pushAll('podvoice/tasks_subscribe');
    return snapshot(msg);
  });
}

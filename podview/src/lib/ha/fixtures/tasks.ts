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
  repeat?: string;
  series?: string;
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
  let hidden: string[] = [];
  fake.commands.set('podvoice/tasks_suggestions', msg => {
    const name = msg.hide ?? msg.show;
    if (typeof name === 'string') {
      hidden = hidden.filter(item => item.toLowerCase() !== name.toLowerCase());
      if (msg.hide) hidden.push(name);
    }
    return {used: [], hidden: [...hidden]};
  });
  fake.commands.set('podvoice/tasks_change', msg => {
    const current = board(String(msg.week));
    if (msg.revision !== current.revision) throw Object.assign(new Error('Changed'), {code: 'conflict'});
    const {jobs} = current;
    const chosen = jobs.find(job => job.id === msg.taskId);
    const goes = (job: ExampleTask) => job.id === msg.taskId ||
      (msg.repeat === 'future' && !!chosen?.series && job.series === chosen.series && job.day >= chosen.day);
    if (msg.op === 'add' && Array.isArray(msg.days)) {
      const from = Number(msg.days[0]);
      const days = msg.repeat === 'daily' ? [0, 1, 2, 3, 4, 5, 6].filter(day => day >= from) : msg.days as number[];
      const series = typeof msg.repeat === 'string' ? {repeat: msg.repeat, series: id()} : {};
      const added = days.map(day => ({
        id: id(), day, who: Number(msg.who), what: String(msg.what), when: String(msg.when), done: false, ...series,
      }));
      const repeating = [...jobs, ...added].filter(job => job.repeat);
      current.jobs = [...repeating, ...[...jobs, ...added].filter(job => !job.repeat)];
    } else if (msg.op === 'delete') {
      current.jobs = jobs.filter(job => !goes(job));
    } else if (msg.op === 'update') {
      const changes = msg.changes as Partial<ExampleTask>;
      current.jobs = jobs.map(job => {
        if (!goes(job)) return job;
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

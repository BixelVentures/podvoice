// Pligter. The widget, week and day use the same HA subscription. Only the view and a sheet's draft live here.
import {useState} from 'react';
import {create} from 'zustand';
import {useTasks} from '../../lib/ha/tasks';
import type {Job} from '../../lib/ha/tasks';
import {Button, cx, Glyph, Notice, pressable, ScrollArea, Segment, Sheet, TapButton, TapToggle, Widget} from '../../ui';
import {SegmentLinks, ViewSelector} from '../../ui/Controls';
import {useNav} from '../nav';

const days = ['Mandag', 'Tirsdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lørdag', 'Søndag'];
const order = [2, 3, 1, 0] as const;
const tint = ['bg-pv-weather', 'bg-pv-light', 'bg-pv-tesla', 'bg-pv-robot'];
const count = (jobs: readonly Job[]) => jobs.filter(job => job.done).length;
const progress = (jobs: readonly Job[]) => `${String(count(jobs))} af ${String(jobs.length)}`;
const when = (job: Job) => job.when ? 'Kl. ' + job.when.replace(':', '.') : 'I løbet af dagen';
const dayName = (day: number) => days[day] ?? '';
const dayNumber = (date: string) => String(Number(date.slice(-2)));
const dateLabel = (date?: string) => !date ? '' :
  new Date(date + 'T12:00:00').toLocaleDateString('da-DK', {day: 'numeric', month: 'short'});

type Board = ReturnType<typeof useTasks>;
interface View {
  mode: 'day' | 'week';
  date: string | null;
  person: number | null;
}
const useView = create<View>(() => ({mode: 'day', date: null, person: null}));
export const openDay = (date: string | null, person: number | null = null) => {
  useView.setState({mode: 'day', date, person});
};

export function TaskWidget() {
  const {week, today, ready, connected, loading, error, pending} = useTasks();
  const jobs = week[today] ?? [];
  const left = jobs.length - count(jobs);
  const unavailable = !ready || !connected || !!error;
  const state = unavailable ? 'ikketilg' : !jobs.length ? 'tom' : left ? 'aktiv' : 'klar';
  const prim = unavailable ? !connected ? 'Offline' : loading ? 'Henter…' : 'Tjek tavlen'
    : !jobs.length ? 'Ingen pligter' : left ? String(left) + ' tilbage' : 'Alt er klaret';
  const ctx = unavailable ? 'Åbn pligter' : pending ? 'Gemmer…' : jobs.length ? progress(jobs) + ' klaret' : 'I dag';
  return (
    <Widget id="home-tasks" kind="pligter" size="S" label="Pligter" opens="tasks" state={state}
      prim={prim} ctx={ctx} description={ctx} onPress={() => {
        openDay(null);
        useNav.getState().push('tasks');
      }} />
  );
}

function Today() {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-pv-today" />I dag
    </span>
  );
}

const dayOptions = ({dates, today}: Board) => dates.map((date, i) => ({
  id: date, currentDate: i === today, label: i === today ? <Today /> : dayName(i).slice(0, 3) + ' ' + dayNumber(date),
}));
// The right column is the shared 208 px selector, its 16 px gap and the 44 px add key.
const taskGrid = 'grid grid-cols-[minmax(0,1fr)_268px] gap-4';

// The stage is a fixed canvas, so a week cell holds six lines of 19 px, and five while a notice takes its part.
// What is left to do comes first. Few chores may use two lines each; more than there is room for are counted.
function WeekCell({jobs, lines}: {jobs: Job[]; lines: number}) {
  const shown = jobs.length > lines ? jobs.slice(0, lines - 1) : jobs;
  const full = jobs.length >= lines;
  return (
    <>
      {shown.map(job => (
        <span lang="da" key={job.id} className={cx('w-full shrink-0 text-[15.5px] leading-[19px] tracking-[-.02em]',
          jobs.length * 2 <= lines ? 'line-clamp-2 wrap-break-word hyphens-auto' : 'truncate',
          !full && 'mb-[5px]', job.done ? 'font-medium text-pv-ink-3 line-through' : 'font-[650]')}>{job.what}</span>
      ))}
      {shown.length < jobs.length ? (
        <span className="text-[15.5px] leading-[19px] font-semibold tracking-[-.02em] text-pv-ink-3">
          +{jobs.length - shown.length} flere
        </span>
      ) : null}
    </>
  );
}

// Even an empty cell opens that person's day. The week never changes a task on a tap.
function WeekDays({board, id, lines}: {board: Board; id: number; lines: number}) {
  return board.dates.map((date, d) => {
    const own = (board.week[d] ?? []).filter(item => item.who === id);
    const rows = [...own.filter(job => !job.done), ...own.filter(job => job.done)];
    const today = d === board.today;
    const summary = rows.map(item => item.what).join(', ') || 'Ingen pligter';
    const label = (board.people[id] ?? '') + ' · ' + dayName(d) + ' ' + dateLabel(date) + (today ? ' · I dag' : '');
    return (
      <TapButton key={date} aria-current={today ? 'date' : false} aria-label={label + ' · ' + summary}
        className={cx(pressable, 'flex min-h-0 min-w-0 flex-col overflow-hidden pt-[15px] pr-1.5 pl-2.5 text-left',
          'border-l border-pv-ink/10 first:border-0 data-[pressed]:bg-pv-surface-2', today && 'bg-pv-today/5')}
        onPress={() => { openDay(date, id); }}>
        <WeekCell jobs={rows} lines={lines} />
      </TapButton>
    );
  });
}

function FamilyBoard({board, day, person, mode, lines, onOpen}: {
  board: Board; day: number; person: number | null; mode: View['mode']; lines: number; onOpen: (job: Job) => void;
}) {
  const weekly = mode === 'week';
  const list = weekly ? board.week.flat() : board.week[day] ?? [];
  return (
    <div id={weekly ? 'tasks-week' : 'tasks-day'} className={cx('min-h-0 flex-1',
      weekly ? 'flex flex-col gap-3' : 'grid grid-cols-4 gap-4')}>
      {order.map(id => {
        const jobs = list.filter(job => job.who === id);
        const done = count(jobs);
        const selected = !weekly && person === id;
        return (
          <div key={id} data-person={board.people[id]} data-role={id < 2 ? 'barn' : 'voksen'}
            data-selected={selected || undefined}
            className={cx(weekly ? cx(taskGrid, 'min-h-20 flex-1') :
              'flex min-h-[378px] flex-col overflow-hidden rounded-pv-widget bg-pv-surface shadow-pv-edge',
              selected && 'outline-2 -outline-offset-2 outline-pv-ink')}>
            <div className={cx('flex shrink-0 flex-col gap-3 px-5 py-4', tint[id],
              weekly && 'order-last justify-center rounded-pv-widget shadow-pv-edge')}>
              <div className="flex items-center justify-between gap-3">
                <h3 className="truncate text-[23px] font-extrabold tracking-[-.035em]">{board.people[id]}</h3>
                <span className="shrink-0 text-base font-semibold">{progress(jobs)}</span>
              </div>
              <span aria-hidden="true" className="flex h-1.5 w-full gap-1">
                {jobs.length > 16 ? (
                  <span className="w-full overflow-hidden rounded-full bg-pv-ink/15">
                    <i className="block h-full rounded-full bg-current"
                      style={{width: String(100 * done / jobs.length) + '%'}} />
                  </span>
                ) : jobs.map((job, i) => (
                  <i key={job.id} className={cx('flex-1 rounded-full bg-current', i >= done && 'opacity-15')} />
                ))}
              </span>
            </div>
            {weekly ? (
              <div className="grid grid-cols-7 overflow-hidden rounded-pv-widget bg-pv-surface shadow-pv-edge">
                <WeekDays board={board} id={id} lines={lines} />
              </div>
            ) : (
              <DayJobs board={board} day={day} jobs={jobs} onOpen={onOpen} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function DayJobs({board, day, jobs, onOpen}: {
  board: Board; day: number; jobs: Job[]; onOpen: (job: Job) => void;
}) {
  return (
    <ScrollArea key={day} fade={false} bare className="min-h-0 flex-1 px-4">
      {jobs.map(job => (
        <div key={job.id} className="flex min-h-[92px] items-center border-b border-pv-ink/10">
          <TapToggle aria-label={'Klar · ' + job.what} isDisabled={!board.ready}
            className={cx(pressable, 'grid h-16 w-11 shrink-0 place-items-center rounded-pv-s')}
            isSelected={job.done} onChange={done => { board.update(job, {done}); }}>
            <span className={cx('grid size-7 place-items-center rounded-full',
              job.done ? 'bg-pv-ink text-pv-on-dark' : 'shadow-[inset_0_0_0_2px_rgba(23,23,26,.32)]')}>
              {job.done ? <Glyph name="check" size={18} /> : null}
            </span>
          </TapToggle>
          <TapButton aria-label={'Åbn pligt · ' + job.what + ' · ' + (board.people[job.who] ?? '')}
            className={cx(pressable, 'flex min-h-[76px] min-w-0 flex-1 flex-col items-start justify-center',
              'gap-1 rounded-pv-s py-3 pl-1 text-left')} onPress={() => { onOpen(job); }}>
            <span className={cx('w-full text-[18px] leading-[22px] font-bold tracking-[-.025em] break-words',
              job.done && 'text-pv-ink-3 line-through')}>{job.what}</span>
            <span className="text-[15px] leading-5 font-medium text-pv-ink-3">
              {job.moved ? 'Overtaget · ' : ''}{when(job)}
            </span>
          </TapButton>
        </div>
      ))}
      {!jobs.length ? <p className="py-6 text-base font-medium text-pv-ink-3">Ingen pligter</p> : null}
    </ScrollArea>
  );
}

function TaskForm({board, job, day, person, onClose}: {
  board: Board; job: Job | null; day: number; person: number | null; onClose: () => void;
}) {
  const {today, dates} = board;
  const [name, setName] = useState(job?.what ?? '');
  const [time, setTime] = useState(job?.when ?? '');
  const [who, setWho] = useState(job?.who ?? person);
  const [selected, setSelected] = useState([job ? day : Math.max(today, day)]);
  const [more, setMore] = useState(false);
  const label = (i: number) => (i === today ? 'I dag' : dayName(i)) + ' ' + dateLabel(dates[i]);
  const summary = selected.length === 1 ? label(selected[0] ?? today) :
    selected.map(i => dayName(i).slice(0, 3)).join(', ') || 'Vælg en dag';
  const what = name.trim();
  const invalid = !what || who === null || !board.connected || !board.ready || !selected.length ||
    (!job && selected.some(i => i < today));
  const save = () => {
    if (invalid) return;
    if (job) board.update(job, {what, who, when: time});
    else board.create({what, who, when: time}, selected);
    openDay(dates[selected.includes(day) ? day : selected[0] ?? today] ?? null, who);
    onClose();
  };
  return (
    <div className="flex flex-col gap-4">
      <input aria-label="Opgave" maxLength={50} placeholder="Hvad skal gøres?" value={name}
        onChange={event => { setName(event.target.value); }}
        className="h-14 w-full rounded-pv-s bg-pv-surface-2 px-4 text-[19px]" />
      <div className="grid grid-cols-4 gap-1">
        {order.map(i => (
          <Button key={i} size={44} aria-pressed={who === i} variant={who === i ? 'primaer' : 'sekundaer'}
            onPress={() => { setWho(i); }}>{board.people[i]}</Button>
        ))}
      </div>
      {!job ? (
        <TapButton className={cx(pressable, 'flex min-h-11 items-center justify-between gap-2 text-base font-semibold')}
          aria-expanded={more} onPress={() => { setMore(!more); }}>
          <span>{summary}{time ? ' · ' + time.replace(':', '.') : ''}</span>
          <span className="flex shrink-0 items-center gap-2 text-pv-ink-3">
            {more ? 'Skjul' : 'Tid og dage'}
            <span className={more ? 'rotate-180' : ''}><Glyph name="chevronDown" size={18} /></span>
          </span>
        </TapButton>
      ) : null}
      {more || job ? (
        <label className="flex items-center justify-between gap-3 text-[17px] font-semibold">
          Tidspunkt
          <input aria-label="Tidspunkt" type="time" value={time} onChange={event => { setTime(event.target.value); }}
            className="h-12 w-[148px] rounded-pv-s bg-pv-surface-2 px-3 text-[18px]" />
        </label>
      ) : null}
      {!job && more ? (
        <>
          <p className="text-[17px] font-semibold">Dage i denne uge</p>
          <div className="grid grid-cols-7 gap-1">
            {days.map((d, i) => (
              <Button key={d} size={44} aria-label={label(i)} isDisabled={i < today}
                aria-pressed={selected.includes(i)} className="px-0"
                variant={selected.includes(i) ? 'primaer' : 'sekundaer'}
                onPress={() => {
                  setSelected(items => items.includes(i)
                    ? items.filter(item => item !== i) : [...items, i].sort((a, b) => a - b));
                }}>{d.slice(0, 3)}</Button>
            ))}
          </div>
        </>
      ) : null}
      <Button variant="primaer" size={56} isDisabled={invalid} onPress={save}>
        {job ? 'Gem ændringer'
          : selected.length > 1 ? 'Tilføj på ' + String(selected.length) + ' dage' : 'Tilføj pligt'}
      </Button>
    </div>
  );
}

type Page = 'choose' | 'edit' | 'remove' | 'add';
interface Draft {
  page: Page;
  job: Job | null;
}

// A subscription may replace every object while a sheet is open. Keep the original choice and reject only
// a changed or removed task. A later save or transfer always uses the latest matching job from the owner.
function TaskSheet({board, day, person, draft, setDraft}: {
  board: Board; day: number; person: number | null; draft: Draft | null; setDraft: (value: Draft | null) => void;
}) {
  const close = () => { setDraft(null); };
  const original = draft?.job;
  const page = draft?.page;
  const job = original && board.week[day]?.find(row => row.id === original.id && row.date === original.date
    && row.who === original.who && row.what === original.what && row.done === original.done
    && row.when === original.when && row.previous === original.previous);
  const title = page === 'add' ? 'Ny pligt' : page === 'edit' ? 'Ret pligt' : page === 'remove' ? 'Fjern pligt?'
    : job?.what ?? 'Pligt';
  const canWrite = board.connected && board.ready;
  const transfer = (who: number) => {
    if (!canWrite || !job || job.done || who === job.who) return;
    board.update(job, {who});
    openDay(job.date, who);
    close();
  };
  const previous = job?.previous;
  return (
    <Sheet isOpen={!!draft} title={<span className="break-words">{title}</span>} onClose={close}
      placement={page === 'add' || page === 'edit' ? 'top' : 'center'}
      description={job ? dayName(day) + ' ' + dateLabel(job.date) + ' · Kun denne dag' : null}>
      {!canWrite ? <Notice level="handling" compact title="Forbind til Home Assistant for at gemme" /> : null}
      {page !== 'add' && !job ? (
        <p role="status">Pligten er ændret eller fjernet. Åbn den igen på tavlen.</p>
      ) : page === 'remove' && job ? (
        <div className="flex flex-col gap-4">
          <p className="break-words text-[19px] font-semibold">{job.what} · {board.people[job.who]}</p>
          <Button variant="fare" size={56} isDisabled={!canWrite} onPress={() => {
            board.remove(job);
            close();
          }}>Fjern denne pligt</Button>
          <Button variant="sekundaer" size={44} onPress={() => {
            setDraft({page: 'choose', job});
          }}>Annuller</Button>
        </div>
      ) : page === 'choose' && job ? (
        <div className="flex flex-col gap-4">
          <p className="text-[18px] font-semibold">{board.people[job.who]} · {when(job)}</p>
          {job.done ? (
            <p className="text-[17px]">Allerede klaret. Fjern fluebenet på tavlen for at ændre pligten.</p>
          ) : (
            <>
              <p className="text-[17px] font-semibold">Hvem overtager?</p>
              <div className="grid grid-cols-2 gap-3">
                {order.map(i => (
                  <TapButton key={i} isDisabled={job.who === i || !canWrite} onPress={() => { transfer(i); }}
                    className={cx(pressable, 'flex min-h-14 w-full items-center justify-between gap-2 rounded-pv-s',
                      'px-4 text-left text-[18px] font-semibold', tint[i])}>
                    {board.people[i]}<Glyph name={job.who === i ? 'check' : 'chevron'} size={18} />
                  </TapButton>
                ))}
              </div>
              {job.moved && previous !== undefined && previous !== job.who ? (
                <Button size={44} variant="sekundaer" isDisabled={!canWrite}
                  onPress={() => { transfer(previous); }}>
                  Fortryd flytning · Tilbage til {board.people[previous]}
                </Button>
              ) : null}
            </>
          )}
          <div className="flex gap-3">
            {!job.done ? (
              <Button size={44} className="flex-1" variant="sekundaer" isDisabled={!canWrite}
                onPress={() => { setDraft({page: 'edit', job}); }}>Ret pligt</Button>
            ) : null}
            <Button size={44} className="flex-1" variant="fare" isDisabled={!canWrite}
              onPress={() => { setDraft({page: 'remove', job}); }}>Fjern pligt</Button>
          </div>
        </div>
      ) : (
        <TaskForm board={board} job={job ?? null} day={day} person={person} onClose={close} />
      )}
    </Sheet>
  );
}

export function TasksScreen() {
  const board = useTasks();
  return <TaskBoard key={board.dates[0]} board={board} />;
}

function TaskBoard({board}: {board: Board}) {
  const {week, dates, today, connected, pending, ready, error, loading} = board;
  const [draft, setDraft] = useState<Draft | null>(null);
  const {mode, date, person} = useView();
  const day = date && dates.includes(date) ? dates.indexOf(date) : today;
  const list = week[day] ?? [];
  const problem = !connected ? 'Offline. Forbind til Home Assistant for at gemme ændringer.' : error;
  return (
    <section id="tasks-view" data-day={mode === 'day' ? dates[day] : undefined} aria-label="Pligter"
      className="flex min-h-0 flex-1 flex-col gap-4">
      <div id="tasks-rail" className={cx(taskGrid, 'h-[52px] shrink-0 items-center')}>
        <div className="min-w-0">
          {mode === 'day' ? (
            <Segment aria-label="Vælg dag" options={dayOptions(board)} value={dates[day] ?? null}
              onChange={value => { openDay(value); }} />
          ) : (
            <SegmentLinks aria-label="Åbn dag" options={dayOptions(board)} onChange={value => { openDay(value); }} />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-4">
          <ViewSelector<View['mode']> screen="tasks" value={mode}
            options={[{id: 'day', label: 'Dag'}, {id: 'week', label: 'Uge'}]}
            onChange={next => { useView.setState({mode: next, person: null}); }} />
          <Button variant="lys" size={44} icon="plus" aria-label="Ny pligt" isDisabled={!ready || !connected}
            onPress={() => { setDraft({page: 'add', job: null}); }} />
        </div>
        <span role="status" className="sr-only">
          {mode === 'day' ? dayName(day) + ' ' + dateLabel(dates[day]) + ' · ' + progress(list) + ' klaret'
            : progress(week.flat()) + ' klaret i denne uge'}
        </span>
      </div>
      {problem ? (
        <div className="flex items-center justify-between gap-3">
          <Notice compact level="handling" title={problem} />
          {connected ? <Button variant="lys" size={44} onPress={() => { board.refresh(); }}>Opdatér</Button> : null}
        </div>
      ) : null}
      {pending ? <span role="status" className="sr-only">Gemmer…</span> : null}
      {!ready && !week.some(rows => rows.length) ? (
        <p className="text-[18px] font-semibold text-pv-ink-3">
          {loading ? 'Henter pligter…' : 'Pligterne kan ikke vises lige nu.'}
        </p>
      ) : (
        <FamilyBoard board={board} day={day} person={person} mode={mode} lines={problem ? 5 : 6}
          onOpen={job => { setDraft({page: 'choose', job}); }} />
      )}
      <TaskSheet board={board} day={day} person={person} draft={draft} setDraft={setDraft} />
    </section>
  );
}

// Pligter. The widget, week and day use the same HA subscription. Only the view and a sheet's draft live here.
import {useState} from 'react';
import {create} from 'zustand';
import {sameChore, useTasks} from '../../lib/ha/tasks';
import type {Job, Repeat} from '../../lib/ha/tasks';
import {Button, cx, GlideGroup, GlideText, Glyph, Notice, pressable, ScrollArea, Segment, Sheet, TapButton, TapToggle,
  Widget} from '../../ui';
import {SegmentLinks, ViewSelector} from '../../ui/Controls';
import {useNav} from '../nav';

const days = ['Mandag', 'Tirsdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lørdag', 'Søndag'];
const order = [2, 3, 1, 0] as const;
const tint = ['bg-pv-weather', 'bg-pv-light', 'bg-pv-tesla', 'bg-pv-robot'];
const cannotSave = 'Forbind til Home Assistant for at gemme';
const count = (jobs: readonly Job[]) => jobs.filter(job => job.done).length;
const progress = (jobs: readonly Job[]) => `${String(count(jobs))} af ${String(jobs.length)}`;
const when = (job: Job) => job.when ? 'Kl. ' + job.when.replace(':', '.') : 'I løbet af dagen';
const dayName = (day: number) => days[day] ?? '';
const dayNumber = (date: string) => String(Number(date.slice(-2)));
const everyDay = (day: number) => 'Hver ' + dayName(day).toLowerCase();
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
// A name too long for its lines glides to its end and back, one at a time in the whole week and today's first. What
// is done stands still.
const twoLines = 24;

function WeekCell({jobs, lines, today}: {jobs: Job[]; lines: number; today: boolean}) {
  const shown = jobs.length > lines ? jobs.slice(0, lines - 1) : jobs;
  const wraps = (job: Job) => jobs.length * 2 <= lines && (job.done || job.what.length <= twoLines);
  const look = cx('shrink-0 text-[15.5px] leading-[19px] tracking-[-.02em]', jobs.length < lines && 'mb-[5px]');
  return (
    <>
      {shown.map(job => !job.done && !wraps(job) ? (
        <GlideText key={job.id} order={today ? 0 : 1} className={cx(look, 'font-[650]')}>{job.what}</GlideText>
      ) : (
        <span lang="da" key={job.id} className={cx(look,
          wraps(job) ? 'line-clamp-2 wrap-break-word hyphens-auto' : 'truncate',
          job.done ? 'font-medium text-pv-ink-3 line-through' : 'font-[650]')}>{job.what}</span>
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
        <WeekCell jobs={rows} lines={lines} today={today} />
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
        <div key={job.id} className="flex min-h-[92px] items-center border-pv-ink/10 not-last:border-b">
          <TapToggle aria-label={'Klar · ' + job.what} isDisabled={!board.ready}
            className={cx(pressable, 'grid h-16 w-11 shrink-0 place-items-center rounded-pv-s')}
            isSelected={job.done} onChange={done => { board.update(job, {done}); }}>
            <span className={cx('grid size-7 place-items-center rounded-full',
              job.done ? 'bg-pv-ink text-pv-on-dark' : 'shadow-[inset_0_0_0_2px_rgb(var(--pv-rgb)/.32)]')}>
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

function People({board, who, onChange}: {board: Board; who: number | null; onChange: (who: number) => void}) {
  return (
    <div className="grid grid-cols-4 gap-1">
      {order.map(i => (
        <Button key={i} size={44} className="h-[52px] px-2" aria-pressed={who === i}
          variant={who === i ? 'primaer' : 'sekundaer'} onPress={() => { onChange(i); }}>
          <span className="truncate">{board.people[i]}</span>
        </Button>
      ))}
    </div>
  );
}

// Correct a chore that is there. Its time is kept, and can be changed here.
function EditTask({board, job, onClose}: {board: Board; job: Job; onClose: () => void}) {
  const [name, setName] = useState(job.what);
  const [time, setTime] = useState(job.when);
  const [who, setWho] = useState(job.who);
  const what = name.trim();
  const invalid = !what || !board.connected || !board.ready;
  const save = (future = false) => {
    if (invalid) return;
    const all = {what, who, when: time};
    // What only today was changed (a takeover) stays today's when something else is changed from now on.
    const changed = {
      ...what !== job.what && {what}, ...who !== job.who && {who}, ...time !== job.when && {when: time},
    };
    board.update(job, future && Object.keys(changed).length ? changed : all, future);
    openDay(job.date, who);
    onClose();
  };
  return (
    <div className="flex flex-col gap-4">
      <input aria-label="Opgave" maxLength={50} placeholder="Hvad skal gøres?" value={name}
        onChange={event => { setName(event.target.value); }}
        className="h-14 w-full rounded-pv-s bg-pv-surface-2 px-4 text-[19px]" />
      <People board={board} who={who} onChange={setWho} />
      <label className="flex items-center justify-between gap-3 text-[17px] font-semibold">
        Tidspunkt
        <input aria-label="Tidspunkt" type="time" value={time} onChange={event => { setTime(event.target.value); }}
          className="h-12 w-[148px] rounded-pv-s bg-pv-surface-2 px-3 text-[18px]" />
      </label>
      {job.repeat ? (
        <>
          <p className="text-[17px] font-semibold">Gem ændringer</p>
          <Reach variant="primaer" isDisabled={invalid} onPress={save} />
        </>
      ) : (
        <Button variant="primaer" size={56} isDisabled={invalid} onPress={() => { save(); }}>Gem ændringer</Button>
      )}
    </div>
  );
}

// The one question a repeating chore adds.
function Reach({variant, isDisabled, onPress}: {
  variant: 'primaer' | 'fare'; isDisabled: boolean; onPress: (future: boolean) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Button variant={variant} size={56} isDisabled={isDisabled} onPress={() => { onPress(false); }}>
        Kun denne dag</Button>
      <Button variant={variant} size={56} isDisabled={isDisabled} onPress={() => { onPress(true); }}>
        Alle fremover</Button>
    </div>
  );
}

type Choice = 'once' | Repeat;
interface Added {
  what: string;
  who: number;
  choice: Choice;
  at: number;
  handle: string;
}
const tile = 'flex h-[68px] w-full min-w-0 items-center justify-between gap-3 rounded-[20px] bg-pv-surface-2 px-5 ' +
  'text-left';

function ChoreTile({name, sign, busy = false, ...props}: {
  name: string; sign: 'plus' | 'check' | 'minus'; busy?: boolean; 'aria-label'?: string; 'aria-pressed'?: boolean;
  onPress: () => void;
}) {
  return (
    <TapButton {...props} className={cx(pressable, tile, 'data-[pressed]:brightness-[.92]')}>
      <span lang="da" className={cx('min-w-0 font-bold tracking-[-.02em] wrap-break-word hyphens-auto',
        name.length > 15 ? 'line-clamp-3 text-[17px] leading-5' : 'line-clamp-2 text-[20px] leading-6')}>{name}</span>
      <span className={cx('shrink-0', sign !== 'check' && 'text-pv-ink-3',
        busy && 'animate-pv-pulse motion-reduce:animate-none')}>
        <Glyph name={sign} size={sign === 'check' ? 24 : 22} stroke={sign === 'check' ? 2.6 : 1.8} />
      </span>
    </TapButton>
  );
}

// A new chore: who, how often, then one tap. A second tap takes it back for as long as the sheet is open. While
// `editing`, the tiles come off the family's list instead; a tile taken off leaves its place empty until »Færdig«,
// so the next one never slides in under the finger.
function NewTask({board, day, person, editing}: {
  board: Board; day: number; person: number | null; editing: boolean;
}) {
  const {dates, today, offers, hidden} = board;
  const at = Math.max(today, day);
  const [first] = useState(offers);
  const [who, setWho] = useState(person);
  const [choice, setChoice] = useState<Choice>('once');
  const [name, setName] = useState('');
  const [writing, setWriting] = useState(false);
  const [asked, setAsked] = useState(false);
  const [written, setWritten] = useState<string[]>([]);
  const [handles, setHandles] = useState<Added[]>([]);
  const [frozen, setFrozen] = useState<string[] | null>(null);

  const listed = (what: string) => !hidden.some(item => sameChore(item, what));
  const kept = first.filter(listed);
  const fresh = offers.filter(what => !kept.some(item => sameChore(item, what)));
  const tiles = [...kept, ...fresh.slice(0, Math.max(0, offers.length - kept.length))];
  if (editing !== !!frozen) setFrozen(editing ? tiles : null);
  const own = written.filter(what => listed(what) && !tiles.some(item => sameChore(item, what)));
  const given = (what: string) => handles.filter(item => sameChore(item.what, what) && item.who === who &&
    item.at === at && board.state(item.handle));
  const here = (what: string) => given(what).find(item => item.choice === choice);
  const newest = written.at(-1);
  const last = newest === undefined ? undefined : here(newest);

  // The same chore for the same person that day is one chore: another choice replaces the one just made.
  const add = (what: string) => {
    if (who === null) {
      setAsked(true);
      return false;
    }
    for (const item of given(what)) board.undo(item.handle);
    const handle = board.create({what, who, when: ''}, [at], choice === 'once' ? undefined : choice);
    if (!handle) return false;
    setHandles(items => [...items, {what, who, choice, at, handle}]);
    if (at !== day) openDay(dates[at] ?? null, who);
    return true;
  };
  const press = (what: string) => {
    const item = here(what);
    if (item) board.undo(item.handle);
    else add(what);
  };
  const write = () => {
    const what = name.trim();
    if (!what || (!here(what) && !add(what))) return;
    if (!listed(what)) board.showOffer(what);
    setWritten(items => [...items.filter(item => !sameChore(item, what)), what]);
    setName('');
  };
  const problem = !board.connected || !board.ready ? cannotSave
    : board.error || (asked && who === null ? 'Vælg, hvem der skal gøre det' : '');

  return (
    <div className="flex flex-col gap-[18px]">
      {problem ? <Notice level="handling" compact title={problem} /> : null}
      <People board={board} who={who} onChange={setWho} />
      <Segment aria-label="Hvor tit" value={choice} onChange={setChoice}
        className="bg-pv-surface-2 [&_button]:h-12 [&_button]:text-[17px]"
        options={[{id: 'once', label: at === today ? 'Kun i dag' : 'Kun ' + dayName(at).toLowerCase()},
          {id: 'weekly', label: everyDay(at)}, {id: 'daily', label: 'Hver dag'}]} />
      {/* While the keyboard is up, the field takes the tiles' place, so it is never under the keys. */}
      {!writing && (frozen ?? [...tiles, ...own]).length ? (
        <div className="grid grid-cols-2 gap-2.5">
          {frozen ? frozen.map(what => listed(what) ? (
            <ChoreTile key={what} name={what} sign="minus" aria-label={'Fjern ' + what + ' fra listen'}
              onPress={() => { board.hideOffer(what); }} />
          ) : <span key={what} aria-hidden="true" className="h-[68px]" />) : [...tiles, ...own].map(what => {
            const item = here(what);
            return (
              <ChoreTile key={what} name={what} sign={item ? 'check' : 'plus'} aria-pressed={!!item}
                busy={!!item && board.state(item.handle) === 'saving'} onPress={() => { press(what); }} />
            );
          })}
        </div>
      ) : null}
      <form onSubmit={event => {
        event.preventDefault();
        write();
      }}>
        <input aria-label="Skriv en anden pligt" placeholder="Skriv en anden pligt" maxLength={50} value={name}
          enterKeyHint="done" autoComplete="off" onChange={event => { setName(event.target.value); }}
          onFocus={() => { setWriting(true); }}
          onBlur={event => {
            setWriting(false);
            // The keyboard was put away. The sheet keeps focus in itself, and would hand it back to the field.
            if (!event.relatedTarget) event.currentTarget.closest<HTMLElement>('[role=dialog]')?.focus();
          }}
          className={cx('h-[60px] w-full rounded-[20px] bg-transparent px-5 text-[18px] font-medium text-pv-ink',
            'shadow-[inset_0_0_0_1.5px_var(--color-pv-line)] outline-none placeholder:text-pv-ink-3',
            'focus:shadow-[inset_0_0_0_2px_var(--color-pv-ink)]')} />
        {writing && last ? (
          <p role="status" className="mt-2 truncate px-5 text-[15px] leading-5 font-medium text-pv-ink-3">
            {board.state(last.handle) === 'saving' ? 'Gemmer · ' : 'Tilføjet · '}{last.what}
          </p>
        ) : null}
      </form>
    </div>
  );
}

type Page = 'choose' | 'edit' | 'remove' | 'add';
interface Draft {
  page: Page;
  job: Job | null;
  /** »Ret«: the tiles come off the family's list. */
  editing?: boolean;
}

// A subscription may replace every object while a sheet is open. Keep the original choice and reject only
// a changed or removed task. A later save or transfer always uses the latest matching job from the owner.
function TaskSheet({board, day, person, draft, setDraft}: {
  board: Board; day: number; person: number | null; draft: Draft | null; setDraft: (value: Draft | null) => void;
}) {
  const close = () => { setDraft(null); };
  const editing = !!draft?.editing;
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
      extra={page === 'add' && (editing || board.offers.length) ? (
        <Button variant="quiet" size={44} onPress={() => {
          setDraft({page: 'add', job: null, editing: !editing});
        }}>{editing ? 'Færdig' : 'Ret'}</Button>
      ) : null}
      description={job ? dayName(day) + ' ' + dateLabel(job.date) + ' · ' + (job.repeat === 'daily' ? 'Hver dag'
        : job.repeat ? everyDay(day) : 'Kun denne dag') : null}>
      {!canWrite && page !== 'add' ? <Notice level="handling" compact title={cannotSave} /> : null}
      {page !== 'add' && !job ? (
        <p role="status">Pligten er ændret eller fjernet. Åbn den igen på tavlen.</p>
      ) : page === 'remove' && job ? (
        <div className="flex flex-col gap-4">
          <p className="break-words text-[19px] font-semibold">{job.what} · {board.people[job.who]}</p>
          {job.repeat ? (
            <Reach variant="fare" isDisabled={!canWrite} onPress={future => {
              board.remove(job, future);
              close();
            }} />
          ) : (
            <>
              <Button variant="fare" size={56} isDisabled={!canWrite} onPress={() => {
                board.remove(job);
                close();
              }}>Fjern denne pligt</Button>
              <Button variant="sekundaer" size={44} onPress={() => {
                setDraft({page: 'choose', job});
              }}>Annuller</Button>
            </>
          )}
        </div>
      ) : page === 'edit' && job ? (
        <EditTask board={board} job={job} onClose={close} />
      ) : page === 'choose' && job ? (
        <div className="flex flex-col gap-4">
          <p className="text-[18px] font-semibold">{board.people[job.who]} · {when(job)}</p>
          {job.done ? (
            <p className="text-[17px]">Allerede klaret. Fjern fluebenet på tavlen for at ændre pligten.</p>
          ) : (
            <>
              <p className="text-[17px] font-semibold">
                {job.repeat ? 'Hvem overtager denne dag?' : 'Hvem overtager?'}
              </p>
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
        <NewTask board={board} day={day} person={person} editing={editing} />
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
            onPress={() => {
              board.refreshOffers();
              setDraft({page: 'add', job: null});
            }} />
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
        <GlideGroup resting={!!draft}>
          <FamilyBoard board={board} day={day} person={person} mode={mode} lines={problem ? 5 : 6}
            onOpen={job => { setDraft({page: 'choose', job}); }} />
        </GlideGroup>
      )}
      <TaskSheet board={board} day={day} person={person} draft={draft} setDraft={setDraft} />
    </section>
  );
}

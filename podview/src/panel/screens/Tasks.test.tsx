import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {touchClock} from '../../lib/hooks/clock';
import {transport} from '../../lib/ha/transport';
import {resetTapGuard} from '../../ui';
import {currentScreen, resetNav, useNav} from '../nav';
import {TasksScreen, TaskWidget} from './Tasks';

const job = {id: 'a'.repeat(32), what: 'Dæk bord', who: 2, day: 1, when: 'Kl. 17.15', done: false};

function mount(empty = false, given = [job]) {
  const fake = createFakeHass();
  let jobs = empty ? [] : given;
  let revision = 0;
  const snapshot = (msg: Record<string, unknown>) => ({
    week: msg.week, revision, jobs, people: ['Alma', 'Oscar', 'Ida', 'Emil'],
  });
  fake.subscribers.set('podvoice/tasks_subscribe', snapshot);
  const save = vi.fn((msg: Record<string, unknown>) => {
    revision++;
    if (msg.op === 'update') {
      const changes = msg.changes as Partial<typeof job>;
      jobs = jobs.map(row => ({...row, ...changes, ...(changes.who !== undefined
        ? {original: job.who, previous: row.who, moved: job.who !== changes.who} : {})}));
    }
    if (msg.op === 'add') {
      jobs = (msg.days as number[]).map(day => ({
        day, id: String(day).repeat(32), done: false, who: Number(msg.who),
        what: String(msg.what), when: String(msg.when),
      }));
    }
    if (msg.op === 'delete') jobs = [];
    return snapshot(msg);
  });
  fake.commands.set('podvoice/tasks_change', save);
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(<Providers><TaskWidget /><TasksScreen /></Providers>);
  const push = (message: unknown) => {
    act(() => {
      for (const entry of fake.subscriptions.values()) {
        if (entry.message.type === 'podvoice/tasks_subscribe') entry.push(message);
      }
    });
  };
  return {save, push, removeElsewhere: () => {
    jobs = [];
    revision++;
    act(() => { fake.pushAll('podvoice/tasks_subscribe'); });
  }};
}

describe('Pligter on the shared household board', () => {
  beforeEach(() => {
    resetNav();
    resetTapGuard();
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z')); // Tuesday.
    touchClock();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('opens today from the widget, in family order, and updates the same task by id', async () => {
    const user = userEvent.setup();
    const {save} = mount();
    await user.click(await screen.findByRole('button', {name: /^Pligter, 1 tilbage/}));
    expect(currentScreen(useNav.getState())).toBe('tasks');
    expect(screen.getAllByRole('heading', {level: 3}).map(el => el.textContent))
      .toEqual(['Ida', 'Emil', 'Oscar', 'Alma']);
    await user.click(screen.getByRole('button', {name: 'Klar · Dæk bord'}));
    await waitFor(() => { expect(save).toHaveBeenCalledWith(expect.objectContaining({
      op: 'update', taskId: job.id, changes: {done: true},
    })); });
    expect(await screen.findByRole('button', {name: /^Pligter, Alt er klaret/})).toBeTruthy();
  });

  it('keeps today distinct from the chosen day and opens days from a header or a family row in Week', async () => {
    const user = userEvent.setup();
    const {save} = mount();
    await user.click(await screen.findByRole('button', {name: /^Pligter, 1 tilbage/}));
    const current = () => document.querySelector('#tasks-rail [aria-current="date"]');
    expect(current()?.textContent).toBe('I dag');
    await user.click(screen.getByText('Søn 20'));
    expect(current()?.textContent).toBe('I dag');
    expect(current()?.closest('button')?.hasAttribute('data-selected')).toBe(false);
    await user.click(screen.getByText('Uge'));
    const headings = within(screen.getByRole('group', {name: 'Åbn dag'})).getAllByRole('button');
    expect(current()).toBe(headings[1]);
    expect(headings.map(node => node.textContent)).toEqual([
      'Man 14', 'I dag', 'Ons 16', 'Tor 17', 'Fre 18', 'Lør 19', 'Søn 20',
    ]);
    expect(headings.filter(node => node.getAttribute('aria-current') === 'date')).toEqual([headings[1]]);
    const rows = [...document.querySelectorAll('#tasks-week [data-person]')];
    expect(rows.map(node => node.getAttribute('data-person'))).toEqual(['Ida', 'Emil', 'Oscar', 'Alma']);
    for (const row of rows) {
      expect(row.querySelectorAll('button')).toHaveLength(7);
      expect(row.querySelector('[aria-current="date"]')?.getAttribute('aria-label')).toContain('Tirsdag');
    }
    await user.click(screen.getByRole('button', {name: 'Ons 16'}));
    expect(screen.getByText('Ons 16').closest('button')?.hasAttribute('data-selected')).toBe(true);
    expect(document.querySelector('#tasks-day [data-person][data-selected]')).toBeNull();
    await user.click(screen.getByText('Uge'));
    expect(screen.queryByText('Ledig')).toBeNull();
    await user.click(screen.getByRole('button', {name: /^Ida · Tirsdag/}));
    expect(current()?.closest('button')?.hasAttribute('data-selected')).toBe(true);
    expect(await screen.findByRole('button', {name: 'Klar · Dæk bord'})).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it('shows six chores for a person in a week cell, what is left first, and counts the rest', async () => {
    const user = userEvent.setup();
    const chores = (names: string[], day: number, done: string[] = []) => names.map((what, i) => ({
      ...job, id: String(day) + i.toString(16).padStart(31, '0'), what, day, done: done.includes(what),
    }));
    const long = 'Tøm opvaskemaskinen og sæt det hele på plads bagefter'.slice(0, 50).trim();
    const {push} = mount(false, [
      ...chores(['Skrald', 'Opvask', 'Støvsug', 'Ryd op', 'Køb ind', 'Vasketøj'], 1, ['Skrald']),
      ...chores(['Et', 'To', 'Tre', 'Fire', 'Fem', 'Seks', 'Syv', 'Otte'], 2, ['Et']),
      ...chores([long, 'Skrald'], 3),
    ]);
    await user.click(await screen.findByRole('button', {name: /^Pligter, 5 tilbage/}));
    await user.click(screen.getByText('Uge'));
    const cell = (day: string) => screen.getByRole('button', {name: new RegExp('^Ida · ' + day)});
    const lines = (day: string) => [...cell(day).children].map(node => node.textContent);
    expect(lines('Tirsdag')).toEqual(['Opvask', 'Støvsug', 'Ryd op', 'Køb ind', 'Vasketøj', 'Skrald']);
    expect(cell('Tirsdag').lastElementChild?.className).toContain('line-through');
    expect(lines('Onsdag')).toEqual(['To', 'Tre', 'Fire', 'Fem', 'Seks', '+3 flere']);
    expect(cell('Onsdag').getAttribute('aria-label')).toContain('To, Tre, Fire, Fem, Seks, Syv, Otte, Et');
    expect(cell('Torsdag').getAttribute('aria-label')).toContain(long);
    // A notice makes every row lower: fewer are shown, and the count says so.
    push({broken: true});
    await screen.findByText(/Kunne ikke hente pligterne/);
    expect(lines('Tirsdag')).toEqual(['Opvask', 'Støvsug', 'Ryd op', 'Køb ind', '+2 flere']);
  });

  it('opens a person from the week and assigns several dates in one save', async () => {
    const user = userEvent.setup();
    const {save} = mount(true);
    await user.click(await screen.findByRole('button', {name: /^Pligter, Ingen pligter/}));
    await user.click(screen.getByText('Uge'));
    await user.click(screen.getByRole('button', {name: /^Oscar · Onsdag/}));
    await user.click(screen.getByRole('button', {name: 'Ny pligt'}));
    const sheet = within(await screen.findByRole('dialog'));
    await user.type(sheet.getByLabelText('Opgave'), 'Pak taske');
    await user.click(sheet.getByText('Tid og dage'));
    await user.click(sheet.getByRole('button', {name: /^Fredag/}));
    await user.click(sheet.getByRole('button', {name: 'Tilføj på 2 dage'}));
    await waitFor(() => { expect(save).toHaveBeenCalledWith(expect.objectContaining({
      op: 'add', what: 'Pak taske', days: [2, 4], who: 1, when: 'I løbet af dagen',
    })); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', {name: 'Åbn pligt · Pak taske · Oscar'})).toBeTruthy();
  });

  it('transfers the same task, then returns it to the previous person', async () => {
    const user = userEvent.setup();
    const {save} = mount();
    await user.click(await screen.findByRole('button', {name: /^Pligter, 1 tilbage/}));
    await user.click(screen.getByRole('button', {name: 'Åbn pligt · Dæk bord · Ida'}));
    await user.click(screen.getByRole('button', {name: 'Alma'}));
    await user.click(await screen.findByRole('button', {name: 'Åbn pligt · Dæk bord · Alma'}));
    await user.click(await screen.findByRole('button', {name: /Fortryd flytning · Tilbage til Ida/}));
    await screen.findByRole('button', {name: 'Åbn pligt · Dæk bord · Ida'});
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('does not delete a task that another client removed while confirming', async () => {
    const user = userEvent.setup();
    const {save, removeElsewhere} = mount();
    await user.click(await screen.findByRole('button', {name: /^Pligter, 1 tilbage/}));
    await user.click(await screen.findByRole('button', {name: /Åbn pligt · Dæk bord/}));
    await user.click(screen.getByRole('button', {name: 'Fjern pligt'}));
    removeElsewhere();
    await screen.findByText(/Pligten er ændret eller fjernet/);
    expect(screen.queryByRole('button', {name: 'Fjern denne pligt'})).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
});

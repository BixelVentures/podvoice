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

function mount(empty = false) {
  const fake = createFakeHass();
  let jobs = empty ? [] : [job];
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
  return {save, removeElsewhere: () => {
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

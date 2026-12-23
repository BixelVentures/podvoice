import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import {touchClock} from '../../lib/hooks/clock';
import {transport} from '../../lib/ha/transport';
import {resetTapGuard} from '../../ui';
import {currentScreen, resetNav, useNav} from '../nav';
import {TasksScreen} from './Tasks';
import {TaskWidget} from './tasks-tile';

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
    // Too long even for two lines: it may glide. What is done never does, and what fits two lines stands on two.
    const glides = (day: string) => [...cell(day).querySelectorAll('[class*="group/glide"]')].map(el => el.textContent);
    expect(glides('Torsdag')).toEqual([long]);
    expect(glides('Tirsdag')).not.toContain('Skrald');
    expect(glides('Tirsdag')).toContain('Opvask');
    // A notice makes every row lower: fewer are shown, and the count says so.
    push({broken: true});
    await screen.findByText(/Kunne ikke hente pligterne/);
    expect(lines('Tirsdag')).toEqual(['Opvask', 'Støvsug', 'Ryd op', 'Køb ind', '+2 flere']);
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

// »Ny pligt« against the shared fake household (lib/ha/fixtures/tasks.ts). Thursday, so the names say the day.
describe('Ny pligt', () => {
  beforeEach(() => {
    resetNav();
    resetTapGuard();
    vi.setSystemTime(new Date('2026-12-17T12:00:00Z'));
    touchClock();
  });
  afterEach(() => { vi.useRealTimers(); });

  async function open(person = 'Emil', day = 'Torsdag') {
    const fake = createFakeHass({onChange: transport.setHass});
    transport.setPanel(FAKE_PANEL);
    transport.setHass(fake.hass);
    transport.resync();
    render(<Providers><TaskWidget /><TasksScreen /></Providers>);
    const user = userEvent.setup();
    await screen.findByRole('button', {name: /^Pligter, 5 tilbage/});
    await user.click(screen.getByText('Uge'));
    await user.click(screen.getByRole('button', {name: new RegExp('^' + person + ' · ' + day)}));
    await user.click(screen.getByRole('button', {name: 'Ny pligt'}));
    const sheet = within(await screen.findByRole('dialog'));
    const sent = (type = 'podvoice/tasks_change') => fake.ws.filter(item => item.type === type);
    const tile = (name: string) => sheet.getByRole('button', {name});
    const pressed = (name: string) => tile(name).getAttribute('aria-pressed') === 'true';
    const names = () => [...document.querySelectorAll('[role=dialog] .grid-cols-2 button')].map(el => el.textContent);
    return {fake, user, sheet, sent, tile, pressed, names};
  }

  it('adds with one tap, stays open for more, and a second tap takes it back', async () => {
    const {fake, user, sheet, sent, tile, pressed, names} = await open();
    expect(names()).toEqual(['Skrald', 'Opvask', 'Støvsug', 'Dæk bord', 'Vasketøj', 'Ryd op']);
    expect(sheet.getByRole('button', {name: 'Emil'}).getAttribute('aria-pressed')).toBe('true');
    expect(sheet.queryByLabelText('Tidspunkt')).toBeNull();
    expect(sheet.queryByRole('button', {name: /^Tilføj/})).toBeNull();
    // HA is slow: the check mark does not wait for it, but it breathes until the chore is saved.
    const answer = fake.commands.get('podvoice/tasks_change');
    let release = () => { /* set below */ };
    const gate = new Promise<void>(resolve => { release = resolve; });
    fake.commands.set('podvoice/tasks_change', async msg => {
      await gate;
      return answer?.(msg);
    });
    await user.click(tile('Skrald'));
    expect(pressed('Skrald')).toBe(true);
    expect(tile('Skrald').querySelector('.animate-pv-pulse')).toBeTruthy();
    await user.click(tile('Opvask'));
    release();
    await waitFor(() => { expect(tile('Opvask').querySelector('.animate-pv-pulse')).toBeNull(); });
    expect(sent()).toMatchObject([
      {op: 'add', what: 'Skrald', who: 3, days: [3], when: 'I løbet af dagen'},
      {op: 'add', what: 'Opvask', who: 3, days: [3]},
    ]);
    expect(sent()[0]).not.toHaveProperty('repeat');
    await user.click(tile('Skrald'));
    expect(pressed('Skrald')).toBe(false);
    expect(pressed('Opvask')).toBe(true);
    await waitFor(() => { expect(sent()).toHaveLength(3); });
    // Another person has not been given it.
    await user.click(sheet.getByRole('button', {name: 'Ida'}));
    expect(pressed('Opvask')).toBe(false);
    await user.click(sheet.getByRole('button', {name: 'Luk'}));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(screen.getByRole('button', {name: 'Åbn pligt · Opvask · Emil'})).toBeTruthy();
    expect(screen.queryByRole('button', {name: 'Åbn pligt · Skrald · Emil'})).toBeNull();
  });

  it('takes a tap taken back before HA answered away again, once it is there', async () => {
    const {user, sent, tile, pressed} = await open();
    await user.dblClick(tile('Skrald'));
    expect(pressed('Skrald')).toBe(false);
    await waitFor(() => { expect(sent().map(item => item.op)).toEqual(['add', 'delete']); });
    expect(String(sent()[1]?.taskId)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('says the shown day, repeats weekly or daily, and another choice replaces the one just made', async () => {
    const {user, sheet, sent, tile, pressed} = await open('Emil', 'Fredag');
    const often = within(sheet.getByRole('radiogroup', {name: 'Hvor tit'}));
    expect(often.getAllByRole('radio').map(el => el.textContent)).toEqual(['Kun fredag', 'Hver fredag', 'Hver dag']);
    await user.click(often.getByText('Hver fredag'));
    await user.click(tile('Skrald'));
    await waitFor(() => { expect(tile('Skrald').querySelector('.animate-pv-pulse')).toBeNull(); });
    await user.click(often.getByText('Hver dag'));
    expect(pressed('Skrald')).toBe(false);
    await user.click(tile('Skrald'));
    await waitFor(() => { expect(sent()).toHaveLength(3); });
    expect(sent()).toMatchObject([
      {op: 'add', days: [4], repeat: 'weekly'}, {op: 'delete', repeat: 'future'},
      {op: 'add', days: [4], repeat: 'daily'},
    ]);
    await user.click(sheet.getByRole('button', {name: 'Luk'}));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    await user.click(screen.getByText('Uge'));
    const has = (day: string) =>
      screen.getByRole('button', {name: new RegExp('^Emil · ' + day)}).textContent.includes('Skrald');
    expect(['Mandag', 'Torsdag', 'Fredag', 'Lørdag', 'Søndag'].map(has)).toEqual([false, false, true, true, true]);
  });

  it('adds a written chore on Enter and gives it a tile that takes it back', async () => {
    const {user, sheet, sent, names, tile, pressed} = await open();
    const field = sheet.getByLabelText<HTMLInputElement>('Skriv en anden pligt');
    await user.type(field, '   {Enter}');
    expect(sent()).toHaveLength(0);
    // The field stands where the tiles were while the keyboard is up.
    expect(names()).toEqual([]);
    await user.clear(field);
    await user.type(field, 'Fodr katten{Enter}');
    expect(field.value).toBe('');
    expect(await sheet.findByText('Tilføjet · Fodr katten')).toBeTruthy();
    expect(sent()).toMatchObject([{op: 'add', what: 'Fodr katten', who: 3, days: [3]}]);
    act(() => { field.blur(); });
    expect(names().at(-1)).toBe('Fodr katten');
    expect(pressed('Fodr katten')).toBe(true);
    await user.click(tile('Fodr katten'));
    expect(pressed('Fodr katten')).toBe(false);
  });

  it('asks who before it adds, and keeps what was written', async () => {
    const {user, sheet, sent} = await open();
    await user.click(sheet.getByRole('button', {name: 'Luk'}));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    await user.click(screen.getByText('Uge'));
    await user.click(screen.getByRole('button', {name: 'I dag'}));
    await user.click(screen.getByRole('button', {name: 'Ny pligt'}));
    const again = within(await screen.findByRole('dialog'));
    await user.click(again.getByRole('button', {name: 'Skrald'}));
    expect(again.getByText('Vælg, hvem der skal gøre det')).toBeTruthy();
    await user.type(again.getByLabelText('Skriv en anden pligt'), 'Fodr katten{Enter}');
    expect(again.getByLabelText<HTMLInputElement>('Skriv en anden pligt').value).toBe('Fodr katten');
    expect(sent()).toHaveLength(0);
    await user.click(again.getByRole('button', {name: 'Ida'}));
    expect(again.queryByText('Vælg, hvem der skal gøre det')).toBeNull();
  });

  it('never shows a chore as added when HA refused it or is not there', async () => {
    const {fake, user, sheet, sent, tile, pressed} = await open();
    fake.commands.set('podvoice/tasks_change', () => {
      throw Object.assign(new Error('Changed'), {code: 'conflict'});
    });
    await user.click(tile('Skrald'));
    expect(await sheet.findByText('Pligterne er ændret. Tjek listen igen.')).toBeTruthy();
    expect(pressed('Skrald')).toBe(false);
    act(() => { fake.setConnected(false); });
    await user.click(tile('Opvask'));
    expect(pressed('Opvask')).toBe(false);
    expect(sheet.getByText('Forbind til Home Assistant for at gemme')).toBeTruthy();
    expect(sent()).toHaveLength(1);
  });

  it('»Ret« takes a suggestion off the family\'s list, never the chore, and writing it brings it back', async () => {
    const {user, sheet, sent, tile, names} = await open();
    await user.click(tile('Skrald'));
    await user.click(sheet.getByRole('button', {name: 'Ret'}));
    await user.click(sheet.getByRole('button', {name: 'Fjern Skrald fra listen'}));
    // The others stay where they are until »Færdig«, and no other everyday chore takes the place.
    expect(names()).toEqual(['Opvask', 'Støvsug', 'Dæk bord', 'Vasketøj', 'Ryd op']);
    await user.click(sheet.getByRole('button', {name: 'Færdig'}));
    expect(names()).toEqual(['Opvask', 'Støvsug', 'Dæk bord', 'Vasketøj', 'Ryd op']);
    const suggestions = () => sent('podvoice/tasks_suggestions').filter(item => 'hide' in item || 'show' in item);
    expect(suggestions()).toMatchObject([{hide: 'Skrald'}]);
    expect(sent()).toHaveLength(1);
    expect(screen.getByLabelText('Åbn pligt · Skrald · Emil')).toBeTruthy();

    await user.type(sheet.getByLabelText('Skriv en anden pligt'), 'skrald{Enter}');
    await waitFor(() => { expect(suggestions()).toMatchObject([{hide: 'Skrald'}, {show: 'skrald'}]); });
    act(() => { sheet.getByLabelText('Skriv en anden pligt').blur(); });
    await waitFor(() => { expect(names()).toContain('Skrald'); });
  });

  it('with every suggestion removed only the field is left, and offline removes none', async () => {
    const {fake, user, sheet, names} = await open();
    await user.click(sheet.getByRole('button', {name: 'Ret'}));
    act(() => { fake.setConnected(false); });
    await user.click(sheet.getByRole('button', {name: 'Fjern Skrald fra listen'}));
    expect(names()).toHaveLength(6);
    expect(sheet.getByText('Forbind til Home Assistant for at gemme')).toBeTruthy();
    act(() => { fake.setConnected(true); });
    await waitFor(() => { expect(sheet.queryByText('Forbind til Home Assistant for at gemme')).toBeNull(); });
    for (const name of names()) await user.click(sheet.getByRole('button', {name: `Fjern ${name} fra listen`}));
    await user.click(sheet.getByRole('button', {name: 'Færdig'}));
    expect(names()).toEqual([]);
    await waitFor(() => { expect(sheet.queryByRole('button', {name: 'Ret'})).toBeNull(); });
    expect(sheet.getByLabelText('Skriv en anden pligt')).toBeTruthy();
  });

  it('offers the family\'s own most used chores first, and fills a place with one of those', async () => {
    const {fake, user, sheet} = await open();
    let hidden = ['Opvask'];
    fake.commands.set('podvoice/tasks_suggestions', msg => {
      if (typeof msg.hide === 'string') hidden = [...hidden, msg.hide];
      return {used: ['Fodr katten', 'opvask', 'Lektier', 'Vand blomster', 'Køb ind', 'Slå græs', 'Vask bil'], hidden};
    });
    await user.click(sheet.getByRole('button', {name: 'Luk'}));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    act(() => { fake.setConnected(false); });
    act(() => { fake.setConnected(true); });
    await waitFor(() => {
      expect(screen.getByRole('button', {name: 'Ny pligt'}).hasAttribute('disabled')).toBe(false);
    });
    await user.click(screen.getByRole('button', {name: 'Ny pligt'}));
    const names = () =>
      [...document.querySelectorAll('[role=dialog] .grid-cols-2 button')].map(el => el.textContent);
    expect(names()).toEqual(['Fodr katten', 'Lektier', 'Vand blomster', 'Køb ind', 'Slå græs', 'Vask bil']);
    await user.click(screen.getByRole('button', {name: 'Ret'}));
    await user.click(screen.getByRole('button', {name: 'Fjern Lektier fra listen'}));
    await user.click(screen.getByRole('button', {name: 'Færdig'}));
    expect(names()).toEqual(['Fodr katten', 'Vand blomster', 'Køb ind', 'Slå græs', 'Vask bil']);
  });

  it('edits and removes a repeating chore for that day or from now on, and asks nothing else', async () => {
    const {user, sheet, sent, tile} = await open();
    await user.click(sheet.getByText('Hver dag'));
    await user.click(tile('Skrald'));
    await user.click(sheet.getByRole('button', {name: 'Luk'}));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    await user.click(screen.getByRole('button', {name: 'Åbn pligt · Skrald · Emil'}));
    const chore = within(await screen.findByRole('dialog'));
    expect(chore.getByText(/Torsdag 17\. dec\. · Hver dag/)).toBeTruthy();
    await user.click(chore.getByRole('button', {name: 'Ret pligt'}));
    const name = chore.getByLabelText('Opgave');
    await user.clear(name);
    await user.type(name, 'Skrald og pant');
    await user.click(chore.getByRole('button', {name: 'Alle fremover'}));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(sent().at(-1)).toMatchObject({op: 'update', repeat: 'future', changes: {what: 'Skrald og pant'}});
    await user.click(screen.getByText('Uge'));
    const cell = (day: string) => screen.getByRole('button', {name: new RegExp('^Emil · ' + day)});
    expect(cell('Søndag').textContent).toContain('Skrald og pant');
    await user.click(cell('Fredag'));
    await user.click(screen.getByRole('button', {name: 'Åbn pligt · Skrald og pant · Emil'}));
    const friday = within(await screen.findByRole('dialog'));
    await user.click(friday.getByRole('button', {name: 'Fjern pligt'}));
    expect(friday.getAllByRole('button').map(el => el.textContent || el.getAttribute('aria-label')))
      .toEqual(['Luk', 'Kun denne dag', 'Alle fremover']);
    await user.click(friday.getByRole('button', {name: 'Kun denne dag'}));
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    expect(sent().at(-1)).toMatchObject({op: 'delete'});
    expect(sent().at(-1)).not.toHaveProperty('repeat');
    await user.click(screen.getByText('Uge'));
    expect(cell('Fredag').textContent).not.toContain('Skrald');
    expect(cell('Lørdag').textContent).toContain('Skrald og pant');
  });
});

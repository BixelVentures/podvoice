// Hjem's Pligter widget, and which day and person the screen shows (a wall action opens one). The screen itself
// (Tasks.tsx) is not part of the page's start (panel/screen-chunks.ts).
import {create} from 'zustand';
import {useTasks} from '../../lib/ha/tasks';
import type {Job} from '../../lib/ha/tasks';
import {Widget} from '../../ui';
import {useNav} from '../nav';

export const count = (jobs: readonly Job[]) => jobs.filter(job => job.done).length;
export const progress = (jobs: readonly Job[]) => `${String(count(jobs))} af ${String(jobs.length)}`;

export interface View {
  mode: 'day' | 'week';
  date: string | null;
  person: number | null;
}
export const useView = create<View>(() => ({mode: 'day', date: null, person: null}));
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

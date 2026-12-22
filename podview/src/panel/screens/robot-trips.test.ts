import {describe, expect, it} from 'vitest';
import type {JournalItem, RobotCleaning} from '../../lib/ha/robot';
import type {TelemetryRow} from '../../lib/robot/observation';
import {careTasks, robotTrips} from './robot-cleaning';

const NOW = new Date(2026, 10, 19, 16, 0).getTime();
const at = (hour: number, minute = 0, day = 19) => new Date(2026, 10, day, hour, minute).getTime() / 1000;
const start = (id: string, time: number, more: Partial<JournalItem> = {}): JournalItem => ({id, source: 'panel',
  recordedAt: time, acceptedAt: time + 2, outcome: 'accepted', mapName: 'Stueplan', areaIds: ['a', 'b'],
  areaNames: ['Køkkenalrum', 'Stue'], repeat: 1, settings: {}, reusable: true, ...more});
const cleaning = (items: JournalItem[]) => ({entityId: 'vacuum.x', mapName: 'Stueplan',
  rooms: [{id: 'a', name: 'Køkkenalrum'}, {id: 'b', name: 'Stue'}, {id: 'c', name: 'Entré'}],
  journal: {status: 'observed', addon: 'observed', items}} as unknown as RobotCleaning);
const row = (key: string, value: number, unit: string | null = null) =>
  ({key, value, unit, updatedAt: 0, stale: false} as unknown as TelemetryRow);
const last = (began: number, ended: number) => [row('last_clean_start', began), row('last_clean_end', ended),
  row('cleaning_area', 12.5, 'm²'), row('cleaning_time', 10, 'min')];
const said = (items: JournalItem[], telemetry: TelemetryRow[]) =>
  robotTrips(cleaning(items), telemetry, NOW).map(trip => `${trip.title} | ${trip.detail}`);

describe('the robot\'s trips', () => {
  it('a start, its confirmation and its end are one line, with what the finished trip did', () => {
    expect(said([start('1', at(13, 54), {repeat: 2})], last(at(13, 55), at(14, 24))))
      .toEqual(['Køkkenalrum og Stue | I dag 13.54 · 2 gange · 12,5 m² · 10 min']);
  });

  it('only the newest finished trip says its area; a trip of every room is the whole floor', () => {
    const all = start('2', at(9, 0, 18), {areaIds: ['a', 'b', 'c'], areaNames: ['Køkkenalrum', 'Stue', 'Entré']});
    expect(said([start('1', at(13, 54)), all], last(at(13, 55), at(14, 24)))).toEqual([
      'Køkkenalrum og Stue | I dag 13.54 · 12,5 m² · 10 min',
      'Hele stueplan | I går 09.00',
    ]);
  });

  it('while a newer trip runs the counters are its own: the earlier one does not borrow them', () => {
    expect(said([start('1', at(15, 30))], last(at(15, 30), at(14, 24)))).toEqual(['Køkkenalrum og Stue | I dag 15.30']);
  });

  it('a start whose outcome is unknown says so, and never takes the finished trip\'s facts', () => {
    const [own, unknown] = said([start('1', at(13, 0), {outcome: 'unknown', acceptedAt: null})],
      last(at(13, 55), at(14, 24)));
    expect(own).toBe('Rengøring | I dag 13.55 · 12,5 m² · 10 min');
    expect(unknown).toBe('Køkkenalrum og Stue | I dag 13.00 · Ikke bekræftet');
  });
});

describe('maintenance as tasks', () => {
  it('says »Nu«, »Om under en time«, »Om 1 time«, and nothing to do when every part has long left', () => {
    expect(careTasks([row('sensor_time_left', -3, 'h'), row('filter_time_left', 0.2, 'h'),
      row('strainer_time_left', 1, 'h')]).tasks.map(task => `${task.title} ${task.when}`))
      .toEqual(['Rens sensorer Nu', 'Skift filter Om under en time', 'Skift dockfilter Om 1 time']);
    expect(careTasks([row('filter_time_left', 100, 'h'), row('main_brush_time_left', 142, 'h')]))
      .toEqual({tasks: [], later: 'Resten: 100 timer eller mere'});
  });
});

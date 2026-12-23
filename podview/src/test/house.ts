// A made-up house for the tests (a boat, so nobody takes it for a home). The family's own house is never in the
// repository: it is a file they choose in Home Assistant.
import type {HousePlan, Point} from '../lib/ha/house';

const box = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

export const BOAT: HousePlan = {
  schema_version: 1,
  storeys: [
    {name: 'Lastrum', outline: box(0, 0, 200, 300),
      rooms: [{name: 'Maskinrum', outline: box(0, 0, 200, 100)}, {name: 'Proviant', outline: box(0, 100, 120, 300)},
        // An L round the stairs, corners the other way round.
        {name: 'Kabys', outline: [[200, 100], [120, 100], [120, 300], [160, 300], [160, 220], [200, 220]]}],
      stairs: [box(160, 220, 200, 300)], openings: []},
    {name: 'Dækket', outline: box(0, 60, 200, 300),
      rooms: [{name: '<b>Styrehus</b>', outline: box(0, 60, 200, 160), label: [100, 110]}],
      stairs: [box(160, 220, 200, 300)], openings: [box(20, 180, 100, 280)]},
  ],
};

/** The boat with a car on the quay. */
export const PARKED: HousePlan = {...BOAT, car: {at: [100, -80], angle: 90, length: 110}};

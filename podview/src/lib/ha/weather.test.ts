import {describe, expect, it} from 'vitest';
import type {HassEntityState} from './hass';
import {weatherDto} from './weather';
import {weatherObservation} from '../../screens/weather/observation';
import {liveWeatherModel} from '../../screens/weather/view-model';

const NOW = Date.parse('2026-12-06T09:50:00+01:00');
const iso = (offsetMin: number) => new Date(NOW + offsetMin * 60_000).toISOString();
const entity = {
  entity_id: 'weather.forecast_hjem', state: 'fog', last_changed: iso(-50), last_updated: iso(-40),
  attributes: {temperature: 4, temperature_unit: '°C', wind_speed_unit: 'm/s', precipitation_unit: 'mm',
    attribution: 'Weather forecast from met.no'},
} as unknown as HassEntityState;
// The last pushes came 25 minutes ago: Met.no's forecast has not changed since.
const pushed = iso(-25);
const daily = {retrievedAt: pushed, rows: [{datetime: iso(-590), condition: 'fog', temperature: 5, templow: 1}]};
const hourly = {retrievedAt: pushed,
  rows: Array.from({length: 6}, (_, hour) => ({datetime: iso(10 + hour * 60), condition: 'fog', temperature: 4}))};

const model = (live: boolean) => {
  const dto = weatherDto(entity, daily, hourly, NOW, 'Mårslet', live);
  return liveWeatherModel(dto ? weatherObservation(dto) : null, {connected: true, readStatus: null, now: NOW});
};

describe('the forecast HA pushes is current while the link holds (the owner, 6 Dec)', () => {
  it('an unchanged forecast pushed 25 minutes ago still shows the hours, never »Opdateret«', () => {
    const shown = model(true);
    expect(shown.sourceStale).toBe(false);
    expect(shown.hours.length).toBeGreaterThan(0);
  });

  it('without the link the push is as old as it is', () => {
    expect(model(false).sourceStale).toBe(true);
  });
});

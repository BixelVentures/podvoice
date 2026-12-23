// The weather as the whole panel reads it (Hjem's widget, the topbar and Ro): the entity (the integration's option,
// else the first HA has) and its pushed forecasts, through the observation and view model in screens/weather. The
// screen itself (Weather.tsx) is not part of the page's start (panel/screen-chunks.ts).
import {useEffect, useMemo} from 'react';
import {create, useStore} from 'zustand';
import type {HassEntityState} from '../../lib/ha/hass';
import {UNAVAILABLE} from '../../lib/ha/hass';
import {formatDate} from '../../lib/format/date-format';
import {touchClock, useNow, useRefreshAt} from '../../lib/hooks/clock';
import {useForecast, useWeatherPlace, weatherDto} from '../../lib/ha/weather';
import {useCatalog, useEntity, useLink, usePanelConfig} from '../../lib/ha/transport';
import type {WeatherDetailModel} from '../../screens/weather/model';
import {weatherObservation} from '../../screens/weather/observation';
import {liveWeatherModel, weatherOverviewDetail} from '../../screens/weather/view-model';

const dayKey = (at: number) => Number.isFinite(at) ? formatDate(at, {timeZone: 'Europe/Copenhagen'}) : '';

// The day's high and low (»Højst 17° · lavest 9°«): HA's daily forecast for today, else today's hours in its hourly
// forecast with the temperature now; only when neither is known, the overview's own words.
export function todayRange(model: WeatherDetailModel, now: number): string {
  const range = weatherOverviewDetail(model);
  if (!model.current || model.current.range) return range;
  const today = dayKey(now);
  const temperatures = [
    Number.parseFloat(model.current.temperature.replace(',', '.').replace('−', '-')),
    ...model.hours.filter(hour => dayKey(Date.parse(hour.id)) === today)
      .map(hour => hour.temperatureNumber),
  ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (temperatures.length < 2) return range;
  const format = (value: number) => `${String(Math.round(value)).replace('-', '−')}°`;
  return `Højst ${format(Math.max(...temperatures))} · lavest ${format(Math.min(...temperatures))}`;
}

// The last reading of each weather entity this page saw (while HA could read it), kept for the page's life.
const lastWeather = create<{entities: Record<string, HassEntityState>}>(() => ({entities: {}}));

function useLastWeather(entityId: string | null, readable: HassEntityState | null): HassEntityState | null {
  useEffect(() => {
    if (readable) lastWeather.setState(state => ({entities: {...state.entities, [readable.entity_id]: readable}}));
  }, [readable]);
  return useStore(lastWeather, state => (entityId ? state.entities[entityId] ?? null : null));
}

export function resetLastWeather() {
  lastWeather.setState({entities: {}});
}

export function useHaWeather(): {model: WeatherDetailModel; entityId: string | null} {
  const {weather} = useCatalog();
  const chosen = usePanelConfig()?.weather_entity;
  // The option names an entity HA has; one that is gone (removed, renamed) falls back to the first one.
  const entityId = (typeof chosen === 'string' && weather.includes(chosen) ? chosen : weather[0]) ?? null;
  const live = useEntity(entityId);
  const link = useLink();
  // HA's weather entity that cannot be read now (unavailable, unknown: its integration is down or HA restarts) is a
  // read that failed: the last reading this page saw stays, as stale with its age (K-Fresh), and without one Vejr
  // says the weather could not be read (Vejr-Ukendt), never »no data yet«.
  const failed = !!live && UNAVAILABLE.has(live.state);
  const last = useLastWeather(entityId, failed ? null : live);
  const entity = failed ? last : live;
  const daily = useForecast(live, 'daily', link.generation);
  const hourly = useForecast(live, 'hourly', link.generation);
  // New data is judged by the time it arrived, never by an older clock.
  useEffect(() => {
    touchClock();
  }, [entity, daily.dataUpdatedAt, hourly.dataUpdatedAt]);
  const now = useNow();
  const place = useWeatherPlace(!!entityId);
  // Opening the page changes the advice subscription several times. Only rebuild the
  // hourly/daily forecast when its own input changes, never for a navigation commit.
  const model = useMemo(() => {
    const dto = weatherDto(entity, daily.data, hourly.data, now, place.data ?? '', link.connected && !failed);
    let observation = null;
    try {
      observation = dto ? weatherObservation(dto) : null;
    } catch {
      observation = null;
    }
    return liveWeatherModel(observation, {
      connected: link.connected,
      readStatus: failed ? 'error' : null,
      now,
    });
  }, [entity, daily.data, hourly.data, now, place.data, link.connected, failed]);
  useRefreshAt(model.refreshAt ?? null);
  if (!entityId) {
    return {
      entityId,
      model: {
        ...model,
        subtitle: 'Intet vejr',
        emptyTitle: 'Vejret er ikke sat op',
        emptyDetail: 'Tilføj vejret i Home Assistant (fx Met.no).',
        overviewStatus: 'Intet vejr',
      },
    };
  }
  return {model, entityId};
}

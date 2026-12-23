// Vejr on HA: the weather entity (the integration's option, else the first HA has) and its pushed forecasts, drawn
// by WeatherDetail (composed of the kit's A-Vejr pieces) through the observation and view model in screens/weather.
import {useNow, useRefreshAt} from '../../lib/hooks/clock';
import {ADVICE_WAIT_MS, useWeatherAdvice} from '../../lib/ha/weather';
import type {WeatherAdviceRead} from '../../lib/ha/weather';
import {useLink} from '../../lib/ha/transport';
import type {WeatherDetailModel} from '../../screens/weather/model';
import {WeatherDetail} from '../../screens/weather/WeatherDetail';
import {currentScreen, useNav} from '../nav';
import {todayRange, useHaWeather} from './weather-now';

export const ADVICE_UNAVAILABLE = 'Vejrrådet er ikke tilgængeligt lige nu.';

// The AI advice in A-Vejr's advice slot: a text that still holds stands with »AI« (it tones in over 240 ms). While a
// new one is made the last one stays, but steps back and says »Opdaterer«, so nobody reads it as the new one (owner,
// 23 Dec). On its way without any text, the pulsing bars (and the rule sentence leaves the title, as on the canvas); an unknown outcome without a text, the honest muted
// line. Without an AI (no key, no current weather), nothing changes: the slot holds the plain forecast line
// (WeatherDetail) and nothing claims to be AI.
export function withAdvice(model: WeatherDetailModel, advice: WeatherAdviceRead | null | undefined,
  now: number, asking = false): WeatherDetailModel {
  if (!advice || !model.current || model.sourceStale) return model;
  const waited = advice.pendingSince !== undefined && now - advice.pendingSince >= ADVICE_WAIT_MS;
  const underway = asking || (advice.status === 'pending' && !waited);
  if (advice.summary && advice.validUntil !== null && now < advice.validUntil * 1000)
    return {...model, summary: advice.summary, summaryKind: 'ai', summaryState: 'ready',
      summaryLabel: 'AI-råd baseret på vejrudsigten', conditionAdvice: '', adviceUntil: advice.validUntil * 1000,
      ...(underway ? {summaryUpdating: true} : {})};
  // The bars wait a bounded time (ADVICE_WAIT_MS), also when no read follows (the link dropped): then the slot's
  // plain line is back.
  if (advice.status === 'pending' && !waited)
    return {...model, summary: '', summaryKind: '', summaryState: 'pending', summaryLabel: 'Et vejrråd er på vej',
      conditionAdvice: ''};
  if (advice.status === 'error')
    return {...model, summary: ADVICE_UNAVAILABLE, summaryKind: '', summaryState: 'error', summaryLabel: ''};
  return model;
}

export function WeatherScreen() {
  const {model: read} = useHaWeather();
  const {connected} = useLink();
  const now = useNow();
  // Lazy: the advice is asked for only while Vejr is the screen shown, with current weather on it.
  const visible = useNav(state => currentScreen(state) === 'weather');
  const advice = useWeatherAdvice(visible, connected && !!read.current && !read.sourceStale);
  const model = withAdvice(read, advice.data, now, advice.isPlaceholderData && advice.isFetching);
  useRefreshAt(model.adviceUntil ?? null);
  const since = advice.data?.status === 'pending' ? advice.data.pendingSince : undefined;
  useRefreshAt(since === undefined ? null : since + ADVICE_WAIT_MS);
  // »Højst 5° · Lavest 4°«: today's daily range, else today's hours (the widget's own rule).
  const today = model.current ? todayRange(model, now) : '';
  const range = today.startsWith('Højst ') ? today.replace(' · lavest ', ' · Lavest ') : '';
  const shown = model.current && range ? {...model, current: {...model.current, range}} : model;
  return (
    // A-Vejr: the hero and »De næste dage« in the column, 32 apart; the whole column scrolls under the fixed player.
    <section id="weather-view" className="flex flex-col gap-8 pb-6" aria-labelledby="weather-title">
      <WeatherDetail model={shown} connected={connected} />
    </section>
  );
}

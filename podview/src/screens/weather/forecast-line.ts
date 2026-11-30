// The plain forecast line: what the advice slot says without an AI text (owner, 30 Nov: no AI, the plain forecast
// in the same slot). Only HA's own hours as Vejr lists them: rain from the hours' amounts, the span of their
// temperatures; nothing else is claimed. »Tørt de næste 12 timer, mellem 4° og 7°.« or »Regn fra kl. 14.00, mellem
// 4° og 7°.«; '' without hours.
import type {WeatherHour} from './model';

const RAIN_MM = 0.1;

const degrees = (value: number) => `${String(Math.round(value)).replace('-', '−')}°`;

function rainWords(hours: WeatherHour[]): string {
  const known = hours.filter(hour => hour.rainNumber !== null);
  if (!known.length) return '';
  const wet = hours.map(hour => (hour.rainNumber ?? 0) > RAIN_MM);
  const span = hours.length === 1 ? 'den næste time' : `de næste ${String(hours.length)} timer`;
  const first = wet.indexOf(true);
  if (first === -1) return `Tørt ${span}`;
  if (first > 0) return `Regn fra kl. ${hours[first]?.time ?? ''}`;
  const dry = wet.indexOf(false);
  return dry === -1 ? `Regn ${span}` : `Regn til kl. ${hours[dry]?.time ?? ''}`;
}

function temperatureWords(hours: WeatherHour[]): string {
  const values = hours.map(hour => hour.temperatureNumber)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  if (!values.length) return '';
  const low = Math.round(Math.min(...values));
  const high = Math.round(Math.max(...values));
  return low === high ? `omkring ${degrees(low)}` : `mellem ${degrees(low)} og ${degrees(high)}`;
}

export function forecastLine(hours: WeatherHour[]): string {
  if (!hours.length) return '';
  const rain = rainWords(hours);
  const temperature = temperatureWords(hours);
  if (rain && temperature) return `${rain}, ${temperature}.`;
  if (rain) return `${rain}.`;
  const span = hours.length === 1 ? 'Den næste time' : `De næste ${String(hours.length)} timer`;
  return temperature ? `${span} ${temperature}.` : '';
}

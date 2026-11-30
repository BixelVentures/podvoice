// The advice slot's plain forecast line without an AI text: only the hours' own rain and temperatures.
import assert from 'node:assert/strict';
import {test} from 'vitest';
import {forecastLine} from './forecast-line';
import type {WeatherHour} from './model';

const hour = (time: string, temperature: number | null, rain: number | null): WeatherHour => ({
  id: time, time, temperature: '', temperatureNumber: temperature, rainNumber: rain, condition: '', icon: null,
  rain: '', wind: '', windSpeed: '', windBearing: null,
});

test('dry hours say so with the span of their temperatures', () => {
  assert.equal(forecastLine([hour('14.00', 4.4, 0), hour('15.00', 6.6, 0), hour('16.00', 7, 0.05)]),
    'Tørt de næste 3 timer, mellem 4° og 7°.');
  assert.equal(forecastLine([hour('14.00', 5, 0)]), 'Tørt den næste time, omkring 5°.');
});

test('rain later, rain now until it stops, rain all along', () => {
  assert.equal(forecastLine([hour('14.00', 3, 0), hour('15.00', 2, 0.6)]), 'Regn fra kl. 15.00, mellem 2° og 3°.');
  assert.equal(forecastLine([hour('14.00', -1, 1), hour('15.00', -2, 0)]), 'Regn til kl. 15.00, mellem −2° og −1°.');
  assert.equal(forecastLine([hour('14.00', 3, 1), hour('15.00', 3, 2)]), 'Regn de næste 2 timer, omkring 3°.');
});

test('unknown rain claims nothing about it; no hours, no line', () => {
  assert.equal(forecastLine([hour('14.00', 3, null), hour('15.00', 5, null)]), 'De næste 2 timer mellem 3° og 5°.');
  assert.equal(forecastLine([hour('14.00', null, 0)]), 'Tørt den næste time.');
  assert.equal(forecastLine([]), '');
});

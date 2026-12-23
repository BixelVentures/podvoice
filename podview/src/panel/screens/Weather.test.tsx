// Vejr's place on the HA panel: podvoice.weather_place (the add-on's podview_weather_city, else HA's location name,
// else the home zone), never the weather entity's friendly name (»Forecast Hjem«).
import {act, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {fakeWeatherAdvice, fakeWeatherPlace, resetFakeWeatherAdvice} from '../../lib/ha/fixtures/addon';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {queryClient} from '../../lib/query/client';
import {resetNav, useNav} from '../nav';
import {NO_WEATHER_TEXT, Shell} from '../Shell';
import {ADVICE_WAIT_MS} from '../../lib/ha/weather';
import type {WeatherDetailModel} from '../../screens/weather/model';
import {withAdvice} from './Weather';
import {resetLastWeather} from './weather-now';

function mount(open = true) {
  const fake = createFakeHass({confirmMs: 20});
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  render(
    <Providers>
      <Shell />
    </Providers>,
  );
  if (open) {
    act(() => {
      useNav.getState().push('weather');
    });
  }
  return fake;
}

const place = () => document.getElementById('weather-title')?.textContent;

describe('Vejr’s place', () => {
  beforeEach(() => {
    resetNav();
    queryClient.clear();
  });
  afterEach(() => {
    Object.assign(fakeWeatherPlace, {name: 'Mårslet', source: 'configured_label'});
  });

  it('names the place the add-on was given (»Mårslet«), read once; never the entity’s »Forecast Hjem«', async () => {
    const fake = mount();
    await waitFor(() => {
      expect(place()).toBe('Mårslet');
    });
    expect(screen.queryByText(/Forecast/)).toBeNull();
    expect(fake.calls.filter(call => call.service === 'weather_place')).toHaveLength(1);
    // A configured label is not found automatically: no GeoNames credit.
    expect(screen.queryByText(/GeoNames/)).toBeNull();
  });

  it('HA’s own place stands in when the add-on names none', async () => {
    Object.assign(fakeWeatherPlace, {name: 'Tranbjerg', source: 'ha_location_name'});
    mount();
    await waitFor(() => {
      expect(place()).toBe('Tranbjerg');
    });
  });

  it('with no place at all the hero says »Vejr«, still never the entity’s name', async () => {
    Object.assign(fakeWeatherPlace, {name: '', source: 'none'});
    const fake = mount();
    await waitFor(() => {
      expect(fake.calls.some(call => call.service === 'weather_place')).toBe(true);
    });
    await waitFor(() => {
      expect(place()).toBe('Vejr');
    });
    expect(screen.queryByText(/Forecast/)).toBeNull();
  });
});

// A-Vejr's AI advice (DECISIONS §9): podvoice.weather_advice, lazy, started once per visit, faded in; honest without.
describe('Vejr’s AI advice', () => {
  const tag = () => document.querySelector('[data-weather=ai]')?.textContent;
  const advice = (fake: ReturnType<typeof createFakeHass>) =>
    fake.calls.filter(call => call.service === 'weather_advice');
  beforeEach(() => {
    resetNav();
    queryClient.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetFakeWeatherAdvice();
  });

  it('is never asked for while Vejr is not shown (Hjem is not a reason to pay for advice)', async () => {
    const fake = mount(false);
    await waitFor(() => {
      expect(fake.calls.length).toBeGreaterThan(0);
    });
    expect(advice(fake)).toHaveLength(0);
  });

  it('starts once on the visit and shows the sentence as AI, without the rule sentence in the title', async () => {
    const fake = mount();
    await waitFor(() => {
      expect(screen.getByText(fakeWeatherAdvice.summary)).toBeTruthy();
    });
    expect(screen.getByLabelText(`AI-råd baseret på vejrudsigten: ${fakeWeatherAdvice.summary}`)).toBeTruthy();
    expect(advice(fake).map(call => call.data)).toEqual([{start: true}]);
  });

  it('keeps the demo advice consistent with the rolling hourly forecast', async () => {
    mount();
    const hours = within(await screen.findByRole('list', {name: /^Vejret de næste timer/}));
    expect(hours.getAllByText('6°').length).toBeGreaterThan(0);
    expect(hours.getAllByText('10°').length).toBeGreaterThan(0);
    const sentence = await screen.findByLabelText(/^AI-råd baseret på vejrudsigten:/);
    expect(sentence.textContent).toContain('6–10 °C');
  });

  it('on its way it holds its place with the pulsing bars, then reads until it is ready', async () => {
    fakeWeatherAdvice.pendingReads = 1;
    const fake = mount();
    await waitFor(() => {
      expect(screen.getByRole('status', {name: 'Et vejrråd er på vej'})).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByText(fakeWeatherAdvice.summary)).toBeTruthy();
    }, {timeout: 4000});
    expect(advice(fake).map(call => call.data)).toEqual([{start: true}, {start: false}]);
  });

  // Owner, 30 Nov: the cached text shows at once and is never blanked while a new one is made.
  it('while a new text is made the last one stands with »AI«, no bars, then the new one replaces it', async () => {
    Object.assign(fakeWeatherAdvice, {pendingReads: 1, last: 'Paraplyen kan blive hjemme i dag.'});
    mount();
    await waitFor(() => {
      expect(screen.getByText('Paraplyen kan blive hjemme i dag.')).toBeTruthy();
    });
    expect(screen.queryByRole('status', {name: 'Et vejrråd er på vej'})).toBeNull();
    // Owner, 23 Dec: nobody should read the old sentence as the new one.
    expect(tag()).toBe('Opdaterer');
    await waitFor(() => {
      expect(screen.getByText(fakeWeatherAdvice.summary)).toBeTruthy();
    }, {timeout: 4000});
    expect(tag()).toBe('AI');
  });

  it('the next visit shows the last text at once, also while its own answer is still on its way', async () => {
    mount();
    await waitFor(() => {
      expect(screen.getByText(fakeWeatherAdvice.summary)).toBeTruthy();
    });
    act(() => {
      useNav.getState().back();
    });
    fakeWeatherAdvice.pendingReads = 5;
    act(() => {
      useNav.getState().push('weather');
    });
    expect(screen.getByText(fakeWeatherAdvice.summary)).toBeTruthy();
    // From the very first frame, before anyone has answered.
    expect(tag()).toBe('Opdaterer');
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(screen.getByText(fakeWeatherAdvice.summary)).toBeTruthy();
    expect(screen.queryByRole('status', {name: 'Et vejrråd er på vej'})).toBeNull();
  });

  // Owner, 2 Dec: yesterday's note stood when Vejr opened. A text past its day part is never shown: the slot waits.
  it('a text whose day part has ended is not shown on the next visit; the slot waits for the new one', async () => {
    mount();
    await waitFor(() => {
      expect(screen.getByText(fakeWeatherAdvice.summary)).toBeTruthy();
    });
    act(() => {
      useNav.getState().back();
    });
    // The day part ends on the clock, not by waiting: a text that lives one second is gone before a busy machine draws it.
    vi.useFakeTimers({toFake: ['Date'], now: Date.now() + 901_000});
    Object.assign(fakeWeatherAdvice, {pendingReads: 5, validFor: 900});
    act(() => {
      useNav.getState().push('weather');
    });
    expect(screen.queryByText(fakeWeatherAdvice.summary)).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('status', {name: 'Et vejrråd er på vej'})).toBeTruthy();
    });
  });

  it('an expired text the add-on carries while it makes a new one is not shown either', async () => {
    Object.assign(fakeWeatherAdvice, {pendingReads: 5, last: 'Gårsdagens råd.', validFor: -60});
    mount();
    await waitFor(() => {
      expect(screen.getByRole('status', {name: 'Et vejrråd er på vej'})).toBeTruthy();
    });
    expect(screen.queryByText('Gårsdagens råd.')).toBeNull();
  });

  it('an unknown outcome is said plainly and never retried; no AI means no AI claim', async () => {
    fakeWeatherAdvice.status = 'error';
    const fake = mount();
    await waitFor(() => {
      expect(screen.getByText('Vejrrådet er ikke tilgængeligt lige nu.')).toBeTruthy();
    });
    await new Promise(resolve => setTimeout(resolve, 1700));
    expect(advice(fake)).toHaveLength(1);
    act(() => {
      useNav.getState().back();
    });
    resetNav();
    queryClient.clear();
    fakeWeatherAdvice.status = 'unavailable';
    mount();
    await waitFor(() => {
      expect(place()).toBe('Mårslet');
    });
    expect(screen.queryByText('AI')).toBeNull();
    expect(screen.queryByText('Vejrrådet er ikke tilgængeligt lige nu.')).toBeNull();
  });
});

// Vejr-Ukendt: a weather entity HA cannot read is a failed read, never »no data yet»; the last reading stays as stale.
describe('Vejr when HA cannot read the weather', () => {
  beforeEach(() => {
    resetNav();
    queryClient.clear();
    resetLastWeather();
  });

  function mountLive(before?: (fake: FakeHass) => void) {
    let own: FakeHass | null = null;
    own = createFakeHass({confirmMs: 20, onChange: hass => {
      if (!own) return;
      act(() => {
        transport.setHass(hass);
      });
    }});
    before?.(own);
    transport.setPanel(FAKE_PANEL);
    transport.setHass(own.hass);
    transport.resync();
    render(
      <Providers>
        <Shell />
      </Providers>,
    );
    return own;
  }
  const hero = () => document.querySelector<HTMLElement>('[data-weather-state]');

  it('the last reading stays, marked stale, when the entity becomes unavailable', async () => {
    const fake = mountLive();
    act(() => {
      useNav.getState().push('weather');
    });
    await waitFor(() => {
      expect(hero()?.getAttribute('data-weather-state')).toBe('current');
    });
    const temperature = hero()?.querySelector('[data-weather="temperature"]')?.textContent;
    expect(temperature).not.toBe('—');
    act(() => {
      fake.patch('weather.forecast_hjem', 'unavailable');
    });
    await waitFor(() => {
      expect(hero()?.getAttribute('data-weather-state')).toBe('stale');
    });
    expect(hero()?.querySelector('[data-weather="temperature"]')?.textContent).toBe(temperature);
  });

  it('without any reading it says it could not be read, and the topbar weather still opens Vejr', async () => {
    mountLive(fake => {
      fake.patch('weather.forecast_hjem', 'unavailable');
    });
    const key = await screen.findByRole('button', {name: `Vejr: —, ${NO_WEATHER_TEXT}`});
    act(() => {
      key.click();
    });
    await waitFor(() => {
      expect(hero()?.getAttribute('data-weather-state')).toBe('empty');
    });
    expect(screen.getAllByText('Vejret kunne ikke hentes').length).toBeGreaterThan(0);
  });

  it('the bars never stay: past the bounded wait the rule sentence is back, also without another read', () => {
    const model = {current: {temperature: '1°', condition: 'Skyet', icon: 'cloudy', range: ''}, sourceStale: false,
      summary: '', summaryState: null, conditionAdvice: 'Overvej en varm jakke.'} as unknown as WeatherDetailModel;
    const at = 1_000_000;
    const pending = {status: 'pending', summary: null, validUntil: null, pendingSince: at} as const;
    expect(withAdvice(model, pending, at + 1000).summaryState).toBe('pending');
    const later = withAdvice(model, pending, at + ADVICE_WAIT_MS);
    expect(later.summaryState).toBeNull();
    expect(later.conditionAdvice).toBe('Overvej en varm jakke.');
  });
});

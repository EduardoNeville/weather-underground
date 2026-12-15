// Free stand-in for the 10 paid weather-underground endpoints. Each row is a
// native handler over the same public TWC endpoints www.wunderground.com calls
// from its own pages (see BRIEF.md), so there is no key and no payment.
import * as airportBatch from './endpoints/get_airport_temperature_updates_batch.mjs';
import * as currentWeather from './endpoints/get_current_weather.mjs';
import * as forecast from './endpoints/get_forecast.mjs';
import * as historicalAirport from './endpoints/get_historical_airport.mjs';
import * as dailyMaxima from './endpoints/get_historical_airport_daily_maxima.mjs';
import * as temperatureSeries from './endpoints/get_historical_airport_temperature_series.mjs';
import * as monthlyObservations from './endpoints/get_monthly_observations.mjs';
import * as pwsHourlyHistory from './endpoints/get_pws_hourly_history.mjs';
import * as search from './endpoints/search.mjs';
import * as searchNearbyStations from './endpoints/search_nearby_stations.mjs';

export const PROVIDER = {
  id: 'weather-underground',
  name: 'Weather Underground',
  description:
    'Forecasts and historical weather from airport and personal weather stations worldwide, read from the public TWC endpoints wunderground.com itself calls. Keyless, no SLA.',
  url: 'https://www.wunderground.com',
  docs_url: 'https://www.wunderground.com',
};

// BRIEF order: the order of the spec sections in BRIEF.md.
const MODULES = [
  airportBatch,
  currentWeather,
  forecast,
  historicalAirport,
  dailyMaxima,
  temperatureSeries,
  monthlyObservations,
  pwsHourlyHistory,
  search,
  searchNearbyStations,
];

// Same row id the paid catalog uses, with the free-provider prefix Openoid adds.
export const rowId = (id) => `weather-underground--~${id}`;

export const ENDPOINTS = MODULES.map((m) => {
  const id = rowId(m.id);
  return {
    id,
    provider: PROVIDER.id,
    name: m.name,
    description: m.description,
    price_micros: 0,
    category: 'data',
    tags: m.tags,
    handler: id,
    input: m.input,
  };
});

export const HANDLERS = Object.fromEntries(MODULES.map((m) => [rowId(m.id), m.handler]));

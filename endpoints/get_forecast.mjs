// 7-day daily + 2-day hourly forecast for one coordinate. The upstream keeps
// daily and hourly on separate v3 paths, so this endpoint is two requests.
import { twcGet, bad, unitsOf } from '../lib/twc.mjs';

export const id = 'get_forecast';
export const name = 'Get forecast';
export const description =
  'Retrieve 7-day daily and 2-day hourly weather forecasts for a latitude/longitude. Daily includes temperature ranges, precipitation, moon/sun times and narrative summaries with daypart breakdowns; hourly includes temperature, precipitation chance, wind, UV and weather phrases.';
export const tags = ['weather'];
export const input = {
  additionalProperties: false,
  type: 'object',
  properties: {
    lon: {
      description: 'Longitude of the location.',
      type: 'number',
    },
    units: {
      description: "Unit system: 'm' for metric, 'e' for english/imperial.",
      type: 'string',
    },
    lat: {
      description: 'Latitude of the location.',
      type: 'number',
    },
  },
  required: ['lat', 'lon'],
};

function coordinate(value, name, min, max) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
    throw bad(`${name} must be a number between ${min} and ${max}`);
  }
  return n;
}

// Upstream sends "2026-12-14T08:00:00-0500"; ISO 8601 wants the offset colon.
const isoLocal = (s) => (typeof s === 'string' ? s.replace(/([+-])(\d{2})(\d{2})$/, '$1$2:$3') : undefined);
const isoUtc = (epoch) => (typeof epoch === 'number' ? new Date(epoch * 1000).toISOString() : undefined);
const dateOf = (s) => (typeof s === 'string' ? s.slice(0, 10) : undefined);

const column = (source, key) => (Array.isArray(source?.[key]) ? source[key] : null);
const lengthOf = (source, key) => column(source, key)?.length ?? 0;

// Transpose one index of the parallel arrays; absent or out-of-range columns
// are omitted instead of emitted as undefined.
function buildRow(source, index, fields) {
  const out = {};
  for (const [key, spec] of Object.entries(fields)) {
    const [from, transform] = Array.isArray(spec) ? spec : [spec];
    const value = transform ? transform(column(source, from)?.[index]) : column(source, from)?.[index];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const DAILY_FIELDS = {
  date: ['validTimeLocal', dateOf],
  day_of_week: 'dayOfWeek',
  temperature_max: 'temperatureMax',
  temperature_min: 'temperatureMin',
  precipitation_total: 'qpf',
  narrative: 'narrative',
  sunrise: ['sunriseTimeLocal', isoLocal],
  sunset: ['sunsetTimeLocal', isoLocal],
  moonrise: ['moonriseTimeLocal', isoLocal],
  moonset: ['moonsetTimeLocal', isoLocal],
  moon_phase: 'moonPhase',
  moon_phase_day: 'moonPhaseDay',
};

const DAYPART_FIELDS = {
  name: 'daypartName',
  phrase: 'wxPhraseLong',
  phrase_short: 'wxPhraseShort',
  narrative: 'narrative',
  precip_chance: 'precipChance',
  precip_type: 'precipType',
  precipitation_total: 'qpf',
  temperature: 'temperature',
  relative_humidity: 'relativeHumidity',
  wind_speed: 'windSpeed',
  wind_direction: 'windDirection',
  wind_direction_compass: 'windDirectionCardinal',
  wind_phrase: 'windPhrase',
  uv_index: 'uvIndex',
  uv_description: 'uvDescription',
  cloud_cover: 'cloudCover',
};

const HOURLY_FIELDS = {
  time: ['validTimeLocal', isoLocal],
  time_utc: ['validTimeUtc', isoUtc],
  day_or_night: 'dayOrNight',
  temperature: 'temperature',
  feels_like: 'temperatureFeelsLike',
  dew_point: 'temperatureDewPoint',
  relative_humidity: 'relativeHumidity',
  precipitation_chance: 'precipChance',
  precipitation_type: 'precipType',
  precipitation_total: 'qpf',
  wind_speed: 'windSpeed',
  wind_gust: 'windGust',
  wind_direction: 'windDirection',
  wind_direction_compass: 'windDirectionCardinal',
  uv_index: 'uvIndex',
  uv_description: 'uvDescription',
  cloud_cover: 'cloudCover',
  visibility: 'visibility',
  phrase: 'wxPhraseLong',
};

// Daily precipitation chance only exists per daypart; the day's value is the
// higher of its two halves.
function dailyPrecipChance(dayparts) {
  const chances = dayparts.map((d) => d.precip_chance).filter((v) => typeof v === 'number');
  return chances.length ? Math.max(...chances) : undefined;
}

export async function handler(raw) {
  const lat = coordinate(raw?.lat, 'lat', -90, 90);
  const lon = coordinate(raw?.lon, 'lon', -180, 180);
  const units = unitsOf(raw?.units);
  const geocode = `${lat},${lon}`;

  const [dailyDoc, hourlyDoc] = await Promise.all([
    twcGet('/v3/wx/forecast/daily/7day', { geocode, units, language: 'en-US' }),
    twcGet('/v3/wx/forecast/hourly/2day', { geocode, units, language: 'en-US' }),
  ]);

  // daypart[0] holds both halves of every day back to back (day, night).
  const daypartDoc = Array.isArray(dailyDoc?.daypart) ? dailyDoc.daypart[0] : null;
  const dailyCount = Math.min(7, lengthOf(dailyDoc, 'validTimeLocal'));
  const daily = [];
  for (let i = 0; i < dailyCount; i += 1) {
    const dayparts = [];
    for (const j of [i * 2, i * 2 + 1]) {
      const daypart = buildRow(daypartDoc, j, DAYPART_FIELDS);
      if (Object.keys(daypart).length) dayparts.push(daypart);
    }
    const row = buildRow(dailyDoc, i, DAILY_FIELDS);
    const chance = dailyPrecipChance(dayparts);
    if (chance !== undefined) row.precip_chance = chance;
    row.dayparts = dayparts;
    daily.push(row);
  }

  const hourly = [];
  const hourlyCount = Math.min(48, lengthOf(hourlyDoc, 'validTimeLocal'));
  for (let i = 0; i < hourlyCount; i += 1) hourly.push(buildRow(hourlyDoc, i, HOURLY_FIELDS));

  return { latitude: lat, longitude: lon, units, daily, hourly };
}

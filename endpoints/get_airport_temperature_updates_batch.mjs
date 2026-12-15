// Incremental multi-station airport temperature batch.
// One upstream request per station, because the v1 history endpoint only accepts
// whole station-LOCAL days; the exact since/through UTC bounds are enforced here.
import { historical, ToolError, bad, requireString, assertTimeZone, num, localDate } from '../lib/twc.mjs';

export const id = 'get_airport_temperature_updates_batch';
export const name = 'Airport temperature updates (batch)';
export const description =
  'Incremental batch fetch of airport temperature observations across multiple global stations. Returns only rows with observed_at_utc strictly after since_utc and at or before through_utc (window up to 30 hours); stations are fetched independently, so one failed station does not fail the batch.';
export const tags = ['weather'];

export const input = {
  additionalProperties: false,
  type: 'object',
  required: ['since_utc', 'stations', 'through_utc'],
  properties: {
    stations: {
      description:
        'JSON array of station objects, each with station_id (ICAO code), country_code (two-letter ISO), and timezone_name (IANA). Example: [{"station_id":"KJFK","country_code":"US","timezone_name":"America/New_York"}].',
      type: 'string',
    },
    since_utc: {
      description:
        'ISO-8601 UTC timestamp. Only observations with observed_at_utc strictly after this value are returned. Supports up to 30-hour lookback from through_utc.',
      type: 'string',
    },
    through_utc: {
      description: 'ISO-8601 UTC timestamp. Upper bound (inclusive) for observations returned.',
      type: 'string',
    },
  },
};

const MAX_STATIONS = 200;
const MAX_WINDOW_MS = 30 * 60 * 60 * 1000;
const CONCURRENCY = 6;

function parseStations(raw) {
  const text = requireString(raw, 'stations', { max: 40_000 });
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw bad('stations must be a JSON array of station objects');
  }
  if (!Array.isArray(parsed)) throw bad('stations must be a JSON array of station objects');
  if (parsed.length === 0) throw bad('stations must contain at least one station');
  if (parsed.length > MAX_STATIONS) throw bad(`stations accepts at most ${MAX_STATIONS} entries per request`);

  const unique = new Map();
  for (const [i, el] of parsed.entries()) {
    if (!el || typeof el !== 'object' || Array.isArray(el)) throw bad(`stations[${i}] must be an object`);
    const stationId = requireString(el.station_id, `stations[${i}].station_id`, { max: 16 }).toUpperCase();
    const countryCode = requireString(el.country_code, `stations[${i}].country_code`, { max: 2 }).toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) throw bad(`stations[${i}].country_code must be a two-letter ISO country code`);
    const timeZone =
      el.timezone_name === undefined || el.timezone_name === null || el.timezone_name === ''
        ? null
        : assertTimeZone(el.timezone_name);
    if (!unique.has(stationId)) {
      unique.set(stationId, { station_id: stationId, country_code: countryCode, timezone_name: timeZone });
    }
  }
  return [...unique.values()];
}

// Reject timestamps whose zone is implicit: Date.parse would silently read them as host-local.
function instant(value, field) {
  const text = requireString(value, field, { max: 40 });
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(text)) throw bad(`${field} must be an ISO-8601 UTC timestamp`);
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) throw bad(`${field} must be an ISO-8601 UTC timestamp`);
  return ms;
}

const utcYmd = (ms) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '');

// The upstream's startDate/endDate are station-local days (KJFK 20240601 begins at
// 04:51Z), so a UTC window must be mapped into the station's own dates or rows in
// the first/last hours of a UTC day live in the neighbouring upstream day.
const localYmd = (ms, timeZone) => localDate(Math.floor(ms / 1000), timeZone).replace(/-/g, '');

const MS_DAY = 86_400_000;

function dateRangeFor(station, sinceMs, throughMs) {
  if (station.timezone_name) {
    return { startDate: localYmd(sinceMs, station.timezone_name), endDate: localYmd(throughMs, station.timezone_name) };
  }
  // Without a zone the local-day boundary is unknown, so over-ask a day each side;
  // the epoch filter below still trims to the exact window.
  return { startDate: utcYmd(sinceMs - MS_DAY), endDate: utcYmd(throughMs + MS_DAY) };
}

async function fetchStation(station, sinceMs, throughMs) {
  const res = await historical({
    stationId: station.station_id,
    countryCode: station.country_code,
    ...dateRangeFor(station, sinceMs, throughMs),
    units: 'm',
  });
  const observations = Array.isArray(res?.observations) ? res.observations : [];
  const rows = [];
  for (const obs of observations) {
    const validTimeGmt = num(obs?.valid_time_gmt);
    const temperatureC = num(obs?.temp);
    // No timestamp or no temperature means the row carries nothing for this endpoint.
    if (validTimeGmt === null || temperatureC === null) continue;
    const ms = validTimeGmt * 1000;
    if (ms <= sinceMs || ms > throughMs) continue;
    rows.push({
      station_id: station.station_id,
      country_code: station.country_code,
      timezone_name: station.timezone_name,
      observed_at_utc: new Date(ms).toISOString(),
      valid_time_gmt: validTimeGmt,
      temperature_c: temperatureC,
    });
  }
  return rows;
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

export async function handler(input) {
  const stations = parseStations(input?.stations);
  const sinceMs = instant(input?.since_utc, 'since_utc');
  const throughMs = instant(input?.through_utc, 'through_utc');
  if (throughMs < sinceMs) throw bad('through_utc must be at or after since_utc');
  if (throughMs - sinceMs > MAX_WINDOW_MS) {
    throw bad('the since_utc to through_utc window must not exceed 30 hours');
  }

  const seen = new Set();
  const rows = [];
  const errors = [];

  await mapLimit(stations, CONCURRENCY, async (station) => {
    try {
      for (const row of await fetchStation(station, sinceMs, throughMs)) {
        const key = `${row.station_id}|${row.observed_at_utc}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(row);
      }
    } catch (err) {
      errors.push({
        station_id: station.station_id,
        code: err instanceof ToolError ? err.code : 'internal_error',
        message: String(err?.message || 'unknown error'),
      });
    }
  });

  rows.sort((a, b) =>
    a.station_id === b.station_id ? a.valid_time_gmt - b.valid_time_gmt : a.station_id < b.station_id ? -1 : 1,
  );
  errors.sort((a, b) => (a.station_id < b.station_id ? -1 : a.station_id > b.station_id ? 1 : 0));

  const retrievedAt = new Date().toISOString();
  return {
    retrieved_at: retrievedAt,
    next_cursor_utc: retrievedAt,
    since_utc: new Date(sinceMs).toISOString(),
    through_utc: new Date(throughMs).toISOString(),
    station_count: stations.length,
    stations_with_data: new Set(rows.map((r) => r.station_id)).size,
    row_count: rows.length,
    errors,
    observations: rows,
    data_source_note:
      'api.weather.com v1 airport historical observations, metric units, one request per station; rows filtered to observed_at_utc in (since_utc, through_utc].',
  };
}

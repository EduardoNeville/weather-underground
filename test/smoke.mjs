// Live shape checks against the origin. Sequential and one call per endpoint so
// the smoke test stays polite; each live call is retried once before it fails.
import { HANDLERS, rowId, ENDPOINTS } from '../handler.mjs';

const call = (id, input) => HANDLERS[rowId(id)](input);

let ok = 0;
const fails = [];
const check = (label, cond) => {
  if (cond) {
    ok += 1;
    console.log(`ok ${ok} ${label}`);
  } else {
    fails.push(label);
    console.log(`FAIL ${label}`);
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One live call, one retry. A second failure is thrown so the group reports it
// instead of silently passing.
async function live(label, fn) {
  try {
    return await fn();
  } catch (e) {
    await sleep(1500);
    try {
      return await fn();
    } catch (e2) {
      throw new Error(`${label}: ${e2.code ? e2.code + ' ' : ''}${e2.message} (first try: ${e.code ? e.code + ' ' : ''}${e.message})`);
    }
  }
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isNumOrNull = (v) => v === null || isNum(v);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const isIso = (v) => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v));
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const ymd = (d) => d.toISOString().slice(0, 10).replaceAll('-', '');

// Fixed once per run: the last two full UTC days, and a 2-hour window that ends
// six hours ago so the upstream has already published the rows.
const DAY = 86_400_000;
const NOW = Date.now();
const yesterday = new Date(Math.floor(NOW / DAY) * DAY - DAY);
const startDate = ymd(new Date(yesterday.getTime() - DAY));
const endDate = ymd(yesterday);
const through = new Date(Math.floor(NOW / 3_600_000) * 3_600_000 - 6 * 3_600_000);
const since = new Date(through.getTime() - 2 * 3_600_000);

// ------------------------------------------------------------------- pws group
async function pws() {
  const cur = await live('get_current_weather', () => call('get_current_weather', { station_id: 'ILONDO440' }));
  check('current weather: echoes station_id', cur.station_id === 'ILONDO440');
  check('current weather: obs_time_utc is ISO-8601', isIso(cur.obs_time_utc));
  check('current weather: units reported as metric', cur.units === 'm');
  check(
    'current weather: lat/lon are numeric and in range',
    isNum(cur.lat) && Math.abs(cur.lat) <= 90 && isNum(cur.lon) && Math.abs(cur.lon) <= 180,
  );
  const readings = [
    'temperature', 'dew_point', 'heat_index', 'wind_chill', 'humidity', 'wind_speed', 'wind_gust',
    'wind_direction', 'solar_radiation', 'uv_index', 'pressure', 'precip_rate', 'precip_total', 'elevation',
  ];
  check(
    'current weather: every reading is a finite number or null (never a string)',
    readings.every((k) => k in cur && isNumOrNull(cur[k])),
  );
  check('current weather: at least one reading is present', readings.some((k) => isNum(cur[k])));

  const hrs = await live('get_pws_hourly_history', () => call('get_pws_hourly_history', { station_id: 'ILONDO440' }));
  check('pws hourly: units are metric', hrs.units === 'm');
  check('pws hourly: observation_count matches the returned rows', hrs.observation_count === hrs.observations?.length);
  check('pws hourly: at least one observation', hrs.observations?.length > 0);
  check('pws hourly: every row has an ISO obs_time_utc', hrs.observations.every((r) => isIso(r.obs_time_utc)));
  check(
    'pws hourly: every row carries the metric block with finite-or-null values',
    hrs.observations.every((r) => r.metric && isNumOrNull(r.metric.temperature_high) && isNumOrNull(r.metric.temperature_avg) && isNumOrNull(r.metric.precip_total)),
  );
  const epochs = hrs.observations.map((r) => r.epoch).filter(isNum);
  check('pws hourly: rows are chronological', epochs.length === hrs.observations.length && epochs.every((e, i) => i === 0 || e >= epochs[i - 1]));
  check(
    'pws hourly: covers at most 7 days',
    epochs.length > 1 && epochs.at(-1) - epochs[0] <= 7.5 * 86_400,
  );
}

// -------------------------------------------------------------- forecast group
async function forecast() {
  const f = await live('get_forecast', () => call('get_forecast', { lat: 40.71, lon: -74.01 }));
  check('forecast: echoes the requested coordinates', f.latitude === 40.71 && f.longitude === -74.01 && f.units === 'm');
  check('forecast: daily has exactly 7 rows', Array.isArray(f.daily) && f.daily.length === 7);
  check('forecast: daily rows carry an ISO date', f.daily.every((d) => isDate(d.date)));
  // The in-progress local day legitimately reports temperatureMax/Min as null
  // upstream, so a row may be null but a numeric pair must still be ordered.
  check(
    'forecast: daily max/min are finite numbers or null, at least one numeric pair, and min <= max when both are numeric',
    f.daily.every((d) => isNumOrNull(d.temperature_max) && isNumOrNull(d.temperature_min)) &&
      f.daily.some((d) => isNum(d.temperature_max) && isNum(d.temperature_min)) &&
      f.daily.every((d) => !(isNum(d.temperature_max) && isNum(d.temperature_min)) || d.temperature_min <= d.temperature_max),
  );
  check('forecast: daily rows have dayparts', f.daily.every((d) => Array.isArray(d.dayparts) && d.dayparts.length >= 1));
  check(
    'forecast: dayparts carry finite-or-null precip_chance and an absent/null/string phrase',
    f.daily.every((d) => d.dayparts.every((p) => isNumOrNull(p.precip_chance) && (p.phrase == null || typeof p.phrase === 'string'))),
  );
  check('forecast: hourly has at most 48 rows and is not empty', Array.isArray(f.hourly) && f.hourly.length > 0 && f.hourly.length <= 48);
  check('forecast: hourly rows carry ISO local and UTC times', f.hourly.every((h) => isIso(h.time) && isIso(h.time_utc)));
  check('forecast: hourly rows carry numeric temperature', f.hourly.every((h) => isNum(h.temperature)));
  const hours = f.hourly.map((h) => Date.parse(h.time));
  check('forecast: hourly rows are chronological', hours.every((t, i) => i === 0 || t >= hours[i - 1]));
}

// ---------------------------------------------------------------- search group
async function searchGroup() {
  const s = await live('search', () => call('search', { query: 'London' }));
  check('search: count matches the returned rows', s.query === 'London' && s.count === s.locations?.length);
  check('search: at least one matching location', s.count > 0);
  check(
    'search: rows carry coordinates and a country code',
    s.locations.every((l) => isNum(l.latitude) && isNum(l.longitude) && typeof l.country_code === 'string'),
  );
  check(
    'search: rows expose ICAO or PWS station ids',
    s.locations.some((l) => typeof l.icao_code === 'string' || typeof l.pws_id === 'string'),
  );
  check('search: no raw upstream payload passthrough', !('parallel_arrays' in s));

  const nearby = await live('search_nearby_stations', () =>
    call('search_nearby_stations', { locations: '[{"lat":40.71,"lon":-74.01}]', station_type: 'official', radius_km: 50 }),
  );
  check('nearby: count matches the returned stations', nearby.count === nearby.stations?.length);
  check('nearby: at least one official station in 50 km', nearby.count > 0);
  check(
    'nearby: stations are sorted by ascending distance and within the radius',
    nearby.stations.every((st, i) => isNum(st.distance_km) && st.distance_km <= 50 && (i === 0 || st.distance_km >= nearby.stations[i - 1].distance_km)),
  );
  check(
    'nearby: stations are deduplicated and each lists the input it is near',
    new Set(nearby.stations.map((st) => st.station_id)).size === nearby.stations.length && nearby.stations.every((st) => st.near?.length === 1),
  );
}

// ----------------------------------------------------------- raw history group
async function rawHistory() {
  const h = await live('get_historical_airport', () =>
    call('get_historical_airport', { station_id: 'KJFK', country_code: 'US', start_date: startDate, end_date: endDate }),
  );
  check(
    'airport history: has station_metadata, response_metadata, observations, daily_summary and data_source_note',
    h.station_metadata && h.response_metadata && Array.isArray(h.observations) && Array.isArray(h.daily_summary) && typeof h.data_source_note === 'string',
  );
  check('airport history: requests metric and echoes the station', h.station_metadata.station_id === 'KJFK' && h.station_metadata.unit === 'C');
  check('airport history: row_count matches the observations', h.response_metadata.row_count === h.observations.length && h.observations.length > 0);
  check('airport history: every row has an ISO observed_at_utc', h.observations.every((r) => isIso(r.observed_at_utc)));
  check('airport history: temperatures are finite numbers where present', h.observations.every((r) => isNumOrNull(r.temperature_c)));
  check('airport history: observations are chronological', h.observations.every((r, i) => i === 0 || r.valid_time_gmt >= h.observations[i - 1].valid_time_gmt));
  check(
    'airport history: daily_summary is sorted by date and matches the observation count',
    h.daily_summary.length > 0 &&
      h.daily_summary.every((d, i) => isDate(d.date) && (i === 0 || d.date > h.daily_summary[i - 1].date)) &&
      h.daily_summary.reduce((n, d) => n + d.observation_count, 0) === h.observations.length,
  );

  // The last complete calendar month: the month before yesterday's UTC month, so
  // a run on the 1st or 2nd never asks for a month that is still in progress.
  const end = new Date(`${endDate.slice(0, 4)}-${endDate.slice(4, 6)}-${endDate.slice(6, 8)}T00:00:00Z`);
  const monthStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1));
  const monthYear = monthStart.getUTCFullYear();
  const monthNumber = monthStart.getUTCMonth() + 1;
  const monthPrefix = `${monthYear}-${String(monthNumber).padStart(2, '0')}`;
  // Upstream covers whole station-local days, so rows can spill one UTC day past
  // either boundary of the requested month.
  const isoDay = (d) => d.toISOString().slice(0, 10);
  const monthEnd = new Date(Date.UTC(monthYear, monthNumber, 0));
  const minDay = isoDay(new Date(monthStart.getTime() - DAY));
  const maxDay = isoDay(new Date(monthEnd.getTime() + DAY));
  const month = await live('get_monthly_observations', () =>
    call('get_monthly_observations', { station_id: 'KJFK', country_code: 'US', year: monthYear, month: monthNumber }),
  );
  check(
    'monthly observations: same enriched shape as the airport history',
    month.station_metadata && month.response_metadata && Array.isArray(month.observations) && Array.isArray(month.daily_summary) && typeof month.data_source_note === 'string',
  );
  check('monthly observations: covers the whole month', month.observations.length > 48 && month.daily_summary.length >= 2);
  check(
    `monthly observations: every daily_summary date is inside ${monthPrefix} (one UTC day of boundary spill allowed)`,
    month.daily_summary.every((d) => isDate(d.date) && d.date >= minDay && d.date <= maxDay),
  );
  check('monthly observations: row_count matches the observations', month.response_metadata.row_count === month.observations.length);
}

// ------------------------------------------------------ derived history group
async function derivedHistory() {
  const maxima = await live('get_historical_airport_daily_maxima', () =>
    call('get_historical_airport_daily_maxima', {
      station_id: 'EFHK', country_code: 'FI', timezone_name: 'Europe/Helsinki', start_date: startDate, end_date: endDate,
    }),
  );
  const expectedDays = [new Date(`${startDate.slice(0, 4)}-${startDate.slice(4, 6)}-${startDate.slice(6, 8)}T00:00:00Z`).toISOString().slice(0, 10), new Date(`${endDate.slice(0, 4)}-${endDate.slice(4, 6)}-${endDate.slice(6, 8)}T00:00:00Z`).toISOString().slice(0, 10)];
  check('daily maxima: one summary per requested local day', Array.isArray(maxima.days) && maxima.days.length === 2);
  check('daily maxima: days are the requested local dates, ascending', maxima.days.every((d, i) => d.local_date === expectedDays[i]));
  check(
    'daily maxima: maxima are finite numbers at an ISO time',
    maxima.days.every((d) => isNum(d.max_temperature_c) && isIso(d.max_temperature_at_utc)),
  );
  check(
    'daily maxima: counts are consistent',
    maxima.days.every((d) => isNum(d.observation_count) && isNum(d.expected_count) && isNum(d.missing_count) && isNum(d.duplicate_count)) &&
      maxima.response_metadata.duplicate_count === maxima.days.reduce((n, d) => n + d.duplicate_count, 0),
  );
  check('daily maxima: station metadata names the zone', maxima.station_metadata.timezone_name === 'Europe/Helsinki' && maxima.station_metadata.units === 'm');

  const series = await live('get_historical_airport_temperature_series', () =>
    call('get_historical_airport_temperature_series', {
      station_id: 'EFHK', country_code: 'FI', timezone_name: 'Europe/Helsinki', start_date: startDate, end_date: endDate,
    }),
  );
  check('temperature series: one entry per requested local day', Array.isArray(series.days) && series.days.length === 2);
  check(
    'temperature series: observations are chronological within each day',
    series.days.every((d) => Array.isArray(d.observations) && d.observations.length > 0 && d.observations.every((o, i) => i === 0 || o.valid_time_gmt > d.observations[i - 1].valid_time_gmt)),
  );
  check('temperature series: observations carry ISO times and finite temperatures', series.days.every((d) => d.observations.every((o) => isIso(o.observed_at_utc) && isNumOrNull(o.temperature_c))));
  check(
    'temperature series: no duplicate valid_time_gmt across the range',
    new Set(series.days.flatMap((d) => d.observations.map((o) => o.valid_time_gmt))).size === series.days.reduce((n, d) => n + d.observations.length, 0),
  );
  check(
    'temperature series: daily maxima match the observations',
    series.days.every((d) => d.max_temperature_c === Math.max(...d.observations.map((o) => o.temperature_c).filter(isNum))),
  );
  check('temperature series: row_count matches the observations', series.response_metadata.row_count === series.days.reduce((n, d) => n + d.observations.length, 0));
}

// ---------------------------------------------------------------- station batch
async function stationBatch() {
  const b = await live('get_airport_temperature_updates_batch', () =>
    call('get_airport_temperature_updates_batch', {
      stations: JSON.stringify([
        { station_id: 'KJFK', country_code: 'US', timezone_name: 'America/New_York' },
        { station_id: 'EFHK', country_code: 'FI', timezone_name: 'Europe/Helsinki' },
      ]),
      since_utc: since.toISOString(),
      through_utc: through.toISOString(),
    }),
  );
  check('batch: both stations are accounted for', b.station_count === 2 && Array.isArray(b.errors) && b.errors.length === 0);
  check('batch: row_count matches the observations and the batch is not empty', b.row_count === b.observations?.length && b.row_count > 0);
  check(
    'batch: observed_at_utc falls inside (since_utc, through_utc]',
    b.observations.every((r) => Date.parse(r.observed_at_utc) > since.getTime() && Date.parse(r.observed_at_utc) <= through.getTime()),
  );
  check('batch: temperatures are finite numbers', b.observations.every((r) => Number.isFinite(r.temperature_c)));
  check(
    'batch: rows are sorted by station then time, with no duplicate station+time',
    b.observations.every((r, i) => i === 0 || r.station_id > b.observations[i - 1].station_id || (r.station_id === b.observations[i - 1].station_id && r.valid_time_gmt > b.observations[i - 1].valid_time_gmt)),
  );
  check(
    'batch: next_cursor_utc is ISO and matches retrieved_at',
    isIso(b.next_cursor_utc) && b.next_cursor_utc === b.retrieved_at,
  );
}

// ----------------------------------------------------------------------- main
const groups = [
  ['pws', pws],
  ['forecast', forecast],
  ['search', searchGroup],
  ['raw history', rawHistory],
  ['derived history', derivedHistory],
  ['station batch', stationBatch],
];

check(`handler.mjs exports all 10 BRIEF endpoints`, ENDPOINTS.length === 10);
check(
  'every endpoint row has a handler key equal to its id',
  ENDPOINTS.every((row) => row.handler === row.id && typeof HANDLERS[row.id] === 'function'),
);

for (const [label, group] of groups) {
  try {
    await group();
  } catch (e) {
    check(`${label} group: ${e.message}`, false);
  }
}

console.log(fails.length ? `${ok} ok, ${fails.length} failed` : `${ok} ok`);
process.exit(fails.length ? 1 : 0);

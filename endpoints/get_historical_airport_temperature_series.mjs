import { ToolError, assertTimeZone, bad, historical, isoDate, localDate, num, requireString, ymd } from '../lib/twc.mjs';

export const id = 'get_historical_airport_temperature_series';
export const name = 'Get temperature series';
export const description =
  'Retrieve a complete year-scale airport observation temperature series for settlement calibration. Returns every observation within the requested local-date range (up to 366 days), deduplicated by valid_time_gmt, grouped by local calendar date in the specified IANA timezone, and sorted chronologically.';
export const tags = ['weather'];
export const input = {
  additionalProperties: false,
  type: 'object',
  properties: {
    end_date: {
      description: 'End date in YYYYMMDD format, inclusive local calendar date.',
      type: 'string',
    },
    country_code: {
      description: 'Two-letter ISO country code for the station (e.g. FI, US).',
      type: 'string',
    },
    station_id: {
      description:
        "Airport station ICAO code (e.g. EFHK, KJFK). Obtain from search endpoint's icaoCode field.",
      type: 'string',
    },
    timezone_name: {
      description:
        'IANA timezone name for local date grouping (e.g. Europe/Helsinki, America/New_York). DST transitions are handled automatically.',
      type: 'string',
    },
    start_date: {
      description: 'Start date in YYYYMMDD format, interpreted as a local calendar date.',
      type: 'string',
    },
  },
  required: ['country_code', 'end_date', 'start_date', 'station_id', 'timezone_name'],
};

const MS_DAY = 86_400_000;
// A 366-day request is ~18k rows at the station cadences we measured; anything
// far past that is a sign of a runaway range rather than a real product answer.
const MAX_OBSERVATIONS = 120_000;

export const DATA_SOURCE_NOTE =
  'Derived from the api.weather.com airport observation history that backs the paid get_historical_airport endpoint, fetched with the anonymous key the public site ships. Metric only; maxima are derived from the returned observations.';

// ------------------------------------------------------------ shared helpers
// Both of my endpoints build the same window, fetch and grouping, so they share
// these exports instead of duplicating the batching logic.

const ymdOf = (date) => isoDate(date).replaceAll('-', '');

function ymdStrict(value, name) {
  const { iso, date } = ymd(value, name);
  // Date() rolls 20240231 into March; reject rather than silently shifting.
  if (ymdOf(date) !== iso) throw bad(`${name} is not a real calendar date`);
  return date;
}

export const stationCode = (value) =>
  requireString(value, 'station_id', { max: 8, pattern: /^[A-Za-z0-9]{3,8}$/ }).toUpperCase();

export const isoCountry = (value) =>
  requireString(value, 'country_code', { max: 2, pattern: /^[A-Za-z]{2}$/ }).toUpperCase();

// Inclusive local-date window. Dates here are calendar labels, so UTC midnights
// are only used to walk and compare them, never as instants.
export function dateWindow(input) {
  const start = ymdStrict(input?.start_date, 'start_date');
  const end = ymdStrict(input?.end_date, 'end_date');
  const days = Math.round((end - start) / MS_DAY) + 1;
  if (days < 1) throw bad('end_date must be on or after start_date');
  return { start, end, days, from: isoDate(start), to: isoDate(end) };
}

// The upstream window is UTC but user ranges are local dates, so the window is
// padded one day each side; without the padding, observations on the first and
// last local date are silently dropped. It also accepts at most 31 days per
// request, so the padded window is walked in <=31-day batches.
export async function loadObservations({ icao, country, start, end }) {
  const first = new Date(start.getTime() - MS_DAY);
  const last = new Date(end.getTime() + MS_DAY);
  const rows = new Map();
  const duplicates = [];
  const batches = [];
  for (let cursor = first; cursor <= last; cursor = new Date(cursor.getTime() + 31 * MS_DAY)) {
    const stop = new Date(Math.min(cursor.getTime() + 30 * MS_DAY, last.getTime()));
    let res;
    try {
      res = await historical({ stationId: icao, countryCode: country, startDate: ymdOf(cursor), endDate: ymdOf(stop) });
    } catch (err) {
      throw asToolError(err, 'the observation history upstream');
    }
    const batch = res?.observations ?? [];
    batches.push({ start_date: ymdOf(cursor), end_date: ymdOf(stop), row_count: batch.length });
    for (const obs of batch) {
      if (!Number.isFinite(obs?.valid_time_gmt)) continue;
      if (rows.has(obs.valid_time_gmt)) duplicates.push(obs.valid_time_gmt);
      else rows.set(obs.valid_time_gmt, obs);
      if (rows.size + duplicates.length > MAX_OBSERVATIONS) {
        throw new ToolError('upstream_too_large', `the range returns more than ${MAX_OBSERVATIONS} observations; narrow it`);
      }
    }
  }
  return { rows, duplicates, batches };
}

// Local-date buckets inside [from, to], chronological. Dates with no rows are
// left out rather than faked with null observations.
export function groupByLocalDate(rows, timeZone, from, to) {
  const days = new Map();
  const times = [];
  let sample = null;
  for (const time of [...rows.keys()].sort((a, b) => a - b)) {
    const day = localDate(time, timeZone);
    if (day < from || day > to) continue;
    times.push(time);
    sample ??= rows.get(time);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(rows.get(time));
  }
  return { days, times, sample };
}

// DST days are 23 or 25 hours long, so a fixed 24-hour expectation would invent
// gaps twice a year. Intl gives the zone's wall clock; the offset turns it back
// into the real instant of local midnight.
// Formatters are one small object per IANA zone; LRU-capped at 512 entries.
const CLOCK_FORMATS_MAX = 512;
const clockFormats = new Map();
function wallClock(epochSeconds, timeZone) {
  let format = clockFormats.get(timeZone);
  if (format) {
    clockFormats.delete(timeZone);
    clockFormats.set(timeZone, format); // refresh LRU position
  } else {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    clockFormats.set(timeZone, format);
    if (clockFormats.size > CLOCK_FORMATS_MAX) clockFormats.delete(clockFormats.keys().next().value);
  }
  const p = Object.fromEntries(format.formatToParts(new Date(epochSeconds * 1000)).map((part) => [part.type, part.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000;
}

const offsetAt = (epochSeconds, timeZone) => wallClock(epochSeconds, timeZone) - epochSeconds;

function localMidnight(date, timeZone) {
  const utc = Date.parse(`${date}T00:00:00Z`) / 1000;
  const guess = utc - offsetAt(utc, timeZone);
  // A transition between local midnight and UTC midnight changes the offset.
  const offset = offsetAt(guess, timeZone);
  const candidate = offset === offsetAt(utc, timeZone) ? guess : utc - offset;
  if (localDate(candidate, timeZone) === date) return candidate;
  // Some zones start the day with a spring-forward (Chile jumps 00:00 to 01:00);
  // the date then begins at the transition, so find the first second inside it.
  let lo = candidate;
  let hi = candidate + 6 * 3600;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDate(mid, timeZone) < date) lo = mid;
    else hi = mid;
  }
  return hi;
}

export function localDaySeconds(date, timeZone) {
  const next = isoDate(new Date(Date.parse(`${date}T00:00:00Z`) + MS_DAY));
  return localMidnight(next, timeZone) - localMidnight(date, timeZone);
}

// fetch() aborts surface as DOMException, but every endpoint must fail with a
// typed ToolError, so normalise at the upstream seam.
export const asToolError = (err, what) =>
  err instanceof ToolError ? err : new ToolError('upstream_unavailable', `${what} did not answer in time`);

export function missingDates(found, start, end) {
  const missing = [];
  for (let t = start.getTime(); t <= end.getTime(); t += MS_DAY) {
    const label = isoDate(new Date(t));
    if (!found.has(label)) missing.push(label);
  }
  return missing;
}

export const stationMeta = ({ icao, country, timeZone, sample }) => ({
  icao_id: icao,
  station_name: sample?.obs_name ?? null,
  country_code: country,
  timezone_name: timeZone,
  units: 'm',
});

export function peak(rows) {
  let temperature = null;
  let time = null;
  for (const obs of rows) {
    const t = num(obs.temp);
    if (t !== null && (temperature === null || t > temperature)) {
      temperature = t;
      time = obs.valid_time_gmt;
    }
  }
  return { temperature_c: temperature, at_utc: time === null ? null : new Date(time * 1000).toISOString() };
}

// ---------------------------------------------------------------- handler
export async function handler(input) {
  const icao = stationCode(input?.station_id);
  const country = isoCountry(input?.country_code);
  const timeZone = assertTimeZone(input?.timezone_name);
  const { start, end, days: requestedDays, from, to } = dateWindow(input);
  if (requestedDays > 366) throw bad('the series supports at most 366 local calendar days');

  const { rows, duplicates, batches } = await loadObservations({ icao, country, start, end });
  const { days, times, sample } = groupByLocalDate(rows, timeZone, from, to);

  const series = [];
  for (const [date, dayRows] of days) {
    const observations = [...dayRows]
      .sort((a, b) => a.valid_time_gmt - b.valid_time_gmt)
      .map((obs) => ({
        observed_at_utc: new Date(obs.valid_time_gmt * 1000).toISOString(),
        valid_time_gmt: obs.valid_time_gmt,
        temperature_c: num(obs.temp),
      }));
    const top = peak(dayRows);
    series.push({
      local_date: date,
      max_temperature_c: top.temperature_c,
      max_temperature_at_utc: top.at_utc,
      observations,
    });
  }

  const duplicateCount = duplicates.filter((t) => {
    const day = localDate(t, timeZone);
    return day >= from && day <= to;
  }).length;
  const missing_days = missingDates(days, start, end);
  const warnings = [];
  if (duplicateCount) warnings.push(`removed ${duplicateCount} duplicate observation(s) with a repeated valid_time_gmt`);
  if (missing_days.length) warnings.push(`${missing_days.length} local day(s) had no observations`);
  if (!series.length) warnings.push('the upstream returned no observations for this range');

  return {
    station_metadata: stationMeta({ icao, country, timeZone, sample }),
    response_metadata: {
      row_count: times.length,
      requested_days: requestedDays,
      batches: batches.length,
      missing_days,
      warnings,
    },
    days: series,
    data_source_note: DATA_SOURCE_NOTE,
  };
}

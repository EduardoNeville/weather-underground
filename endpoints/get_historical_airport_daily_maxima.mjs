import { assertTimeZone, countryForIcao, localDate } from '../lib/twc.mjs';
import {
  DATA_SOURCE_NOTE,
  asToolError,
  dateWindow,
  groupByLocalDate,
  isoCountry,
  loadObservations,
  localDaySeconds,
  missingDates,
  peak,
  stationCode,
  stationMeta,
} from './get_historical_airport_temperature_series.mjs';

export const id = 'get_historical_airport_daily_maxima';
export const name = 'Get daily maxima';
export const description =
  'Retrieve daily temperature maxima for an airport station, grouped by local calendar date in the specified IANA timezone. Uses the same metric observation source as get_historical_airport but returns only compact per-day summaries with max temperature, observation counts, gap analysis, and duplicate detection.';
export const tags = ['weather'];
export const input = {
  additionalProperties: false,
  type: 'object',
  properties: {
    end_date: {
      description: 'End date in YYYYMMDD format.',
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
      description: 'Start date in YYYYMMDD format.',
      type: 'string',
    },
  },
  required: ['end_date', 'start_date', 'station_id', 'timezone_name'],
};

// The station's own cadence: hourly at some airports, every 30 minutes at others.
function medianCadence(times) {
  const deltas = [];
  for (let i = 1; i < times.length; i++) {
    const delta = times[i] - times[i - 1];
    if (delta > 0) deltas.push(delta);
  }
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)] || 3600;
}

export async function handler(input) {
  const icao = stationCode(input?.station_id);
  const rawCountry = input?.country_code;
  let country;
  if (typeof rawCountry === 'string' && rawCountry.trim()) {
    country = isoCountry(rawCountry);
  } else {
    try {
      country = await countryForIcao(icao);
    } catch (err) {
      throw asToolError(err, 'the station directory (needed because country_code was omitted)');
    }
  }
  const timeZone = assertTimeZone(input?.timezone_name);
  const { start, end, days: requestedDays, from, to } = dateWindow(input);

  const { rows, duplicates, batches } = await loadObservations({ icao, country, start, end });
  const { days, times, sample } = groupByLocalDate(rows, timeZone, from, to);

  const duplicateCounts = new Map();
  for (const time of duplicates) {
    const day = localDate(time, timeZone);
    if (day >= from && day <= to) duplicateCounts.set(day, (duplicateCounts.get(day) ?? 0) + 1);
  }

  const cadence = medianCadence(times);
  const summaries = [];
  let duplicateCount = 0;
  for (const [date, dayRows] of days) {
    const dup = duplicateCounts.get(date) ?? 0;
    duplicateCount += dup;
    const top = peak(dayRows);
    const expected = Math.max(1, Math.round(localDaySeconds(date, timeZone) / cadence));
    summaries.push({
      local_date: date,
      max_temperature_c: top.temperature_c,
      max_temperature_at_utc: top.at_utc,
      observation_count: dayRows.length,
      expected_count: expected,
      missing_count: Math.max(0, expected - dayRows.length),
      duplicate_count: dup,
    });
  }

  const missing_days = missingDates(days, start, end);
  const warnings = [];
  if (duplicateCount) warnings.push(`removed ${duplicateCount} duplicate observation(s) with a repeated valid_time_gmt`);
  if (missing_days.length) warnings.push(`${missing_days.length} local day(s) had no observations`);
  if (!summaries.length) warnings.push('the upstream returned no observations for this range');

  return {
    station_metadata: stationMeta({ icao, country, timeZone, sample }),
    response_metadata: {
      start_date: from,
      end_date: to,
      requested_days: requestedDays,
      batches: batches.length,
      row_count: times.length,
      duplicate_count: duplicateCount,
      missing_days,
      warnings,
    },
    days: summaries,
    data_source_note: DATA_SOURCE_NOTE,
  };
}

// Raw airport observation history from the TWC v1 observations/historical.json
// upstream that www.wunderground.com's own pages call. Metric units only: the
// v1 payload reports temp in C, pressure in hPa, wind in km/h, visibility in km.
import { historical, countryForIcao, requireString, bad, num, ymd, isoDate, ToolError } from '../lib/twc.mjs';

const DAY_MS = 86_400_000;
const MAX_DAYS = 31;

export const id = 'get_historical_airport';
export const name = 'Get airport station history';
export const description =
  'Hourly weather observations for an airport station over a date range of up to 31 days, with station metadata, row-level enrichment and a daily_summary of derived plus source-published temperature maxima.';

export const tags = ['weather'];

export const input = {
  additionalProperties: false,
  type: 'object',
  properties: {
    end_date: { description: 'End date in YYYYMMDD format.', type: 'string' },
    country_code: { description: 'Two-letter ISO country code for the station (e.g. US, GB).', type: 'string' },
    station_id: {
      description: "Airport station ICAO code (e.g. KJFK, EGLL). Obtain from search endpoint's icaoCode field.",
      type: 'string',
    },
    start_date: { description: 'Start date in YYYYMMDD format.', type: 'string' },
  },
  required: ['end_date', 'start_date', 'station_id'],
};

export const dataSourceNote =
  'Source: TWC v1 observations/historical.json (the endpoint wunderground.com itself calls), metric units only. ' +
  'The upstream covers whole station-local days, so rows can extend past end_date in UTC. ' +
  "source_max_c is the upstream's own day maximum, carried on the row that opens the station-local day and labelled with " +
  "that row's UTC date; it need not match derived_max_c, which is the max of the returned hourly rows. " +
  'qc and provenance are placeholders (always null): the upstream publishes neither QC flags nor provenance.';

// ymd() parses through Date, which rolls 20240231 over to 2024-03-02.
function ymdStrict(value, field) {
  const parsed = ymd(value, field);
  if (isoDate(parsed.date).replaceAll('-', '') !== parsed.iso) throw bad(`${field} is not a real date`);
  return parsed;
}

// country_code is optional in the brief but mandatory and validated in the
// upstream path (KJFK:9:GB is a 400), so resolve it rather than defaulting.
export async function resolveStation(input = {}) {
  const station_id = requireString(input.station_id, 'station_id', { max: 8, pattern: /^[A-Za-z0-9]{3,8}$/ }).toUpperCase();
  const raw = input.country_code;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { station_id, country_code: await countryForIcao(station_id), country_code_source: 'resolved' };
  }
  const country_code = requireString(raw, 'country_code', { max: 2, pattern: /^[A-Za-z]{2}$/ }).toUpperCase();
  return { station_id, country_code, country_code_source: 'input' };
}

function toRow(o) {
  const valid_time_gmt = num(o.valid_time_gmt);
  if (valid_time_gmt === null) return null;
  return {
    observed_at_utc: new Date(valid_time_gmt * 1000).toISOString(),
    valid_time_gmt,
    temperature_c: num(o.temp),
    dewpoint_c: num(o.dewPt),
    humidity_pct: num(o.rh),
    pressure_hpa: num(o.pressure),
    wind_direction_deg: num(o.wdir),
    wind_direction_cardinal: typeof o.wdir_cardinal === 'string' ? o.wdir_cardinal : null,
    wind_speed_kmh: num(o.wspd),
    wind_gust_kmh: num(o.gust),
    visibility_km: num(o.vis),
    uv_index: num(o.uv_index),
    weather_phrase: typeof o.wx_phrase === 'string' ? o.wx_phrase : null,
    cloud_cover: typeof o.clds === 'string' ? o.clds : null,
    precip_total_mm: num(o.precip_total),
    row_type: typeof o.class === 'string' ? o.class : null,
    qc: null, // placeholder, see dataSourceNote
    provenance: null, // placeholder, see dataSourceNote
  };
}

// Shared by both endpoints in this group: one upstream call, one enriched body.
export async function fetchEnriched({ station_id, country_code, country_code_source, startDate, endDate }) {
  const start = ymdStrict(startDate, 'start_date');
  const end = ymdStrict(endDate, 'end_date');
  const day_count = Math.round((end.date - start.date) / DAY_MS) + 1;
  if (day_count < 1) throw bad('end_date must not be before start_date');
  if (day_count > MAX_DAYS) throw bad(`the date range must not exceed ${MAX_DAYS} days`);

  const payload = await historical({
    stationId: station_id,
    countryCode: country_code,
    startDate: start.iso,
    endDate: end.iso,
  });
  // We asked for units=m; anything else means the payload we are labelling is not metric.
  if (payload?.metadata?.units !== 'm') {
    throw new ToolError('upstream_invalid', `expected metric units from the upstream, got ${payload?.metadata?.units}`);
  }

  const raw = Array.isArray(payload.observations) ? payload.observations : [];
  const observations = [];
  const byDate = new Map();
  let station_name = null;
  let dropped = 0;

  for (const o of raw) {
    if (station_name === null && typeof o.obs_name === 'string' && o.obs_name) station_name = o.obs_name;
    const row = toRow(o);
    if (!row) {
      dropped += 1;
      continue;
    }
    observations.push(row);
    const date = row.observed_at_utc.slice(0, 10);
    const day = byDate.get(date) ?? { date, derived_max_c: null, source_max_c: null, observation_count: 0 };
    day.observation_count += 1;
    if (row.temperature_c !== null && (day.derived_max_c === null || row.temperature_c > day.derived_max_c)) {
      day.derived_max_c = row.temperature_c;
    }
    const published = num(o.max_temp);
    if (published !== null && (day.source_max_c === null || published > day.source_max_c)) day.source_max_c = published;
    byDate.set(date, day);
  }

  // Expected hourly slots are the requested UTC days; the extra SPECI-style rows
  // share an hour bucket, so count distinct buckets rather than rows.
  const from = start.date.getTime() / 1000;
  const to = end.date.getTime() / 1000 + 86_400;
  const buckets = new Set(
    observations.filter((r) => r.valid_time_gmt >= from && r.valid_time_gmt < to).map((r) => Math.floor(r.valid_time_gmt / 3600)),
  );
  const missing_hours = Math.max(0, day_count * 24 - buckets.size);

  const warnings = [];
  if (observations.length === 0) warnings.push('the upstream returned no observations for this station and range');
  if (dropped > 0) warnings.push(`${dropped} upstream rows had no usable timestamp and were dropped`);
  if (missing_hours > 0) warnings.push(`${missing_hours} of ${day_count * 24} expected UTC hourly slots have no observation`);

  return {
    station_metadata: {
      station_id,
      station_name,
      country_code,
      country_code_source,
      unit: 'C',
    },
    response_metadata: {
      row_count: observations.length,
      requested_start_date: isoDate(start.date),
      requested_end_date: isoDate(end.date),
      missing_hours,
      warnings,
    },
    observations,
    daily_summary: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    data_source_note: dataSourceNote,
  };
}

export async function handler(input = {}) {
  const station = await resolveStation(input);
  return fetchEnriched({ ...station, startDate: input.start_date, endDate: input.end_date });
}

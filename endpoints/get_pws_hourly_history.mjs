import { twcGet, ToolError, requireString, num } from '../lib/twc.mjs';

export const id = 'get_pws_hourly_history';
export const name = 'Get station hourly history';
export const description =
  'Retrieve the last 7 days of hourly observations for a PWS station. Includes temperature highs/lows, humidity, wind speed/gusts, solar radiation, UV, dewpoint, and precipitation totals in a metric sub-object.';
export const tags = ['weather'];
export const input = {
  additionalProperties: false,
  type: 'object',
  properties: {
    station_id: {
      description:
        "PWS Station ID (e.g. ILONDO440). Obtain from search endpoint's pwsId field.",
      type: 'string',
    },
  },
  required: ['station_id'],
};

// lib/twc.mjs reads res.body unconditionally, so the upstream's 204 (empty body)
// for an unknown station id arrives as a TypeError instead of a JSON envelope.
// shortcut: message sniffing; upgrade once lib/twc.mjs treats empty bodies as null.
async function pwsObservations(path, query) {
  try {
    return await twcGet(path, query);
  } catch (e) {
    if (e instanceof ToolError) throw e;
    if (String(e?.message).includes('asyncIterator')) return { observations: [] };
    throw new ToolError('upstream_error', `upstream request failed: ${e?.message || e}`);
  }
}

// The brief has no units parameter for this endpoint, so it is metric only.
export async function handler({ station_id } = {}) {
  const stationId = requireString(station_id, 'station_id', {
    max: 32,
    pattern: /^[A-Za-z0-9_-]{2,32}$/,
  });

  const body = await pwsObservations('/v2/pws/observations/hourly/7day', {
    stationId,
    units: 'm',
    numericPrecision: 'decimal',
  });
  const rows = body.observations;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new ToolError('not_found', 'no observations for that station id');
  }

  const first = rows[0];
  return {
    station_id: first.stationID ?? stationId,
    station_timezone: first.tz ?? null,
    units: 'm',
    lat: num(first.lat),
    lon: num(first.lon),
    observation_count: rows.length,
    observations: rows.map((r) => {
      const m = r.metric || {};
      return {
        obs_time_utc: r.obsTimeUtc ?? null,
        obs_time_local: r.obsTimeLocal ?? null,
        epoch: num(r.epoch),
        solar_radiation_high: num(r.solarRadiationHigh),
        uv_index_high: num(r.uvHigh),
        wind_direction_avg: num(r.winddirAvg),
        humidity_high: num(r.humidityHigh),
        humidity_low: num(r.humidityLow),
        humidity_avg: num(r.humidityAvg),
        // Nested because the upstream reports these as the row's metric block.
        metric: {
          temperature_high: num(m.tempHigh),
          temperature_low: num(m.tempLow),
          temperature_avg: num(m.tempAvg),
          wind_speed_high: num(m.windspeedHigh),
          wind_speed_low: num(m.windspeedLow),
          wind_speed_avg: num(m.windspeedAvg),
          wind_gust_high: num(m.windgustHigh),
          wind_gust_low: num(m.windgustLow),
          wind_gust_avg: num(m.windgustAvg),
          dew_point_high: num(m.dewptHigh),
          dew_point_low: num(m.dewptLow),
          dew_point_avg: num(m.dewptAvg),
          wind_chill_high: num(m.windchillHigh),
          wind_chill_low: num(m.windchillLow),
          wind_chill_avg: num(m.windchillAvg),
          heat_index_high: num(m.heatindexHigh),
          heat_index_low: num(m.heatindexLow),
          heat_index_avg: num(m.heatindexAvg),
          pressure_max: num(m.pressureMax),
          pressure_min: num(m.pressureMin),
          pressure_trend: num(m.pressureTrend),
          precip_rate: num(m.precipRate),
          precip_total: num(m.precipTotal),
        },
      };
    }),
  };
}

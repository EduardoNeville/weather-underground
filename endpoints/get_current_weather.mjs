import { twcGet, ToolError, requireString, unitsOf, num } from '../lib/twc.mjs';

export const id = 'get_current_weather';
export const name = 'Get current conditions';
export const description =
  'Get current weather conditions for a PWS station. Returns the most recent observation including temperature, humidity, wind speed/direction, solar radiation, pressure, precipitation, and UV index.';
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
    units: {
      description: "Unit system: 'm' for metric, 'e' for english/imperial.",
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

export async function handler({ station_id, units } = {}) {
  const stationId = requireString(station_id, 'station_id', {
    max: 32,
    pattern: /^[A-Za-z0-9_-]{2,32}$/,
  });
  const u = unitsOf(units);

  const body = await pwsObservations('/v2/pws/observations/current', {
    stationId,
    units: u,
    numericPrecision: 'decimal',
  });
  const o = body.observations?.[0];
  if (!o) throw new ToolError('not_found', 'no observations for that station id');

  // Upstream names the reading block after the unit system it was asked for.
  const readings = (u === 'e' ? o.imperial : o.metric) || {};

  return {
    station_id: o.stationID ?? stationId,
    neighborhood: o.neighborhood ?? null,
    country: o.country ?? null,
    lat: num(o.lat),
    lon: num(o.lon),
    units: u,
    obs_time_utc: o.obsTimeUtc ?? null,
    obs_time_local: o.obsTimeLocal ?? null,
    epoch: num(o.epoch),
    temperature: num(readings.temp),
    dew_point: num(readings.dewpt),
    heat_index: num(readings.heatIndex),
    wind_chill: num(readings.windChill),
    humidity: num(o.humidity),
    wind_speed: num(readings.windSpeed),
    wind_gust: num(readings.windGust),
    wind_direction: num(o.winddir),
    solar_radiation: num(o.solarRadiation),
    uv_index: num(o.uv),
    pressure: num(readings.pressure),
    precip_rate: num(readings.precipRate),
    precip_total: num(readings.precipTotal),
    elevation: num(readings.elev),
  };
}

import { twcGet, requireString, ToolError } from '../lib/twc.mjs';

export const id = 'search';
export const name = 'Search locations';
export const description =
  'Search for locations and weather stations by keyword. Returns matching cities and airports with coordinates, country codes, ICAO codes, PWS IDs, and place identifiers, one row per location.';
export const tags = ['weather'];

// BRIEF's queryParams object, flattened as-is.
export const input = {
  additionalProperties: false,
  type: 'object',
  required: ['query'],
  properties: {
    query: {
      description: 'Location search keyword (e.g. London, New York, Tokyo).',
      type: 'string',
    },
  },
};

// Upstream answers 404 when nothing matches; a keyword with no hits is not an
// error, it is an empty result.
const isNoMatch = (e) => e instanceof ToolError && e.code === 'not_found';

export async function handler(input) {
  const query = requireString(input.query, 'query', { max: 100 });

  let payload;
  try {
    payload = await twcGet('/v3/location/search', { query, language: 'en-US' });
  } catch (e) {
    if (!isNoMatch(e)) throw e;
    return { query, count: 0, locations: [] };
  }

  const a = payload?.location ?? {};
  // The upstream sends parallel arrays (one index per location) with nulls for
  // fields a row does not have, so index alignment is the only identity we have.
  const count = Array.isArray(a.latitude) ? a.latitude.length : 0;
  const at = (field, i) => {
    const list = a[field];
    return Array.isArray(list) && list[i] !== undefined ? list[i] : null;
  };

  const locations = [];
  for (let i = 0; i < count; i++) {
    locations.push({
      address: at('address', i),
      city: at('city', i),
      country: at('country', i),
      country_code: at('countryCode', i),
      display_name: at('displayName', i),
      display_context: at('displayContext', i),
      latitude: at('latitude', i),
      longitude: at('longitude', i),
      icao_code: at('icaoCode', i),
      iata_code: at('iataCode', i),
      pws_id: at('pwsId', i),
      place_id: at('placeId', i),
      feature_id: at('featureId', i),
      loc_id: at('locId', i),
      postal_code: at('postalCode', i),
      time_zone: at('ianaTimeZone', i),
      type: at('type', i),
    });
  }

  return { query, count, locations };
}

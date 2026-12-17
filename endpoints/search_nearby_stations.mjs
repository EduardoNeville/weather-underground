import { twcGet, stationInfo, ToolError, bad, num } from '../lib/twc.mjs';

export const id = 'search_nearby_stations';
export const name = 'Find nearby stations';
export const description =
  'Search for nearby weather stations within a configurable radius of one or more input locations. Accepts lat/lon coordinates or station IDs (ICAO or PWS) and returns matching stations sorted by distance, deduplicated across inputs, with each station listing every input location it is near.';
export const tags = ['weather'];

// BRIEF's queryParams object, flattened as-is.
export const input = {
  additionalProperties: false,
  type: 'object',
  required: ['locations'],
  properties: {
    radius_km: {
      description: 'Search radius in kilometres. Stations beyond this distance are excluded.',
      type: 'number',
    },
    locations: {
      description:
        'JSON array of input location objects. Each object has either lat/lon (e.g. {"lat":51.5,"lon":-0.12}) or station_id (e.g. {"station_id":"KJFK"}). ICAO codes and PWS IDs are supported.',
      type: 'string',
    },
    station_type: {
      description:
        "Filter by station type. Set to 'official' to return only professionally operated stations (airport, METAR, SYNOP). When omitted, all station types are returned including personal weather stations.",
      type: 'string',
    },
  },
};

// One call must not fan out unboundedly: each location costs up to two upstream
// requests.
const MAX_LOCATIONS = 25;
const STATION_ID = /^[A-Za-z0-9]{4,16}$/;

const coords = (lat, lon, label) => {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw bad(`latitude for ${label} must be between -90 and 90`);
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw bad(`longitude for ${label} must be between -180 and 180`);
  return { lat, lon };
};

function parseLocations(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw bad('locations must be a JSON array string');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw bad('locations is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw bad('locations must be a JSON array');
  if (parsed.length === 0) throw bad('locations must contain at least one location');
  if (parsed.length > MAX_LOCATIONS) throw bad(`locations accepts at most ${MAX_LOCATIONS} entries`);

  return parsed.map((el, i) => {
    if (!el || typeof el !== 'object' || Array.isArray(el)) throw bad(`locations[${i}] must be an object`);
    const hasCoords = el.lat !== undefined || el.lon !== undefined;
    const hasStation = el.station_id !== undefined && el.station_id !== null;
    if (hasCoords && hasStation) throw bad(`locations[${i}] must have either lat/lon or station_id, not both`);
    if (hasStation) {
      const sid = typeof el.station_id === 'string' ? el.station_id.trim() : '';
      if (!STATION_ID.test(sid)) throw bad(`locations[${i}].station_id is not a valid ICAO or PWS station id`);
      return { label: sid, stationId: sid };
    }
    if (typeof el.lat !== 'number' || typeof el.lon !== 'number') {
      throw bad(`locations[${i}] needs numeric lat and lon, or a station_id`);
    }
    const c = coords(el.lat, el.lon, `locations[${i}]`);
    return { label: `${c.lat},${c.lon}`, ...c };
  });
}

// Station ids arrive in two id spaces: ICAO codes live in the keyless NOAA
// station directory, PWS ids only expose their coordinates in their own
// current observation.
async function stationCoords(stationId) {
  try {
    const rows = await stationInfo(stationId);
    const hit = rows.find((r) => String(r.icaoId || r.id || '').toUpperCase() === stationId.toUpperCase());
    const lat = num(hit?.lat);
    const lon = num(hit?.lon);
    if (lat !== null && lon !== null) return { lat, lon };
  } catch (e) {
    // Only an explicit not-found falls through to the PWS route; a directory
    // timeout or outage must stay a typed upstream error, not become not_found.
    if (!(e instanceof ToolError && e.code === 'not_found')) throw e;
  }
  try {
    const payload = await twcGet('/v2/pws/observations/current', { stationId, units: 'm' });
    const obs = payload?.observations?.[0];
    const lat = num(obs?.lat);
    const lon = num(obs?.lon);
    if (lat !== null && lon !== null) return { lat, lon };
  } catch (e) {
    // An unknown PWS id answers 204 (twcGet returns null), so only a typed
    // upstream failure is rethrown here.
    if (e instanceof ToolError && e.code !== 'not_found') throw e;
  }
  throw new ToolError('not_found', `could not resolve coordinates for station ${stationId}`);
}

// Response arrays are parallel per product type, so each station is one index.
function rowsOf(location, product) {
  const a = location ?? {};
  const distances = Array.isArray(a.distanceKm) ? a.distanceKm : [];
  const rows = [];
  for (let i = 0; i < distances.length; i++) {
    const distance = num(distances[i]);
    if (distance === null) continue; // cannot sort or radius-filter a station without a distance
    const base = {
      distance_km: distance,
      distance_mi: num(a.distanceMi?.[i]),
      latitude: num(a.latitude?.[i]),
      longitude: num(a.longitude?.[i]),
    };
    if (product === 'airport') {
      const icao = a.icaoCode?.[i];
      if (!icao) continue;
      rows.push({
        ...base,
        station_id: icao,
        station_name: a.airportName?.[i] ?? null,
        station_type: 'airport',
        icao_code: icao,
        iata_code: a.iataCode?.[i] ?? null,
      });
    } else {
      const sid = a.stationId?.[i];
      if (!sid) continue;
      const epoch = num(a.updateTimeUtc?.[i]);
      rows.push({
        ...base,
        station_id: sid,
        station_name: a.stationName?.[i] ?? null,
        station_type: 'pws',
        qc_status: num(a.qcStatus?.[i]),
        updated_at_utc: epoch === null ? null : new Date(epoch * 1000).toISOString(),
      });
    }
  }
  return rows;
}

export async function handler(input) {
  const locations = parseLocations(input.locations);

  let radius = null;
  if (input.radius_km !== undefined) {
    if (typeof input.radius_km !== 'number' || !Number.isFinite(input.radius_km) || input.radius_km <= 0) {
      throw bad('radius_km must be a positive number');
    }
    radius = input.radius_km;
  }

  const officialOnly = String(input.station_type ?? '').trim().toLowerCase() === 'official';
  // 'airport' is the upstream product that only carries professionally operated
  // airfields with an ICAO code, so the official filter is server-side.
  const products = officialOnly ? ['airport'] : ['pws', 'airport'];

  const stations = new Map();
  const resolved = [];

  for (const loc of locations) {
    const point = loc.stationId ? await stationCoords(loc.stationId) : loc;
    resolved.push({ location: loc.label, latitude: point.lat, longitude: point.lon });

    for (const product of products) {
      const payload = await twcGet('/v3/location/near', { geocode: `${point.lat},${point.lon}`, product });
      for (const row of rowsOf(payload?.location, product)) {
        let station = stations.get(row.station_id);
        if (!station) {
          const { distance_km, distance_mi, ...identity } = row;
          station = { ...identity, near: [] };
          stations.set(row.station_id, station);
        }
        station.near.push({ location: loc.label, distance_km: row.distance_km, distance_mi: row.distance_mi });
      }
    }
  }

  const result = [];
  for (const station of stations.values()) {
    const near = radius === null ? station.near : station.near.filter((n) => n.distance_km <= radius);
    if (near.length === 0) continue;
    const nearest = near.reduce((a, b) => (b.distance_km < a.distance_km ? b : a));
    result.push({
      ...station,
      distance_km: nearest.distance_km,
      distance_mi: nearest.distance_mi,
      near: near.sort((a, b) => a.distance_km - b.distance_km),
    });
  }
  result.sort((a, b) => a.distance_km - b.distance_km);

  return {
    count: result.length,
    stations: result,
    metadata: {
      station_type: officialOnly ? 'official' : 'all',
      radius_km: radius,
      products,
      locations: resolved,
      note: `the upstream returns at most 10 nearest stations per product type per input location; distances are per input and each station is listed once with its nearest distance`,
    },
  };
}

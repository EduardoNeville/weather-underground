// A whole calendar month of airport observations: the same enriched body as
// get_historical_airport, over the month's first..last day (<= 31 days, which is
// exactly the upstream window).
import { bad } from '../lib/twc.mjs';
import { resolveStation, fetchEnriched } from './get_historical_airport.mjs';

export const id = 'get_monthly_observations';
export const name = 'Get monthly observations';
export const description =
  'All hourly observations for a specific month at an airport station, in the same enriched format as get_historical_airport: station_metadata, response_metadata, daily_summary and data_source_note.';

export const tags = ['weather'];

export const input = {
  additionalProperties: false,
  type: 'object',
  properties: {
    country_code: { description: 'Two-letter ISO country code for the station (e.g. US, GB).', type: 'string' },
    month: { description: 'Month number, 1 through 12.', type: 'integer' },
    year: { description: 'Year (e.g. 2024).', type: 'integer' },
    station_id: { description: 'Airport station ICAO code (e.g. KJFK, EGLL).', type: 'string' },
  },
  required: ['month', 'station_id', 'year'],
};

// 1000..9999 keeps the YYYYMMDD form the upstream path expects.
function intIn(value, field, min, max) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(n)) throw bad(`${field} must be an integer`);
  if (n < min || n > max) throw bad(`${field} must be between ${min} and ${max}`);
  return n;
}

export async function handler(input = {}) {
  const year = intIn(input.year, 'year', 1000, 9999);
  const month = intIn(input.month, 'month', 1, 12);
  const station = await resolveStation(input);
  const isoMonth = `${year}-${String(month).padStart(2, '0')}`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate(); // day 0 of the next month
  return fetchEnriched({
    ...station,
    startDate: `${isoMonth.replace('-', '')}01`,
    endDate: `${isoMonth.replace('-', '')}${String(lastDay).padStart(2, '0')}`,
  });
}

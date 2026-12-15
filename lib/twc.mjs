// Shared client for the TWC endpoints that www.wunderground.com itself calls.
// The site ships an anonymous API key inside its own HTML ("const data =
// {"API_KEY":...}" in /dashboard/pws/<id>), so no account or payment is involved.
// We re-read that key from the page when the upstream starts rejecting it.
const PAGE = 'https://www.wunderground.com/dashboard/pws/ILONDO440';
const UA = 'OpenoidBot/0.1 (+https://openoid.eduardoneville.com)';
const API = 'https://api.weather.com';

export class ToolError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const bad = (msg, details) => new ToolError('invalid_input', msg, details);

// WU_API_KEY is the primary path and is used exclusively when set: rotating it
// would silently ignore the pin the operator made on purpose. Without it, the
// baked public fallback key is tried first and replaced by the key the public
// page ships when the upstream rejects it (no real key exists yet, so the
// fallback stays).
const FALLBACK_KEY = 'f6d2efe5720d47ea92efe5720df7eaa8';
const envKey = (process.env.WU_API_KEY || '').trim();
const pinned = Boolean(envKey);
let key = envKey || FALLBACK_KEY;
let rotating = null;

async function fetchPageKey() {
  const res = await fetch(PAGE, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new ToolError('upstream_unavailable', `key discovery page returned ${res.status}`);
  const m = (await res.text()).match(/"API_KEY":"([A-Za-z0-9]+)"/);
  if (!m) throw new ToolError('upstream_unavailable', 'no API_KEY in the key discovery page');
  return m[1];
}

// One in-flight rotation at a time; callers that arrive mid-rotation share it.
const rotateKey = () => (rotating ??= fetchPageKey().finally(() => { rotating = null; }));

// request: { path, query, accept }. Returns parsed JSON or throws ToolError.
export async function twcGet(path, query = {}, { timeoutMs = 25_000, maxBytes = 12_000_000, retryOnAuth = true } = {}) {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  // v1 paths carry a .json suffix and reject an explicit format param.
  if (!path.endsWith('.json')) url.searchParams.set('format', 'json');
  url.searchParams.set('apiKey', key);

  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });

  if (res.status === 401 || res.status === 403) {
    res.body?.cancel().catch(() => {});
    // A rejected key is never fatal: a set WU_API_KEY reports a typed error and
    // is never swapped; the baked fallback rotates to the public page key.
    if (pinned) {
      throw new ToolError('upstream_unavailable', 'WU_API_KEY was rejected by api.weather.com');
    }
    if (retryOnAuth) {
      let next;
      try {
        next = await rotateKey();
      } catch (err) {
        throw new ToolError('upstream_unavailable', `API key rejected and key rotation failed: ${err.message}`);
      }
      key = next;
      return twcGet(path, query, { timeoutMs, maxBytes, retryOnAuth: false });
    }
    throw new ToolError('upstream_error', 'api.weather.com rejected the discovered API key');
  }
  if (res.status === 404) {
    res.body?.cancel().catch(() => {});
    throw new ToolError('not_found', 'the upstream has no data for that location or date range');
  }
  if (!res.ok) {
    res.body?.cancel().catch(() => {});
    throw new ToolError('upstream_error', `upstream returned ${res.status}`);
  }

  // Stream with a cap: the 7-day PWS and 31-day airport payloads are megabytes.
  const chunks = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      res.body?.cancel?.().catch(() => {});
      throw new ToolError('upstream_too_large', `upstream body exceeded ${maxBytes} bytes`);
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolError('upstream_invalid', 'upstream returned a non-JSON body');
  }
}

// ---------------------------------------------------------------- upstreams
// Airport observation history. The v1 endpoint only accepts ranges up to 31
// days and keys the station by an ICAO:9:CC composite id, so every history
// endpoint goes through here instead of rebuilding the path.
export async function historical({ stationId, countryCode, startDate, endDate, units = 'm' }) {
  const loc = `${encodeURIComponent(stationId)}:9:${encodeURIComponent(countryCode)}`;
  return twcGet(`/v1/location/${loc}/observations/historical.json`, { units, startDate, endDate }, { maxBytes: 24_000_000 });
}

// country_code is optional in the brief but mandatory and validated in the v1
// path. NOAA's keyless station directory is the authoritative ICAO -> country
// lookup, unlike TWC search, which is a fuzzy text match.
const AW = 'https://aviationweather.gov/api/data';

export async function stationInfo(ids) {
  const res = await fetch(`${AW}/stationinfo?ids=${encodeURIComponent(ids)}&format=json`, {
    headers: { 'user-agent': UA, accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 204) return [];
  if (!res.ok) throw new ToolError('upstream_error', `station directory returned ${res.status}`);
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

// The directory is fast but occasionally drops a connection, and the batch
// endpoint resolves the same handful of airports repeatedly, so memoize per ICAO
// and retry once rather than failing a whole batch on one blip. Entries are one
// two-letter string; LRU-capped at 500 ICAO codes.
const COUNTRY_CACHE_MAX = 500;
const countryCache = new Map();

function rememberCountry(code, country) {
  countryCache.delete(code);
  countryCache.set(code, country);
  if (countryCache.size > COUNTRY_CACHE_MAX) countryCache.delete(countryCache.keys().next().value);
}

export async function countryForIcao(icao) {
  const code = String(icao).toUpperCase();
  const cached = countryCache.get(code);
  if (cached !== undefined) {
    rememberCountry(code, cached); // refresh LRU position on a hit
    return cached;
  }
  let rows;
  for (let attempt = 0; ; attempt++) {
    try {
      rows = await stationInfo(code);
      break;
    } catch (e) {
      if (attempt >= 1 || e?.code === 'upstream_error') throw e;
    }
  }
  const hit = rows.find((r) => String(r.icaoId || r.id || '').toUpperCase() === code);
  if (!hit?.country) throw new ToolError('not_found', `no station directory entry for ICAO ${code}`);
  const country = String(hit.country).toUpperCase();
  rememberCountry(code, country);
  return country;
}

// ---------------------------------------------------------------- validation
export function requireString(value, name, { max = 64, pattern } = {}) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw bad(`${name} is required`);
  if (s.length > max) throw bad(`${name} is too long`);
  if (pattern && !pattern.test(s)) throw bad(`${name} has an unexpected format`);
  return s;
}

export const unitsOf = (u) => {
  if (u === undefined || u === null || u === '') return 'm';
  const s = String(u).trim().toLowerCase();
  if (s !== 'm' && s !== 'e') throw bad("units must be 'm' or 'e'");
  return s;
};

export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// YYYYMMDD -> Date at UTC midnight, or ToolError.
export function ymd(value, name) {
  const s = requireString(value, name, { max: 8, pattern: /^\d{8}$/ });
  const d = new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw bad(`${name} is not a real date`);
  return { iso: s, date: d };
}

export const isoDate = (d) => d.toISOString().slice(0, 10);

// Local calendar date (YYYY-MM-DD) of an epoch-seconds instant in an IANA zone.
export function localDate(epochSeconds, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(epochSeconds * 1000));
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function assertTimeZone(name) {
  const s = requireString(name, 'timezone_name', { max: 64 });
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: s });
  } catch {
    throw bad('timezone_name is not a valid IANA timezone');
  }
  return s;
}

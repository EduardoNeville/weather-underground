# weather-underground (free stand-in)

Free, keyless stand-in for the paid `weather-underground` listing in the Openoid
catalog: 10 endpoints at `price_micros: 0`, implemented as native handlers over
the same public TWC JSON endpoints that `www.wunderground.com` calls from its own
pages. No account, no payment, no API key of your own.

- `handler.mjs` — `{ PROVIDER, ENDPOINTS, HANDLERS }` in Openoid's `free-data.mjs`
  shape. Row ids are `weather-underground--~<slug>`; the handler key equals the row id.
- `server.mjs` — Node 22 built-ins only: `GET /health`, `GET /openapi.json`,
  `POST /v1/run`.
- `test/smoke.mjs` — live shape checks against the origin.

## What it replaces

The 10 paid endpoints (0.01–0.02 USD/call), same names, same input parameters as
the published schema:

| endpoint | what it returns |
|---|---|
| `get_current_weather` | latest PWS observation (temp, humidity, wind, pressure, precip, UV, solar) |
| `get_pws_hourly_history` | last 7 days of hourly PWS summaries, metric |
| `get_forecast` | 7 daily rows with dayparts + 48 hourly rows for a lat/lon |
| `search` | cities/airports for a keyword, with coordinates, ICAO and PWS ids |
| `search_nearby_stations` | stations within a radius, sorted by distance, deduped |
| `get_historical_airport` | hourly airport observations for up to 31 days + `daily_summary` |
| `get_historical_airport_daily_maxima` | compact per-local-day maxima, gaps and duplicates |
| `get_historical_airport_temperature_series` | up to 366 local days of observations, stitched |
| `get_monthly_observations` | one calendar month, same enriched shape as the airport history |
| `get_airport_temperature_updates_batch` | incremental multi-station temperature rows for a ≤30 h window |

## How the "no key" part works

`api.weather.com` requires a key. `WU_API_KEY` is the primary path: when it is
set, only that key is used and it is never replaced. When it is unset,
`lib/twc.mjs` starts with a baked fallback TWC key and, if the upstream answers
401/403, reads the anonymous key that the WU site ships in its own HTML
(`/dashboard/pws/<id>` contains `"API_KEY":"…"`), caches it in memory, and
retries the request. A rejected baked key is non-fatal: it rotates to the page
key (one in-flight rotation shared by concurrent callers), and if the page
lookup fails the call returns a typed `upstream_unavailable` error instead of
crashing the process.

**This is fragile by construction.** It is a reverse-engineered private path, not
a published API:

- if WU rotates the key and changes the page markup, every call fails with
  `upstream_unavailable` until the regex in `lib/twc.mjs` or the page URL is updated;
- you can pin a key you obtained yourself with `WU_API_KEY=<key> node server.mjs`
  (when set it is the only key used: no baked fallback, no rotation);
- the baked fallback key stays because no permanent key exists yet;
- the key-discovery page is one extra request per cold start (when `WU_API_KEY` is
  unset), and one more each time the baked key is rejected.

No bypassing is involved: robots.txt disallows only `/bundle-next/` and
`/CHANGELOG.txt`, no page path we load is disallowed, there is no CAPTCHA, stealth
browser, proxy rotation or forged session. Requests send a descriptive
`OpenoidBot/0.1 (+https://openoid.eduardoneville.com)` User-Agent.

## What is missing versus the paid version

Weather Underground has no documented free API, so this is a stand-in, not a
supported contract:

- **No SLA, no stability guarantee.** The paid listing is a contract; this reads
  the site's own private JSON endpoints. Field names are whatever TWC currently
  emits, and nothing here is versioned against a spec.
- **QC and provenance are placeholders.** `get_historical_airport` emits `qc: null`
  and `provenance: null` on every row: TWC publishes neither. Derived endpoints
  report duplicate/gap counts, but there is no quality flag to trust.
- **PWS readings are `null` when the sensor is offline.** Observed live: `ILONDO440`
  currently answers with a timestamp, pressure and precipitation but `null`
  temperature/humidity/wind. A null is the truth here (no reading), never a guess.
- **Metric only for the PWS history and every historical endpoint.** Only
  `get_current_weather` and `get_forecast` honour `units: 'e'`; the rest are
  metric (`_c`, `_hpa`, `_kmh`, `_mm`).
- **Long series are stitched.** The upstream accepts at most 31 days per request,
  so `get_historical_airport_temperature_series` walks the range in ≤31-day
  batches, padding one day each side for local-date alignment. `response_metadata.batches`
  says how many upstream calls a response cost. The 31-day limit also caps
  `get_historical_airport` and `get_monthly_observations`.
- **The batch endpoint costs one upstream request per station.** 2 stations = 2
  requests, 150 stations = 150 requests, run 6 at a time, so a large batch is slow
  and rate-limit-sensitive by design. A station that fails lands in `errors[]`
  without failing the batch. This endpoint is capped at 200 stations per call.
- **Historical depth is per station, not uniform.** Probed: KJFK (US) returns
  hourly rows for 1949 and answers 400 for 1948; EFHK (FI) returns rows for 1997
  and answers 400 for 1996. So "how far back" depends on the station's archive,
  and a too-early `start_date` surfaces as an upstream 400, not an empty list.
- **Narrative text is English only** (`language: en-US` is hard-coded) and the
  upstream currently measures in whole degrees for many temperatures.
- **`search_nearby_stations` inherits the upstream limit** of 10 nearest stations
  per product type per input location, and accepts at most 25 input locations per
  call. `station_type: 'official'` filters to the upstream `airport` product
  (ICAO-coded airfields), not to a broader METAR/SYNOP set.
- **No response cache.** Every handler call is one (or a few) live upstream
  requests; repeated payloads are not memoised. Only small derived lookups are
  cached: the NOAA ICAO→country map (LRU cap 500 entries), per-timezone
  `Intl.DateTimeFormat` objects (LRU cap 512) and the rotated API key.
- **No raw HTML is parsed.** Everything returned is typed JSON projected from the
  upstream payload; unverifiable fields are dropped rather than guessed.

## Run it

```bash
node server.mjs            # HOST defaults to 0.0.0.0, PORT to 8080
```

- `GET /health` → `{ "ok": true, "provider": "weather-underground", "endpoints": 10 }`
- `GET /openapi.json` → OpenAPI 3.1 with `POST /v1/run`, the endpoint id enum and
  an `x-endpoints` block carrying each row's input schema
- `POST /v1/run` with `{ "endpoint": "weather-underground--~get_current_weather", "input": { "station_id": "ILONDO440" } }`
  → `{ ok: true, endpoint, data }`, or a 4xx/5xx `{ ok: false, error: { code, message } }`

The server validates `input` against the row's schema before calling the handler:
required fields must be present, declared types must match (no coercion) and
unknown properties are rejected where the schema says `additionalProperties: false`.
Request bodies are capped at 1 MB. Error codes: `invalid_input` (400),
`unknown_endpoint` (404), `not_found` (404), `method_not_allowed` (405),
`body_too_large` (413), `upstream_*` (502/503/504), `internal_error` (500).
Stack traces are logged, never returned.

Smoke test (live origin, exits non-zero with a `FAIL` line if anything breaks):

```bash
node test/smoke.mjs        # prints one line per check, then e.g. "62 ok"
```

Fixtures: PWS `ILONDO440`, lat/lon `40.71/-74.01`, `KJFK`/`US`/`America/New_York`,
`EFHK`/`FI`/`Europe/Helsinki`. Each live call is retried once, then reported as a
failure; nothing that did not run counts as `ok`.

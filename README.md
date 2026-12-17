# weather-underground (free stand-in)

Free, keyless stand-in for the paid `weather-underground` listing in the Openoid
catalog: 10 endpoints at `price_micros: 0`, implemented as native handlers over
the same public TWC JSON endpoints that `www.wunderground.com` calls from its own
pages. No account, no payment, no API key of your own. Endpoint list, runtime
contract and hosting facts are in [`BRIEF.md`](BRIEF.md); the paid-listing spec is
in [`UPSTREAM.md`](UPSTREAM.md).

## How the "no key" part works

`api.weather.com` requires a key. `WU_API_KEY` is the primary path: when set, only
that key is used and it is never replaced. When unset, `lib/twc.mjs` starts with a
baked fallback TWC key and, if the upstream answers 401/403, reads the anonymous
key the WU site ships in its own HTML (`/dashboard/pws/ILONDO440`), caches it in
memory and retries. A rejected baked key is non-fatal: it rotates to the page key
(one in-flight rotation shared by callers) or returns typed `upstream_unavailable`.

**This is fragile by construction** — a reverse-engineered private path, not a
published API. If WU changes its page markup, every call fails with
`upstream_unavailable` until the regex in `lib/twc.mjs` or the page URL is updated.
Pin a key with `WU_API_KEY=<key> node server.mjs` (see `BRIEF.md` § Secrets).

No bypassing is involved: robots.txt disallows only `/bundle-next/` and
`/CHANGELOG.txt`, no page path loaded here is disallowed, and there is no CAPTCHA,
stealth browser, proxy rotation or forged session. Requests send a descriptive
`OpenoidBot/0.1 (+https://openoid.eduardoneville.com)` User-Agent.

## What is missing versus the paid version

Weather Underground has no documented free API, so this is a stand-in, not a
supported contract:

- **No SLA, no stability guarantee.** The paid listing is a contract; this reads
  the site's own private JSON endpoints. Field names are whatever TWC currently
  emits.
- **QC and provenance are placeholders.** `get_historical_airport` emits `qc: null`
  and `provenance: null` on every row: TWC publishes neither. Derived endpoints
  report duplicate/gap counts, but there is no quality flag to trust.
- **PWS readings are `null` when the sensor is offline.** Observed live: `ILONDO440`
  can answer with a timestamp, pressure and precipitation but `null`
  temperature/humidity/wind. A null is the truth here, never a guess.
- **The current forecast day is `null` where it has not happened yet.** Observed
  live: `get_forecast` can return its first (in-progress local) daily row with
  `temperature_max`/`temperature_min` `null` and an empty first daypart. A null is
  the truth here too, and `test/smoke.mjs` accepts it rather than guessing.
- **Metric only for the PWS history and every historical endpoint.** Only
  `get_current_weather` and `get_forecast` honour `units: 'e'`; the rest are
  metric (`_c`, `_hpa`, `_kmh`, `_mm`).
- **Long series are stitched.** The upstream accepts at most 31 days per request,
  so `get_historical_airport_temperature_series` walks the range in ≤31-day
  batches, padding one day each side for local-date alignment. `response_metadata.batches`
  says how many upstream calls a response cost. The 31-day limit also caps
  `get_historical_airport` and `get_monthly_observations`.
- **The batch endpoint costs one upstream request per station.** 2 stations = 2
  requests, 150 stations = 150 requests, run 6 at a time; a station that fails
  lands in `errors[]` without failing the batch. Capped at 200 stations per call.
- **Historical depth is per station, not uniform.** KJFK returns hourly rows for
  1949 and answers 400 for 1948; EFHK returns rows for 1997 and answers 400 for
  1996. A too-early `start_date` surfaces as an upstream 400, not an empty list.
- **Narrative text is English only** (`language: en-US` is hard-coded) and the
  upstream measures in whole degrees for many temperatures.
- **`search_nearby_stations` inherits the upstream limit** of 10 nearest stations
  per product type per input location, and accepts at most 25 input locations per
  call. `station_type: 'official'` filters to the upstream `airport` product.
- **No response cache.** Every handler call is one (or a few) live upstream
  requests; only small derived lookups are cached (NOAA ICAO→country LRU 500,
  per-timezone formatters LRU 512, rotated API key).
- **No raw HTML is parsed.** Everything returned is typed JSON projected from the
  upstream payload; unverifiable fields are dropped rather than guessed.

## Run it

```bash
node server.mjs            # HOST defaults to 0.0.0.0, PORT to 8080
```

```bash
curl -s -X POST localhost:8080/v1/run \
  -H 'content-type: application/json' \
  -d '{"endpoint":"weather-underground--~get_forecast","input":{"lat":40.71,"lon":-74.01}}'
```

Success is `{ "ok": true, "endpoint": "<id>", "data": { ... } }`; failure is
`{ "ok": false, "error": { "code", "message" } }`. `GET /health` returns
`{ ok, provider, endpoints }`; `GET /openapi.json` returns OpenAPI 3.1 with one
schema per endpoint and an `x-endpoints` block. The server validates `input`
against the row's schema before calling the handler.

Smoke tests (live origin, sequential, retried once per call):

```bash
node test/smoke.mjs        # prints one line per check, then e.g. "62 ok"
node test/cache.mjs        # offline -> "cache ok"
node test/key.mjs          # offline key paths -> "key ok"
node test/contract.mjs     # offline HTTP contract -> "contract ok"
```

Fixtures: PWS `ILONDO440`, lat/lon `40.71/-74.01`, `KJFK`/`US`/`America/New_York`,
`EFHK`/`FI`/`Europe/Helsinki`.

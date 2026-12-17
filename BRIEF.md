# weather-underground — hosted server brief

Brief v1, 2026-12-15. Hosted service `weather-underground` on phalanx, registered at `https://gateway.openoid.eduardoneville.com` as provider `weather-underground`. Keyless (optional `WU_API_KEY` pin).

## Identity
- provider id: `weather-underground`
- directory: `~/projects/openoid-servers/weather-underground`
- display name: Weather Underground
- replaces: the paid `weather-underground` catalog listing (10 endpoints, $0.01–0.02/call, x402)
- category: `data`

## Agent metadata
- keywords: weather forecast, current weather, weather station, airport weather, historical weather, personal weather station, pws, hourly weather, weather history, temperature, precipitation, daily maxima, 7 day forecast, station search
- aliases: wunderground, wu, weather underground, twc, forecast, weather history
- not_for: no air quality (use `iqair`), no radar or satellite imagery, no severe-weather alerts, no streaming; historical endpoints cover airport stations only; metric-only except `get_current_weather` and `get_forecast`; no SLA or published API contract

## Endpoints
10 endpoints, canonical ids `weather_underground--<operation>` (for example `weather_underground--get_forecast`; the gateway slug replaces `-` with `_`). The raw repo ids (`weather-underground--~<operation>`) are aliases accepted by the gateway; this server's own `/v1/run` takes the repo id. Table generated from `handler.mjs` (descriptions truncated to one line):

| canonical id | name | one-line |
|---|---|---|
| `weather_underground--get_airport_temperature_updates_batch` | Airport temperature updates (batch) | Incremental batch fetch of airport temperature observations across multiple global stations |
| `weather_underground--get_current_weather` | Get current conditions | Get current weather conditions for a PWS station |
| `weather_underground--get_forecast` | Get forecast | Retrieve 7-day daily and 2-day hourly weather forecasts for a latitude/longitude |
| `weather_underground--get_historical_airport` | Get airport station history | Hourly weather observations for an airport station over a date range of up to 31 days, with station metadata, row-level enrichment and a… |
| `weather_underground--get_historical_airport_daily_maxima` | Get daily maxima | Retrieve daily temperature maxima for an airport station, grouped by local calendar date in the specified IANA timezone |
| `weather_underground--get_historical_airport_temperature_series` | Get temperature series | Retrieve a complete year-scale airport observation temperature series for settlement calibration |
| `weather_underground--get_monthly_observations` | Get monthly observations | All hourly observations for a specific month at an airport station, in the same enriched format as get_historical_airport… |
| `weather_underground--get_pws_hourly_history` | Get station hourly history | Retrieve the last 7 days of hourly observations for a PWS station |
| `weather_underground--search` | Search locations | Search for locations and weather stations by keyword |
| `weather_underground--search_nearby_stations` | Find nearby stations | Search for nearby weather stations within a configurable radius of one or more input locations |

## Runtime contract
- `PORT` env (server defaults to 8080; the container sets it explicitly), `HOST` env (defaults to `0.0.0.0`)
- `GET /health` → `{"ok":true,"provider":"weather-underground","endpoints":10}`
- `GET /openapi.json` → OpenAPI 3.1 with `POST /v1/run`, the endpoint id enum and an `x-endpoints` block carrying each row's input schema
- `POST /v1/run` `{"endpoint":"<id>","input":{…}}` → `{"ok":true,"endpoint","data"}` or `{"ok":false,"error":{"code","message"}}`; body limit 1 MB
- server validates `input` against the row's schema before calling the handler (required fields, declared types, enum, `additionalProperties: false`; no coercion)
- status map: 400 `invalid_input`, 404 `unknown_endpoint`/`not_found`, 405 `method_not_allowed`, 413 `body_too_large`, 502 `upstream_error`/`upstream_invalid`/`upstream_too_large`, 503 `upstream_unavailable`, 504 `upstream_timeout`, 500 `internal_error`
- upstream budget: 20 s total per `/v1/run` request across all upstream calls (key-discovery page and NOAA station directory included), safely under the 25 s gateway ceiling; every fetch aborts at the remaining budget, timeouts surface as typed 504 `upstream_timeout` and DNS/connection failures as typed 503 `upstream_unavailable`; response cap 12 MB (airport history 24 MB)
- no response cache; bounded derived state: NOAA ICAO→country map LRU 500 entries, per-timezone `Intl.DateTimeFormat` LRU 512 entries, rotated API key single in-flight
- one upstream request per station in the batch endpoint (6 concurrent, up to 200 stations, window ≤30 h); history endpoints batch in ≤31-day windows (monthly = whole month; temperature series ≤366 days)

## Upstream
- origin hosts: `api.weather.com` v1/v2/v3 JSON (the endpoints `www.wunderground.com` itself calls), `www.wunderground.com` for the anonymous key embedded in its dashboard page, `aviationweather.gov/api/data` for ICAO→country lookup
- User-Agent: `OpenoidBot/0.1 (+https://openoid.eduardoneville.com)`
- robots.txt: `wunderground.com` disallows only `/bundle-next/` and `/CHANGELOG.txt`; no page path used here is disallowed; no CAPTCHA, stealth browser, proxy rotation or forged session
- quirks: the TWC key is a reverse-engineered private path (`WU_API_KEY` pins it; otherwise a baked fallback rotates to the page key); upstream history covers whole station-local days and caps each request at 31 days; `qc` and `provenance` are always `null`; PWS sensors can be offline (nulls, never guessed); narrative text is English only; historical depth varies per station

## Secrets
`WU_API_KEY` (optional). When set it is the primary and only key used — it is never replaced, and a rejected pinned key is a typed `upstream_unavailable` error. When unset, a baked fallback TWC key is tried and rotated to the anonymous key in the WU dashboard page if rejected. Hosting risk: the baked fallback has no permanent key behind it; pin `WU_API_KEY` via the compose env (`${WU_API_KEY:-}` from a 0640 host env file) if calls start failing with `upstream_unavailable`.

## Hosting
- compose service `weather-underground` in `~/projects/openoid-gateway/deploy/docker-compose.yml`, internal port 8080, healthcheck `/health`, optional `WU_API_KEY` env
- image `ghcr.io/eduardoneville/openoid-servers:${OPENOID_GW_TAG:-latest}` (one image for all 14 servers, `deploy/Dockerfile.servers`); limits 192 MB / 0.5 CPU; `restart: unless-stopped`
- gateway route `https://gateway.openoid.eduardoneville.com` provider `weather-underground`; registry entry generated from `handler.mjs` by `node scripts/build-registry.mjs` in `~/projects/openoid-gateway`
- deploy: push `openoid-gateway` `main` (CI rebuilds both images and runs `docker compose up -d --wait`); recreate the backend after a submodule bump

## Verification
- `node test/smoke.mjs` → live origin, prints `62 ok` (~4 s); `node test/cache.mjs` → `cache ok`; `node test/key.mjs` → `key ok`; `node test/contract.mjs` → offline HTTP contract, prints `contract ok`
- contract check (after `PORT=8080 node server.mjs`):
  - `curl -s localhost:8080/health` → `{"ok":true,"provider":"weather-underground","endpoints":10}`
  - `curl -s localhost:8080/openapi.json` → OpenAPI document naming all 10 ids
  - `curl -s -X POST localhost:8080/v1/run -H 'content-type: application/json' -d '{"endpoint":"weather-underground--~get_forecast","input":{"lat":40.71,"lon":-74.01}}'` → `{"ok":true,...}`
- both pass before the gateway registers it

## Pointers
`UPSTREAM.md` (reverse-engineering brief, input specs), `README.md` (run it, measured gaps vs paid), `AGENTS.md` (rules for editing this repo).

# UPSTREAM — reverse-engineering brief (historical): Weather Underground (`weather-underground`)

Generated 2026-12-14 from `~/projects/openoid/data/catalog.json` and
`data/harvest/details.jsonl`. Everything below was measured from this host; re-verify before trusting it.

## What the paid listing sells

Forecasts and historical weather from airport and personal weather stations worldwide.

- catalog: **10 endpoints**, `access: x402`, billed x402 on eip155:8453, eip155:143
- price range: 0.01 – 0.02 USD per call
- the marketplace documents it at `https://parse.bot/marketplace/wunderground-com-api` — a generated scraper page, not an API

## The origin

- base URLs: `https://www.wunderground.com`, `https://api.weather.com`
- wall: none for pages; api.weather.com wants a key

| url | measured 2026-12-14 | note |
|---|---|---|
| `https://www.wunderground.com/weather/us/new-york/10007` | 200 text/html 173555B | SSR page with an embedded JSON blob |
| `https://api.weather.com/v3/wx/conditions/current?geocode=40.71,-74.01&format=json` | 401 application/json 159B | error envelope — needs apiKey |
| `https://www.wunderground.com/robots.txt` | 200 text/plain AmazonS3 | 2 disallows: /bundle-next/ /CHANGELOG.txt |

## What the workspace already verified

- verdict: **none** — Current conditions, forecasts, historical airport/PWS data, air quality
- no-route reason: Requires API key (IBM). No keyless tier.
- `keyless` National Weather Service API — https://api.weather.gov/points/{lat},{lon} (200, 3894B) Official US government weather. Requires descriptive User-Agent (e.g., 'OpenoidBot/0.1 +contact'). Returns forecast/observation URLs. No key.
- `keyless` Open-Meteo Weather API — https://api.open-meteo.com/v1/forecast (200, 931B) Global weather forecasts (GFS, ECMWF, etc.). Current + 7-day daily + hourly. No key. Generous rate limits.
- `keyless` Open-Meteo Historical Weather — https://archive-api.open-meteo.com/v1/archive (200, 1024B) Historical reanalysis data (ERA5). Up to 40 years back. No key.

## The specification you must reproduce

### `weather-underground--~get_airport_temperature_updates_batch`
- **get_airport_temperature_updates_batch** — `GET /get_airport_temperature_updates_batch`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Retrieve newly available TWC airport temperature observations for multiple global airport stations in one incremental batch request. Returns only rows where observed_at_utc is strictly after since_utc and at or before through_utc, supporting causal progressive daily-maximum forecasting. The since_utc to through_utc window must not exceed 30 hours (recovery/bootstrap lookback). Each station is fetched independently — one failed station does not fail the entire batch. Observations are deduplicated by station and observed_at_utc. Returns a next_cursor_utc equal to retrieved_at for the caller to use as since_utc on the next poll. Metric output only. Supports at least 150 stations per request.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "stations": {
    "description": "JSON array of station objects, each with station_id (ICAO code), country_code (two-letter ISO), and timezone_name (IANA). Example: [{\"station_id\":\"KJFK\",\"country_code\":\"US\",\"timezone_name\":\"America/New_York\"}].",
    "type": "string"
   },
   "since_utc": {
    "description": "ISO-8601 UTC timestamp. Only observations with observed_at_utc strictly after this value are returned. Supports up to 30-hour lookback from through_utc.",
    "type": "string"
   },
   "through_utc": {
    "description": "ISO-8601 UTC timestamp. Upper bound (inclusive) for observations returned.",
    "type": "string"
   }
  },
  "required": [
   "since_utc",
   "stations",
   "through_utc"
  ]
 }
}
```
### `weather-underground--~get_current_weather`
- **Get current conditions** — `GET /get_current_weather`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Get current weather conditions for a PWS station. Returns the most recent observation including temperature, humidity, wind speed/direction, solar radiation, pressure, precipitation, and UV index. The station_id should be a PWS ID (e.g. ILONDO440) obtainable from the search endpoint's pwsId field.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "station_id": {
    "description": "PWS Station ID (e.g. ILONDO440). Obtain from search endpoint's pwsId field.",
    "type": "string"
   },
   "units": {
    "description": "Unit system: 'm' for metric, 'e' for english/imperial.",
    "type": "string"
   }
  },
  "required": [
   "station_id"
  ]
 }
}
```
### `weather-underground--~get_forecast`
- **Get forecast** — `GET /get_forecast`
- price: $0.0200 (fixed), category `data`, tags `weather`
- Retrieve 7-day daily and 2-day hourly weather forecasts for a latitude/longitude. Daily forecast includes temperature ranges, precipitation, moon/sun times, and narrative summaries with daypart breakdowns. Hourly forecast includes temperature, precipitation chance, wind, UV, and weather phrases. Coordinates can be obtained from the search endpoint.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "lon": {
    "description": "Longitude of the location.",
    "type": "number"
   },
   "units": {
    "description": "Unit system: 'm' for metric, 'e' for english/imperial.",
    "type": "string"
   },
   "lat": {
    "description": "Latitude of the location.",
    "type": "number"
   }
  },
  "required": [
   "lat",
   "lon"
  ]
 }
}
```
### `weather-underground--~get_historical_airport`
- **Get airport station history** — `GET /get_historical_airport`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Access historical weather observations for an airport station over a date range. Returns hourly observations enriched with timestamp fields, temperature unit, row type classification, and QC/provenance placeholders. Includes response-level metadata (row count, missing hours, warnings), station metadata, and a daily_summary block with derived and source-published daily temperature maxima. Date range should not exceed 31 days.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "end_date": {
    "description": "End date in YYYYMMDD format.",
    "type": "string"
   },
   "country_code": {
    "description": "Two-letter ISO country code for the station (e.g. US, GB).",
    "type": "string"
   },
   "station_id": {
    "description": "Airport station ICAO code (e.g. KJFK, EGLL). Obtain from search endpoint's icaoCode field.",
    "type": "string"
   },
   "start_date": {
    "description": "Start date in YYYYMMDD format.",
    "type": "string"
   }
  },
  "required": [
   "end_date",
   "start_date",
   "station_id"
  ]
 }
}
```
### `weather-underground--~get_historical_airport_daily_maxima`
- **Get daily maxima** — `GET /get_historical_airport_daily_maxima`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Retrieve daily temperature maxima for an airport station, grouped by local calendar date in the specified IANA timezone. Uses the same metric observation source as get_historical_airport but returns only compact per-day summaries with max temperature, observation counts, gap analysis, and duplicate detection. DST transitions are handled automatically. Date range should not exceed 31 days.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "end_date": {
    "description": "End date in YYYYMMDD format.",
    "type": "string"
   },
   "country_code": {
    "description": "Two-letter ISO country code for the station (e.g. FI, US).",
    "type": "string"
   },
   "station_id": {
    "description": "Airport station ICAO code (e.g. EFHK, KJFK). Obtain from search endpoint's icaoCode field.",
    "type": "string"
   },
   "timezone_name": {
    "description": "IANA timezone name for local date grouping (e.g. Europe/Helsinki, America/New_York). DST transitions are handled automatically.",
    "type": "string"
   },
   "start_date": {
    "description": "Start date in YYYYMMDD format.",
    "type": "string"
   }
  },
  "required": [
   "end_date",
   "start_date",
   "station_id",
   "timezone_name"
  ]
 }
}
```
### `weather-underground--~get_historical_airport_temperature_series`
- **Get temperature series** — `GET /get_historical_airport_temperature_series`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Retrieve a complete year-scale airport observation temperature series for settlement calibration. Returns every observation within the requested local-date range (up to 366 days), preserving the full intraday path. Observations are deduplicated by valid_time_gmt, grouped by local calendar date using the specified IANA timezone, and sorted chronologically. Includes compact daily maxima derived from the returned rows. Internally batches requests to the upstream 31-day-limited API.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "end_date": {
    "description": "End date in YYYYMMDD format, inclusive local calendar date.",
    "type": "string"
   },
   "country_code": {
    "description": "Two-letter ISO country code for the station (e.g. FI, US).",
    "type": "string"
   },
   "station_id": {
    "description": "Airport station ICAO code (e.g. EFHK, KJFK). Obtain from search endpoint's icaoCode field.",
    "type": "string"
   },
   "timezone_name": {
    "description": "IANA timezone name for local date grouping (e.g. Europe/Helsinki, America/New_York). DST transitions are handled automatically.",
    "type": "string"
   },
   "start_date": {
    "description": "Start date in YYYYMMDD format, interpreted as a local calendar date.",
    "type": "string"
   }
  },
  "required": [
   "country_code",
   "end_date",
   "start_date",
   "station_id",
   "timezone_name"
  ]
 }
}
```
### `weather-underground--~get_monthly_observations`
- **Get monthly observations** — `GET /get_monthly_observations`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Get all hourly observations for a specific month at an airport station. Internally queries the full date range of the specified month. Returns the same enriched observation format as get_historical_airport with station_metadata, response_metadata, daily_summary, and data_source_note. Useful for bulk historical analysis of a complete calendar month.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "country_code": {
    "description": "Two-letter ISO country code for the station (e.g. US, GB).",
    "type": "string"
   },
   "month": {
    "description": "Month number, 1 through 12.",
    "type": "integer"
   },
   "year": {
    "description": "Year (e.g. 2024).",
    "type": "integer"
   },
   "station_id": {
    "description": "Airport station ICAO code (e.g. KJFK, EGLL).",
    "type": "string"
   }
  },
  "required": [
   "month",
   "station_id",
   "year"
  ]
 }
}
```
### `weather-underground--~get_pws_hourly_history`
- **Get station hourly history** — `GET /get_pws_hourly_history`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Retrieve the last 7 days of hourly observations for a PWS station. Includes temperature highs/lows, humidity, wind speed/gusts, solar radiation, UV, dewpoint, and precipitation totals in a metric sub-object. The station_id should be a PWS ID obtainable from the search endpoint's pwsId field.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "station_id": {
    "description": "PWS Station ID (e.g. ILONDO440). Obtain from search endpoint's pwsId field.",
    "type": "string"
   }
  },
  "required": [
   "station_id"
  ]
 }
}
```
### `weather-underground--~search`
- **Search locations** — `GET /search`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Search for locations and weather stations by keyword. Returns matching cities and airports with coordinates, country codes, ICAO codes, PWS IDs, and place identifiers as parallel arrays (one index per location). Use returned station IDs and coordinates as inputs to other endpoints.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "query": {
    "description": "Location search keyword (e.g. London, New York, Tokyo).",
    "type": "string"
   }
  },
  "required": [
   "query"
  ]
 }
}
```
### `weather-underground--~search_nearby_stations`
- **Find nearby stations** — `GET /search_nearby_stations`
- price: $0.0100 (fixed), category `data`, tags `weather`
- Search for nearby weather stations within a configurable radius of one or more input locations. Accepts lat/lon coordinates or station IDs (ICAO or PWS). Returns all matching stations sorted by distance, deduplicated across multiple inputs, with each station listing all input locations it is near. The upstream API returns up to 10 nearest stations per product type per input location. When station_type is 'official', only professionally operated stations (METAR, SYNOP, airport with ICAO code) are returned.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "radius_km": {
    "description": "Search radius in kilometres. Stations beyond this distance are excluded.",
    "type": "number"
   },
   "locations": {
    "description": "JSON array of input location objects. Each object has either lat/lon (e.g. {\"lat\":51.5,\"lon\":-0.12}) or station_id (e.g. {\"station_id\":\"KJFK\"}). ICAO codes and PWS IDs are supported.",
    "type": "string"
   },
   "station_type": {
    "description": "Filter by station type. Set to 'official' to return only professionally operated stations (airport, METAR, SYNOP). When omitted, all station types are returned including personal weather stations.",
    "type": "string"
   }
  },
  "required": [
   "locations"
  ]
 }
}
```

# AGENTS — editing this hosted server

This repo is one of the 14 free stand-in servers behind the Openoid gateway
(`https://gateway.openoid.eduardoneville.com`). Hosting contract + endpoint
metadata: `BRIEF.md`. Upstream reverse-engineering notes: `UPSTREAM.md`.
Human quickstart: `README.md`.

## Commands

```sh
node --check handler.mjs
node --check server.mjs
node test/cache.mjs       # offline, prints "cache ok"
node test/key.mjs         # offline key-path check, prints "key ok"
node test/upstream.mjs    # offline upstream client check, prints "upstream ok"
node test/smoke.mjs       # live network, exits 0, prints "62 ok"
```

Contract check: start the server (`PORT=8080 node server.mjs`) and hit
`GET /health`, `GET /openapi.json`, and one `POST /v1/run`
(`{"endpoint":"weather-underground--~get_forecast","input":{"lat":40.71,"lon":-74.01}}`).

## What never to change

- provider id `weather-underground`, repo/row ids `weather-underground--~<operation>`,
  and the handler key in `handler.mjs` (the key equals the row id).
- input field names and `required` lists in each endpoint's exported `input`
  schema: the server validates against it, so the schema must match what the
  handler itself requires (for example `since_utc`, `stations`, `through_utc` are
  all required by the batch endpoint).
- the HTTP envelope: `{ok:true,endpoint,data}` / `{ok:false,error:{code,message}}`,
  routes `/health`, `/openapi.json`, `/v1/run`, and the status map (400, 404, 405,
  413, 502, 503, 504, 500).
- key handling: `WU_API_KEY` when set is the only key used and is never rotated;
  the baked fallback rotation stays non-fatal; robots.txt compliance, the
  `OpenoidBot/0.1` User-Agent and the bounded caches/LRU caps.

## Rules

- Node 22+ built-ins only. Zero npm dependencies; do not add `node_modules`.
- One handler per file under `endpoints/`; shared TWC/validation helpers live in
  `lib/twc.mjs`; `handler.mjs` only wires modules to rows.
- Return typed JSON, never raw HTML or upstream payloads; drop unverifiable
  fields to `null` rather than guessing.

## Where facts live

- `BRIEF.md` — hosting contract, runtime, upstream, secrets, verification.
- `UPSTREAM.md` — historical reverse-engineering brief and input specs.
- `README.md` — run instructions and measured gaps vs the paid listing.

## Done means

`node --check handler.mjs` and `node --check server.mjs` pass, `node test/cache.mjs`,
`node test/key.mjs`, `node test/contract.mjs` and `node test/smoke.mjs` exit 0,
`/health` + `/openapi.json` + one `/v1/run` check pass, and the commit is clean on `master`.

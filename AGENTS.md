# Contract

You are building a **free stand-in for one paid provider**, in its own repo, to be
served through Openoid. The parent workspace is `~/projects/openoid` — read it,
do not edit it (except where this file says to).

## What "provided through Openoid" means

Openoid serves catalog rows by calling an upstream: `base_url + path` with a fixed
auth scheme (`src/executor.mjs`), or by running a **native free handler** from
`src/free-*.mjs` (`{ id, provider, name, description, input, handler }` rows plus a
`handler({...input})` function that returns a plain object). A native handler is
the only path that can turn scraped HTML into typed JSON, so that is what you build.

## Deliverables in this repo

1. `handler.mjs` — exports `{ PROVIDER, ENDPOINTS, HANDLERS }` in exactly the shape
   of `~/projects/openoid/src/free-data.mjs`: `PROVIDER` is one object
   `{ id, name, description, url, docs_url }`; `ENDPOINTS` are rows with
   `{ id, provider, name, description, price_micros: 0, category, tags, handler, input }`
   using the same input spec as `BRIEF.md` (keep the parameter names, tighten nothing
   away); `HANDLERS` maps handler id → `async (input) => object`. Copy helpers from
   `src/tools.mjs` (`fetchDoc`, `assertPublicUrl`, `htmlToText`, `ToolError`) by
   importing them from the openoid path or reimplementing them locally — no npm deps.
2. `server.mjs` — Node 22 built-ins only. `GET /health`, `GET /openapi.json`,
   `POST /v1/run {endpoint, input}` → `{ ok, endpoint, data }` or `{ ok:false, error:{code,message} }`.
3. `test/smoke.mjs` — `node test/smoke.mjs`, exits 0, prints `N ok`. It must hit
   the live origin at least once per handler group and assert the shape, not just
   the status code.
4. `README.md` — what it replaces, what is missing versus the paid version, and how
   to run it.

## Rules

- **No credentials, no payment.** Every call must work anonymously. If a source now
  needs a key, find the public alternative and say so.
- **No bypassing protection.** No CAPTCHA solving, no stealth browsers, no proxy
  rotation, no forged sessions. If `robots.txt` disallows the path for `*`, do not
  scrape it: pick the documented free source (e.g. SEC EDGAR for Form 4) or report
  the gap in the README.
- Respect rate limits: one request per handler call, a descriptive User-Agent, and
  a caching layer if the smoke test needs more than a handful of calls.
- Return typed data, never raw HTML. Drop fields you cannot verify rather than
  guessing. An empty list is a valid answer; a wrong field is not.
- Keep the input parameter names from `BRIEF.md` so Openoid's catalog rows and the
  published schema keep matching.

## Swarm

Use `subagent` with a workflow: `parallel` children, **one per endpoint group**
(group the endpoints in `BRIEF.md` by what they fetch — quote, earnings, screener …),
each child writing its handler into this repo, then one child to reconcile into a
single `handler.mjs`, write `server.mjs` + `test/smoke.mjs`, and run the smoke test.
Keep children from editing the same file at once: children may only write
`endpoints/<handler-id>.mjs`, the reconciler owns `handler.mjs`.

// Offline check of lib/twc.mjs upstream error/timeout/budget handling and the
// 204 empty-body path. Run with: node test/upstream.mjs
import assert from 'node:assert/strict';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

process.env.WU_API_KEY = 'test-key';
const twc = await import('../lib/twc.mjs?case=upstream');

// 1. fetch timeout -> typed upstream_timeout (never a raw DOMException)
globalThis.fetch = async () => {
  throw timeoutError();
};
await assert.rejects(twc.twcGet('/v1/test.json'), (err) => err.code === 'upstream_timeout');

// 2. network/DNS failure -> typed upstream_unavailable (never a raw TypeError)
globalThis.fetch = async () => {
  throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
};
await assert.rejects(twc.twcGet('/v1/test.json'), (err) => err.code === 'upstream_unavailable');

// 3. 204/no body -> null, not a TypeError while iterating res.body
globalThis.fetch = async () => new Response(null, { status: 204 });
assert.equal(await twc.twcGet('/v2/pws/observations/current'), null);
globalThis.fetch = async () => new Response('', { status: 200 });
assert.equal(await twc.twcGet('/v2/pws/observations/current'), null);
const { handler: currentWeather } = await import('../endpoints/get_current_weather.mjs?case=204');
globalThis.fetch = async () => new Response(null, { status: 204 });
await assert.rejects(currentWeather({ station_id: 'NOPE' }), (err) => err.code === 'not_found');

// 4. Per-request budget spans sequential calls: timeout is typed and no further fetch runs
let fetches = 0;
globalThis.fetch = (url, init) => {
  fetches++;
  if (fetches === 1) return Promise.resolve(json({ ok: 1 }));
  return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
};
await twc.withUpstreamBudget(async () => {
  assert.deepEqual(await twc.twcGet('/v1/first.json'), { ok: 1 });
  await assert.rejects(twc.twcGet('/v1/second.json'), (err) => err.code === 'upstream_timeout');
  await assert.rejects(twc.twcGet('/v1/third.json'), (err) => err.code === 'upstream_timeout');
}, 40);
assert.equal(fetches, 2, 'an exhausted budget makes no further upstream call');

// 5. Station directory: malformed JSON is typed invalid; timeout is not retried
globalThis.fetch = async () => new Response('{not json', { status: 200 });
await assert.rejects(twc.stationInfo('KJFK'), (err) => err.code === 'upstream_invalid');
let dirCalls = 0;
globalThis.fetch = async () => {
  dirCalls++;
  throw timeoutError();
};
await assert.rejects(twc.countryForIcao('ZZZZ'), (err) => err.code === 'upstream_timeout');
assert.equal(dirCalls, 1, 'countryForIcao must not retry a timeout');

// 6. Baked-key rotation timeout and failure stay typed
delete process.env.WU_API_KEY;
globalThis.fetch = async (url) => {
  if (String(url).startsWith('https://www.wunderground.com/')) throw timeoutError();
  return json({ message: 'unauthorized' }, 401);
};
const rotateTimeout = await import('../lib/twc.mjs?case=rotate-timeout');
await assert.rejects(rotateTimeout.twcGet('/v1/test.json'), (err) => err.code === 'upstream_timeout');

globalThis.fetch = async (url) =>
  String(url).startsWith('https://www.wunderground.com/') ? new Response('down', { status: 500 }) : json({ message: 'unauthorized' }, 401);
const rotateFail = await import('../lib/twc.mjs?case=rotate-fail');
await assert.rejects(rotateFail.twcGet('/v1/test.json'), (err) => err.code === 'upstream_unavailable');

console.log('upstream ok');

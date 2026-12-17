// Offline check of lib/twc.mjs key handling: WU_API_KEY is exclusive, and a
// rejected baked key rotates to the public page key without crashing.
// Run with: node test/key.mjs
import assert from 'node:assert/strict';

const calls = [];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const stubFetch = (handler) => {
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return handler(String(url));
  };
};

// 1. WU_API_KEY set: used exclusively
process.env.WU_API_KEY = 'env-key';
stubFetch((url) => {
  assert.match(url, /apiKey=env-key/);
  return json({ ok: 1 });
});
const pinned = await import('../lib/twc.mjs?case=pinned-ok');
assert.deepEqual(await pinned.twcGet('/v1/test.json'), { ok: 1 });
assert.equal(calls.length, 1);

// 2. WU_API_KEY rejected: typed error, no rotation, no process crash
calls.length = 0;
stubFetch(() => json({ message: 'unauthorized' }, 401));
const pinnedBad = await import('../lib/twc.mjs?case=pinned-bad');
await assert.rejects(pinnedBad.twcGet('/v1/test.json'), (err) => err.code === 'upstream_unavailable');
assert.deepEqual(calls, ['https://api.weather.com/v1/test.json?apiKey=env-key'], 'pinned key is never swapped');

// 3. WU_API_KEY unset, baked key rejected: rotate to the page key and retry
delete process.env.WU_API_KEY;
calls.length = 0;
stubFetch((url) => {
  if (url.startsWith('https://www.wunderground.com/')) return new Response('"API_KEY":"pagekey"', { status: 200 });
  if (url.includes('apiKey=f6d2efe5720d47ea92efe5720df7eaa8')) return json({ message: 'unauthorized' }, 401);
  if (url.includes('apiKey=pagekey')) return json({ ok: 2 });
  return json({ message: 'unexpected key' }, 401);
});
const rotating = await import('../lib/twc.mjs?case=rotate');
assert.deepEqual(await rotating.twcGet('/v1/test.json'), { ok: 2 });
assert.equal(calls.length, 3, 'baked key attempt, page discovery, retry');

// 4. Rotation failure is a typed error, never fatal
calls.length = 0;
stubFetch((url) => (url.startsWith('https://www.wunderground.com/')
  ? new Response('down', { status: 500 })
  : json({ message: 'unauthorized' }, 401)));
const broken = await import('../lib/twc.mjs?case=rotate-fail');
await assert.rejects(broken.twcGet('/v1/test.json'), (err) => err.code === 'upstream_unavailable');
assert.equal(calls.length, 2);

// 5. Two concurrent 401-fallback calls share ONE key-discovery page fetch and both retry
calls.length = 0;
stubFetch(async (url) => {
  if (url.startsWith('https://www.wunderground.com/')) {
    await new Promise((r) => setTimeout(r, 10));
    return new Response('"API_KEY":"pagekey"', { status: 200 });
  }
  if (url.includes('apiKey=pagekey')) return json({ ok: 3 });
  return json({ message: 'unauthorized' }, 401);
});
const single = await import('../lib/twc.mjs?case=single-flight');
const [first, second] = await Promise.all([single.twcGet('/v1/a.json'), single.twcGet('/v1/b.json')]);
assert.deepEqual(first, { ok: 3 });
assert.deepEqual(second, { ok: 3 });
assert.equal(calls.filter((u) => u.startsWith('https://www.wunderground.com/')).length, 1, 'concurrent rotations share one page fetch');
assert.equal(calls.length, 5, 'two 401 attempts, one page discovery, two retries');

console.log('key ok');

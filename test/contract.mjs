// Offline HTTP contract check: spawns server.mjs on an ephemeral loopback port
// with a preloaded fetch stub so no live upstream is touched.
// Run with: node test/contract.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ENDPOINTS } from '../handler.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STUB = new URL('./contract-stub.mjs', import.meta.url).href;
const FORECAST = 'weather-underground--~get_forecast';

const child = spawn(process.execPath, ['--import', STUB, 'server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, HOST: '127.0.0.1', PORT: '0', WU_API_KEY: 'contract-test-key' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += chunk;
});

const start = new Promise((resolve, reject) => {
  let stdout = '';
  const timer = setTimeout(() => reject(new Error(`server did not start: ${stderr}`)), 10_000);
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    const m = stdout.match(/on http:\/\/[^:]+:(\d+)/);
    if (m) {
      clearTimeout(timer);
      resolve(Number(m[1]));
    }
  });
  child.on('error', (e) => {
    clearTimeout(timer);
    reject(e);
  });
  child.on('exit', (code) => {
    clearTimeout(timer);
    reject(new Error(`server exited ${code}: ${stderr}`));
  });
});

const postJson = (base, path, body) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
const run = (base, input) => postJson(base, '/v1/run', JSON.stringify({ endpoint: FORECAST, input }));

async function expectError(res, status, code) {
  assert.equal(res.status, status, `status ${status} for ${code}`);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  const text = await res.text();
  assert.doesNotMatch(text, /<html|<!doctype/i);
  assert.doesNotMatch(text, /\n\s+at\s/);
  const body = JSON.parse(text);
  assert.deepEqual(Object.keys(body).sort(), ['error', 'ok']);
  assert.equal(body.ok, false);
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message']);
  assert.equal(body.error.code, code);
  assert.equal(typeof body.error.message, 'string');
  assert.ok(body.error.message.length > 0);
}

try {
  const base = `http://127.0.0.1:${await start}`;

  // health
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, provider: 'weather-underground', endpoints: 10 });
  await expectError(await fetch(`${base}/health`, { method: 'POST' }), 405, 'method_not_allowed');

  // openapi
  const openRes = await fetch(`${base}/openapi.json`);
  assert.equal(openRes.status, 200);
  const doc = await openRes.json();
  assert.equal(doc.openapi, '3.1.0');
  assert.ok(doc.paths['/v1/run']?.post);
  assert.ok(doc.paths['/openapi.json']?.get);
  assert.deepEqual(
    doc.paths['/v1/run'].post.requestBody.content['application/json'].schema.properties.endpoint.enum,
    ENDPOINTS.map((row) => row.id),
  );
  assert.equal(doc['x-endpoints'].length, 10);
  assert.deepEqual(
    doc['x-endpoints'].map(({ id, input }) => ({ id, input })),
    ENDPOINTS.map(({ id, input }) => ({ id, input })),
  );
  const responses = doc.paths['/v1/run'].post.responses;
  const expectedResponses = {
    400: 'invalid_input',
    404: 'unknown_endpoint',
    405: 'method_not_allowed',
    413: 'body_too_large',
    500: 'internal_error',
    502: 'upstream_error',
    503: 'upstream_unavailable',
    504: 'upstream_timeout',
  };
  for (const [status, code] of Object.entries(expectedResponses)) {
    assert.ok(responses[status], `openapi documents ${status}`);
    assert.match(responses[status].description, new RegExp(code), `response ${status} names ${code}`);
  }
  await expectError(await fetch(`${base}/openapi.json`, { method: 'POST' }), 405, 'method_not_allowed');

  // success envelope through the offline stub
  const okRes = await run(base, { lat: 40.71, lon: -74.01 });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.deepEqual(Object.keys(okBody).sort(), ['data', 'endpoint', 'ok']);
  assert.equal(okBody.ok, true);
  assert.equal(okBody.endpoint, FORECAST);
  assert.equal(typeof okBody.data, 'object');
  assert.equal(okBody.data.latitude, 40.71);
  assert.equal(okBody.data.longitude, -74.01);

  // request and validation errors
  await expectError(await postJson(base, '/v1/run', '{not json'), 400, 'invalid_input');
  await expectError(await postJson(base, '/v1/run', JSON.stringify({ input: {} })), 400, 'invalid_input');
  await expectError(
    await postJson(base, '/v1/run', JSON.stringify({ endpoint: 'weather-underground--~nope', input: {} })),
    404,
    'unknown_endpoint',
  );
  await expectError(await run(base, { lat: 40.71 }), 400, 'invalid_input');
  await expectError(await run(base, { lat: '40.71', lon: -74.01 }), 400, 'invalid_input');
  await expectError(await run(base, { lat: 40.71, lon: -74.01, extra: true }), 400, 'invalid_input');
  await expectError(await postJson(base, '/v1/run', 'x'.repeat(1_000_100)), 413, 'body_too_large');
  await expectError(await fetch(`${base}/v1/run`), 405, 'method_not_allowed');
  await expectError(await fetch(`${base}/no-such-route`), 404, 'not_found');

  // upstream failures mapped through the stub
  await expectError(await run(base, { lat: 50, lon: 50 }), 502, 'upstream_error');
  await expectError(await run(base, { lat: 51, lon: 51 }), 404, 'not_found');

  console.log('contract ok');
} finally {
  child.kill('SIGKILL');
  await new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', resolve);
  });
}

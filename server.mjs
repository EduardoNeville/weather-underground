// Minimal Openoid-facing HTTP surface. Node 22 built-ins only.
import { createServer } from 'node:http';
import { ENDPOINTS, HANDLERS, PROVIDER } from './handler.mjs';
import { ToolError, withUpstreamBudget } from './lib/twc.mjs';

const MAX_BODY = 1_000_000;
const ROWS = new Map(ENDPOINTS.map((row) => [row.id, row]));

// Every upstream failure mode gets its own status instead of a blanket 500.
const STATUS = {
  invalid_input: 400,
  unknown_endpoint: 404,
  not_found: 404,
  method_not_allowed: 405,
  body_too_large: 413,
  upstream_error: 502,
  upstream_invalid: 502,
  upstream_too_large: 502,
  upstream_unavailable: 503,
  upstream_timeout: 504,
};

// ------------------------------------------------------------------ input check
// Subset of JSON Schema: exactly what the rows in this repo declare (required,
// type, additionalProperties, properties, enum). No coercion: a string where a
// number is declared is rejected, not parsed.
function check(schema, value, path) {
  if (!schema || typeof schema !== 'object') return;
  if (schema.type) {
    const actual = Array.isArray(value) ? 'array' : typeof value;
    const wanted = schema.type === 'integer' ? 'number' : schema.type;
    if (actual !== wanted) throw new ToolError('invalid_input', `${path || 'body'} must be of type ${schema.type}`);
    if (schema.type === 'integer' && !Number.isInteger(value)) {
      throw new ToolError('invalid_input', `${path || 'body'} must be an integer`);
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw new ToolError('invalid_input', `${path || 'body'} must be one of ${schema.enum.join(', ')}`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && schema.properties) {
    for (const key of schema.required ?? []) {
      if (value[key] === undefined || value[key] === null) {
        throw new ToolError('invalid_input', `${key} is required`);
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue;
      if (schema.properties[key]) check(schema.properties[key], child, key);
      else if (schema.additionalProperties === false) throw new ToolError('invalid_input', `${key} is not a supported parameter`);
    }
  }
}

// ---------------------------------------------------------------------- routes
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

const error = (res, status, code, message) => send(res, status, { ok: false, error: { code, message } });

async function readJson(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) throw new ToolError('body_too_large', `request body exceeds ${MAX_BODY} bytes`);
    chunks.push(chunk);
  }
  if (bytes === 0) throw new ToolError('invalid_input', 'request body is required');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ToolError('invalid_input', 'request body is not valid JSON');
  }
}

const openapi = () => ({
  openapi: '3.1.0',
  info: {
    title: `${PROVIDER.name} (free stand-in)`,
    version: '0.1.0',
    description: PROVIDER.description,
  },
  paths: {
    '/health': { get: { operationId: 'health', responses: { 200: { description: 'Service status' } } } },
    '/openapi.json': { get: { operationId: 'openapi', responses: { 200: { description: 'OpenAPI 3.1 document' } } } },
    '/v1/run': {
      post: {
        operationId: 'run',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['endpoint'],
                properties: {
                  endpoint: { type: 'string', enum: ENDPOINTS.map((row) => row.id) },
                  input: { type: 'object', additionalProperties: true },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '{ ok: true, endpoint, data }' },
          400: { description: 'invalid_input' },
          404: { description: 'unknown_endpoint / not_found' },
          405: { description: 'method_not_allowed' },
          413: { description: 'body_too_large' },
          500: { description: 'internal_error' },
          502: { description: 'upstream_error / upstream_invalid / upstream_too_large' },
          503: { description: 'upstream_unavailable' },
          504: { description: 'upstream_timeout' },
        },
      },
    },
  },
  'x-endpoints': ENDPOINTS.map(({ id, name, description, input }) => ({
    id,
    method: 'POST',
    path: '/v1/run',
    name,
    description,
    input,
  })),
});

async function run(res, req) {
  const body = await readJson(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ToolError('invalid_input', 'request body must be a JSON object');
  }
  const endpoint = body.endpoint;
  if (typeof endpoint !== 'string' || endpoint === '') throw new ToolError('invalid_input', 'endpoint is required');
  const row = ROWS.get(endpoint);
  if (!row) throw new ToolError('unknown_endpoint', `no endpoint named ${endpoint}`);

  const input = body.input ?? {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new ToolError('invalid_input', 'input must be an object');
  check(row.input, input, 'input');

  const data = await withUpstreamBudget(() => HANDLERS[endpoint](input));
  send(res, 200, { ok: true, endpoint, data });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (url.pathname === '/health') {
      if (req.method !== 'GET') return error(res, 405, 'method_not_allowed', 'use GET');
      return send(res, 200, { ok: true, provider: PROVIDER.id, endpoints: ENDPOINTS.length });
    }
    if (url.pathname === '/openapi.json') {
      if (req.method !== 'GET') return error(res, 405, 'method_not_allowed', 'use GET');
      return send(res, 200, openapi());
    }
    if (url.pathname === '/v1/run') {
      if (req.method !== 'POST') return error(res, 405, 'method_not_allowed', 'use POST');
      return await run(res, req);
    }
    return error(res, 404, 'not_found', `no route for ${url.pathname}`);
  } catch (e) {
    // Only the typed code and message leave the process; a stack trace never does.
    const code = e instanceof ToolError ? e.code : 'internal_error';
    const status = STATUS[code] ?? 500;
    if (!(e instanceof ToolError)) console.error(e);
    if (res.headersSent) return res.end();
    return error(res, status, code, e instanceof ToolError ? e.message : 'internal error');
  }
});

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT ?? 8080);
server.listen(PORT, HOST, () => console.log(`weather-underground free provider on http://${HOST}:${server.address().port}`));

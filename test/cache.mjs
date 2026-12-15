// Offline check of the bounded ICAO -> country cache in lib/twc.mjs (LRU 500).
// Run with: node test/cache.mjs
import assert from 'node:assert/strict';

delete process.env.WU_API_KEY;
let calls = 0;
globalThis.fetch = async (url) => {
  calls++;
  const code = new URL(url).searchParams.get('ids');
  return new Response(JSON.stringify([{ icaoId: code, country: 'US' }]), { status: 200 });
};
const { countryForIcao } = await import('../lib/twc.mjs?case=country-cache');

const code = (i) => `${String.fromCharCode(65 + (i % 26))}${String(Math.floor(i / 26)).padStart(3, '0')}`;
for (let i = 0; i < 501; i++) assert.equal(await countryForIcao(code(i)), 'US');
assert.equal(calls, 501);

await countryForIcao(code(500));
assert.equal(calls, 501, 'most recent ICAO stays cached');
await countryForIcao(code(0));
assert.equal(calls, 502, 'oldest ICAO was evicted');

console.log('cache ok');

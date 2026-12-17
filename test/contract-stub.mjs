// Offline upstream stub for test/contract.mjs, preloaded with node --import.
// Answers only the fixed upstream hosts; behavior is keyed by the forecast
// geocode so one server child can exercise success and upstream failures.
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === 'www.wunderground.com') {
    return new Response('"API_KEY":"pagekey"', { status: 200, headers: { 'content-type': 'text/html' } });
  }
  if (url.hostname === 'aviationweather.gov') return json([]);
  if (url.hostname === 'api.weather.com') {
    const geocode = url.searchParams.get('geocode');
    if (geocode === '50,50') return json({ message: 'upstream boom' }, 500);
    if (geocode === '51,51') return json({ message: 'upstream missing' }, 404);
    return json({});
  }
  return json({ message: 'unexpected upstream host' }, 500);
};

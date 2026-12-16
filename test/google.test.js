import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { toStations, moneyValue } from '../supabase/functions/google-prices/parse.js';
import { makeHandler as googleHandler } from '../supabase/functions/google-prices/handler.js';
import { makeHandler as eiaHandler } from '../supabase/functions/eia/handler.js';
import { mergeStations, fetchPrices } from '../js/prices.js';

const SITE = 'https://paulanthony-alt.github.io';
const DEVICE = '0b6b3c3e-6d5e-4d84-9e3b-3d1a3a8e2f10';

const place = (id, lat, lon, name, fuel) => ({
  id,
  displayName: { text: name },
  formattedAddress: `1 Main St, Stamford, CT 06901, USA`,
  location: { latitude: lat, longitude: lon },
  ...(fuel ? { fuelOptions: { fuelPrices: fuel } } : {}),
});
const usd = (units, nanos) => ({ currencyCode: 'USD', units: String(units), nanos });

test('Google money and fuel prices become station prices', () => {
  assert.equal(moneyValue(usd(3, 459000000)), 3.459);
  assert.equal(moneyValue({ currencyCode: 'USD', nanos: 990000000 }), 0.99);
  assert.equal(moneyValue(null), null);
  const out = toStations([
    place('A', 41.05, -73.54, 'Shell', [
      { type: 'REGULAR_UNLEADED', price: usd(3, 459000000), updateTime: '2026-12-15T14:00:00Z' },
      { type: 'PREMIUM', price: usd(4, 199000000), updateTime: '2026-12-15T14:00:00Z' },
      { type: 'DIESEL', price: usd(4, 0), updateTime: 'nonsense' },
      { type: 'E85', price: usd(2, 900000000) },
      { type: 'MIDGRADE', price: { currencyCode: 'CAD', units: '5' } },
    ]),
    place('B', 41.06, -73.55, 'No prices here'),
    { id: 'C', displayName: { text: 'No location' }, fuelOptions: { fuelPrices: [{ type: 'DIESEL', price: usd(4, 0) }] } },
  ]);
  assert.equal(out.length, 1);
  const [s] = out;
  assert.equal(s.id, 'g:A');
  assert.equal(s.name, 'Shell');
  assert.equal(s.address, '1 Main St, Stamford, CT 06901');
  assert.deepEqual(Object.keys(s.prices).sort(), ['diesel', 'premium', 'regular']);
  assert.deepEqual(s.prices.regular, { value: 3.459, unit: 'gal', currency: 'USD', source: 'google', at: Date.parse('2026-12-15T14:00:00Z') });
  assert.equal(s.prices.diesel.at, null);
});

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [match, reply] of routes) if (String(url).includes(match)) return reply(init);
    throw new Error(`unexpected fetch ${url}`);
  };
  fn.calls = calls;
  return fn;
}
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const post = (body, origin = SITE) =>
  new Request('https://x.supabase.co/functions/v1/google-prices', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const ENV = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service', GOOGLE_PLACES_KEY: 'gkey' };
const GOOD = { lat: 41.05, lon: -73.54, radiusKm: 8, device: DEVICE };

test('google-prices: off without a key, validates input, answers CORS only for the site', async () => {
  const f = fakeFetch([]);
  let res = await googleHandler({ ...ENV, GOOGLE_PLACES_KEY: '' }, f)(post(GOOD));
  assert.deepEqual(await res.json(), { status: 'off', stations: [] });
  assert.equal(res.headers.get('access-control-allow-origin'), SITE);

  const h = googleHandler(ENV, f);
  for (const bad of [{ ...GOOD, lat: 91 }, { ...GOOD, radiusKm: 0 }, { ...GOOD, radiusKm: 80 }, { ...GOOD, device: 'me' }, 'not json'])
    assert.equal((await h(post(bad))).status, 400);
  assert.equal(f.calls.length, 0);

  res = await h(new Request('https://x/', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  res = await h(new Request('https://x/', { method: 'OPTIONS', headers: { origin: 'http://localhost:8080' } }));
  assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:8080');
  assert.equal((await h(new Request('https://x/', { method: 'GET' }))).status, 405);
});

test('google-prices: counts the call first and never calls Google past a cap', async () => {
  for (const verdict of ['daily', 'monthly', 'device']) {
    const f = fakeFetch([['/rpc/google_quota_take', () => jsonRes(verdict)]]);
    const res = await googleHandler(ENV, f)(post(GOOD));
    assert.deepEqual(await res.json(), { status: verdict, stations: [] });
    assert.equal(f.calls.length, 1);
  }
  // The quota check itself failing also means no Google call.
  const f = fakeFetch([['/rpc/google_quota_take', () => jsonRes({ message: 'x' }, 500)]]);
  const res = await googleHandler(ENV, f)(post(GOOD));
  assert.equal(res.status, 502);
  assert.equal(f.calls.length, 1);
});

test('google-prices: asks Google for nearby stations with fuel prices only', async () => {
  const f = fakeFetch([
    ['/rpc/google_quota_take', () => jsonRes('ok')],
    ['places.googleapis.com', () => jsonRes({ places: [place('A', 41.05, -73.54, 'Shell', [{ type: 'REGULAR_UNLEADED', price: usd(3, 99000000) }])] })],
  ]);
  const res = await googleHandler({ ...ENV, GOOGLE_DAILY_CAP: '10' }, f)(post(GOOD));
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.stations[0].prices.regular.value, 3.099);

  const quota = JSON.parse(f.calls[0].init.body);
  assert.deepEqual(quota, { p_device: DEVICE, p_monthly: 900, p_daily: 10, p_device_daily: 8 });
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer service');

  const g = f.calls[1];
  assert.equal(g.url, 'https://places.googleapis.com/v1/places:searchNearby');
  assert.equal(g.init.headers['X-Goog-Api-Key'], 'gkey');
  assert.equal(g.init.headers['X-Goog-FieldMask'], 'places.id,places.displayName,places.formattedAddress,places.location,places.fuelOptions');
  assert.deepEqual(JSON.parse(g.init.body), {
    includedTypes: ['gas_station'],
    maxResultCount: 20,
    rankPreference: 'DISTANCE',
    locationRestriction: { circle: { center: { latitude: 41.05, longitude: -73.54 }, radius: 8000 } },
  });
  assert.equal(JSON.stringify(body).includes('gkey'), false);

  const bad = fakeFetch([['/rpc/google_quota_take', () => jsonRes('ok')], ['places.googleapis.com', () => jsonRes({}, 403)]]);
  const r2 = await googleHandler(ENV, bad)(post(GOOD));
  assert.equal(r2.status, 502);
  assert.equal((await r2.json()).error, 'Google answered 403');
});

test('eia: adds the server key, passes only allowed parameters, returns only data rows', async () => {
  const get = (qs) => new Request(`https://x.supabase.co/functions/v1/eia?${qs}`, { headers: { origin: SITE } });
  assert.equal((await eiaHandler({}, fakeFetch([]))(get(''))).status, 503);

  const f = fakeFetch([
    ['api.eia.gov', () => jsonRes({ request: { params: { api_key: 'secret' } }, response: { data: [{ period: '2026-12-08', value: 3.1 }] } })],
  ]);
  const res = await eiaHandler({ EIA_API_KEY: 'secret' }, f)(
    get('frequency=weekly&facets%5Bduoarea%5D%5B%5D=SNY&facets%5Bproduct%5D%5B%5D=EPMR&api_key=theirs&route=evil&length=9999'),
  );
  const body = await res.json();
  assert.deepEqual(body, { response: { data: [{ period: '2026-12-08', value: 3.1 }] } });
  const url = new URL(f.calls[0].url);
  assert.equal(url.pathname, '/v2/petroleum/pri/gnd/data/');
  assert.equal(url.searchParams.get('api_key'), 'secret');
  assert.deepEqual(url.searchParams.getAll('facets[duoarea][]'), ['SNY']);
  assert.equal(url.searchParams.get('route'), null);
  assert.equal(url.searchParams.get('length'), '500');

  const down = fakeFetch([['api.eia.gov', () => jsonRes({ error: 'key secret bad' }, 403)]]);
  const r2 = await eiaHandler({ EIA_API_KEY: 'secret' }, down)(get('frequency=weekly'));
  assert.equal(r2.status, 502);
  assert.equal((await r2.text()).includes('secret'), false);
});

test('Google prices only attach to OpenStreetMap stations, preferring the same brand', () => {
  const osm = [
    { id: 'osm:1', name: 'Mobil', brand: 'Mobil', lat: 41.05, lon: -73.54, prices: {} },
    { id: 'osm:2', name: 'Shell', brand: 'Shell', lat: 41.0504, lon: -73.54, prices: {} },
  ];
  const price = { value: 3.2, unit: 'gal', currency: 'USD', source: 'google', at: 1 };
  const merged = mergeStations(osm, [
    // Nearest to the Mobil, but it is the Shell across the road.
    { id: 'g:S', name: 'Shell', address: 'Google address', lat: 41.05005, lon: -73.54, prices: { regular: price }, matchOnly: true },
    // Matches nothing: dropped, Google's place data isn't kept.
    { id: 'g:X', name: 'Far away', lat: 41.2, lon: -73.6, prices: { regular: price }, matchOnly: true },
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].prices, {});
  assert.deepEqual(merged[1].prices.regular, price);
  assert.equal(merged[1].address, undefined);
  assert.deepEqual(merged[1].aliases, ['g:S']);
});

test('fetchPrices asks Google only for the US and only with a Google map', async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  let reply = { status: 'ok', stations: [{ id: 'g:A', name: 'Shell', lat: 41, lon: -73, prices: {} }] };
  globalThis.fetch = async (url, init) => {
    seen.push(String(url));
    return jsonRes(reply);
  };
  try {
    const where = { lat: 41, lon: -73 };
    let r = await fetchPrices(where, 8, 'us', {}, { googleMap: false });
    assert.equal(seen.length, 0);
    assert.deepEqual(r.providers, []);
    r = await fetchPrices(where, 8, 'ca', {}, { googleMap: true });
    assert.equal(seen.length, 0);

    r = await fetchPrices(where, 8, 'us', {}, { googleMap: true });
    assert.equal(seen.length, 1);
    assert.ok(seen[0].endsWith('/functions/v1/google-prices'));
    assert.deepEqual(r.providers, ['Google Maps']);
    assert.equal(r.stations[0].matchOnly, true);

    reply = { status: 'daily', stations: [] };
    r = await fetchPrices(where, 8, 'us', {}, { googleMap: true });
    assert.deepEqual(r.providers, []);
    assert.match(r.notes[0], /paused until tomorrow/);

    reply = { status: 'off', stations: [] };
    r = await fetchPrices(where, 8, 'us', {}, { googleMap: true });
    assert.deepEqual([r.providers, r.notes, r.errors], [[], [], []]);

    reply = { status: 'error', stations: [] };
    r = await fetchPrices(where, 8, 'us', {}, { googleMap: true });
    assert.equal(r.errors.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the deploy step writes the Google Maps browser key into config.js only when set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gf-'));
  const file = join(dir, 'config.js');
  const src = readFileSync(new URL('../js/config.js', import.meta.url), 'utf8');
  writeFileSync(file, src);
  const run = (key) => execFileSync('node', ['scripts/inject-keys.mjs', file], { env: { ...process.env, GOOGLE_MAPS_BROWSER_KEY: key }, encoding: 'utf8' });
  run('');
  assert.equal(readFileSync(file, 'utf8'), src);
  assert.throws(() => run("bad'key"), /Command failed/);
  run('AIzaSyA-abcdefghijklmnopqrstuvwxyz012345');
  assert.match(readFileSync(file, 'utf8'), /mapsKey: 'AIzaSyA-abcdefghijklmnopqrstuvwxyz012345'/);
});

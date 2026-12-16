import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, parseSave, makeHandler, toUnit, COOLDOWN_MS } from '../supabase/functions/alerts/handler.js';
import { b64uEncode } from '../supabase/functions/_shared/webpush.js';
import { decrypt, browserKeys } from './push-helpers.js';

const H = 3600 * 1000;
const NOW = Date.parse('2026-12-16T15:00:00Z');
const iso = (t) => new Date(t).toISOString();

const alert = (o = {}) => ({
  id: 1,
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  lat: 41.05,
  lon: -73.54,
  place: 'Stamford',
  radius_km: 8,
  grade: 'regular',
  threshold: 3.3,
  unit: 'gal',
  currency: 'USD',
  area: 'Y35NY',
  area_period: '2026-12-08',
  area_below: false,
  saved_at: iso(NOW - 48 * H),
  last_sent_at: null,
  fails: 0,
  ...o,
});
const report = (o = {}) => ({
  id: 10,
  station_name: 'Citgo',
  lat: 41.06,
  lon: -73.53,
  grade: 'regular',
  price: 3.25,
  unit: 'gal',
  currency: 'USD',
  created_at: iso(NOW - 20 * 60000),
  ...o,
});

test('a shared price at or below the alert, nearby, fires once', () => {
  const { message, patch } = decide(alert(), [report()], {}, NOW);
  assert.match(message.title, /^Regular \$3\.250\/gal at Citgo$/);
  assert.match(message.body, /^0\.9 mi from Stamford, shared by a Gasfinder user 20 min ago\. Your alert: \$3\.30\/gal or less\.$/);
  assert.equal(message.url, 'https://paulanthony-alt.github.io/gasfinder/?lat=41.06000&lon=-73.53000&grade=regular');
  assert.equal(patch.last_sent_at, iso(NOW));
  // Exactly at the price counts.
  assert.ok(decide(alert(), [report({ price: 3.3 })], {}, NOW).message);
});

test('reports that should not fire', () => {
  const none = (r, a = {}) => assert.equal(decide(alert(a), [report(r)], {}, NOW).message, null, JSON.stringify(r));
  none({ price: 3.301 });
  none({ grade: 'premium' });
  none({ lat: 41.2 }); // 17 km away
  none({ currency: 'CAD' });
  none({ created_at: iso(NOW - 49 * H) }); // before the alert was saved
  none({}, { last_sent_at: iso(NOW - 2 * H) }); // 12-hour pause
  assert.ok(decide(alert({ last_sent_at: iso(NOW - COOLDOWN_MS - 1) }), [report()], {}, NOW).message);
});

test('the cheapest match wins, then the nearest; litres convert', () => {
  const m = decide(alert(), [report({ price: 3.29, station_name: 'A' }), report({ price: 3.19, station_name: 'B' }), report({ price: 3.19, station_name: 'C', lat: 41.051 })], {}, NOW).message;
  assert.match(m.title, / at C$/);
  const litres = decide(alert({ unit: 'L', currency: 'CAD', threshold: 1.6, area: null }), [report({ unit: 'L', currency: 'CAD', price: 1.559 }), report({ unit: 'gal', currency: 'CAD', price: 5.9 })], {}, NOW).message;
  assert.match(litres.title, /^Regular CA\$1\.559\/L at Citgo$/);
  assert.match(litres.body, /^1\.4 km from/);
  assert.ok(Math.abs(toUnit(3.785411784, 'gal', 'L') - 1) < 1e-12);
});

test('weekly area average: fires when a new week crosses to at or below', () => {
  const latest = { 'Y35NY|regular': { period: '2026-12-15', value: 3.28 } };
  const { message, patch } = decide(alert(), [], latest, NOW);
  assert.equal(message.title, 'New York City metro average regular: $3.280/gal');
  assert.match(message.body, /^EIA weekly survey, week of Dec 15: at or below your \$3\.30\/gal alert\./);
  assert.deepEqual({ ...patch, last_sent_at: undefined }, { area_period: '2026-12-15', area_below: true, last_sent_at: undefined });
  // Same week again, or already below last week: nothing new.
  assert.equal(decide(alert({ area_period: '2026-12-15' }), [], latest, NOW).message, null);
  const still = decide(alert({ area_below: true }), [], latest, NOW);
  assert.equal(still.message, null);
  assert.deepEqual(still.patch, { area_period: '2026-12-15', area_below: true });
  // Above: remembered, so the next drop fires.
  const up = decide(alert({ area_below: true }), [], { 'Y35NY|regular': { period: '2026-12-15', value: 3.35 } }, NOW);
  assert.equal(up.message, null);
  assert.equal(up.patch.area_below, false);
  // Only for US dollar alerts with an area.
  assert.equal(decide(alert({ area: null }), [], latest, NOW).message, null);
  // A shared price takes the message when both happen.
  assert.match(decide(alert(), [report()], latest, NOW).message.title, /Citgo/);
});

test('parseSave checks and rounds what it keeps', async () => {
  const { keys } = await browserKeys();
  const good = {
    subscription: { endpoint: 'https://web.push.apple.com/QGuQyavXut', keys },
    device: '0b0c1f9e-2a41-4c3e-9d8f-6a5b4c3d2e1f',
    lat: 41.053419,
    lon: -73.538731,
    place: 'Stamford <b>',
    radiusKm: 8.0467,
    grade: 'regular',
    threshold: 3.2999,
    unit: 'gal',
    currency: 'USD',
    area: 'Y35NY',
  };
  const row = parseSave(good);
  assert.deepEqual([row.lat, row.lon, row.radius_km, row.threshold, row.place, row.area], [41.05, -73.54, 8.05, 3.3, 'Stamford b', 'Y35NY']);
  assert.equal(parseSave({ ...good, currency: 'EUR' }).area, null);
  for (const bad of [
    { subscription: { ...good.subscription, endpoint: 'https://evil.example/x' } },
    { device: 'nope' },
    { lat: 91 },
    { radiusKm: 41 },
    { radiusKm: 0.1 },
    { grade: 'e85' },
    { threshold: 0 },
    { unit: 'm3' },
    { currency: 'usd' },
    { area: 'x;drop' },
  ])
    assert.equal(parseSave({ ...good, ...bad }), null, JSON.stringify(bad));
});

// ---------- the function end to end, on an in-memory database ----------

/** Enough of PostgREST for the alerts function: eq/gt/lt/gte/neq/in filters, order, limit, upsert. */
function fakeDb(tables) {
  const filters = (q) =>
    [...q.entries()]
      .filter(([k]) => !['select', 'order', 'limit', 'on_conflict'].includes(k))
      .map(([k, v]) => {
        const [op, ...rest] = v.split('.');
        const val = rest.join('.');
        return (r) => {
          const x = r[k];
          if (op === 'eq') return String(x) === val;
          if (op === 'neq') return String(x) !== val;
          if (op === 'gt') return typeof x === 'number' ? x > +val : String(x) > val;
          if (op === 'gte') return String(x) >= val;
          if (op === 'lt') return String(x) < val;
          if (op === 'in') return val.slice(1, -1).split(',').map(decodeURIComponent).includes(String(x));
          throw new Error(`op ${op}`);
        };
      });
  let nextId = 100;
  return async (url, init = {}) => {
    const u = new URL(url);
    const table = u.pathname.split('/').pop();
    const rows = (tables[table] ??= []);
    const fs = filters(u.searchParams);
    const match = (r) => fs.every((f) => f(r));
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const ok = (data, status = 200, headers = {}) => new Response(data == null ? null : JSON.stringify(data), { status, headers });
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': `*/${rows.filter(match).length}` } });
    if (method === 'GET') {
      let out = rows.filter(match);
      const order = u.searchParams.get('order');
      if (order) {
        const [col, dir] = order.split('.');
        out = [...out].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
      }
      return ok(out.slice(0, +(u.searchParams.get('limit') || 1e9)));
    }
    if (method === 'POST') {
      const key = u.searchParams.get('on_conflict');
      const saved = body.map((r) => {
        const old = rows.find((x) => x[key] === r[key]);
        if (old) return Object.assign(old, r);
        const fresh = { id: nextId++, created_at: new Date().toISOString(), confirmed_at: null, last_sent_at: null, fails: 0, ...r };
        rows.push(fresh);
        return fresh;
      });
      return ok(saved, 201);
    }
    if (method === 'PATCH') {
      rows.filter(match).forEach((r) => Object.assign(r, body));
      return ok(null, 204);
    }
    if (method === 'DELETE') {
      tables[table] = rows.filter((r) => !match(r));
      return ok(null, 204);
    }
    throw new Error(method);
  };
}

async function setup({ pushStatus = 201 } = {}) {
  const pair = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const env = {
    SUPABASE_URL: 'https://db.test',
    SUPABASE_SERVICE_ROLE_KEY: 'service',
    VAPID_PUBLIC_KEY: b64uEncode(new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', pair.publicKey))),
    VAPID_PRIVATE_KEY: (await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey)).d,
  };
  const tables = {
    price_alerts: [],
    sync_state: [],
    price_reports: [{ id: 7, ...report({ id: 7, created_at: iso(NOW - 72 * H) }) }],
    area_prices: [
      { area: 'Y35NY', grade: 'regular', period: '2026-12-08', value: 3.43, source: 'eia' },
      { area: 'Y35NY', grade: 'regular', period: '2026-12-01', value: 3.51, source: 'eia' },
    ],
  };
  const db = fakeDb(tables);
  const sent = [];
  const fetchImpl = async (url, init) => {
    if (url.startsWith(env.SUPABASE_URL)) return db(url, init);
    sent.push({ url, init });
    return new Response(null, { status: typeof pushStatus === 'function' ? pushStatus() : pushStatus });
  };
  let clock = NOW;
  const handler = makeHandler(env, fetchImpl, () => clock);
  const call = async (body) => {
    const res = await handler(new Request('https://fn.test/alerts', { method: 'POST', headers: { origin: 'https://paulanthony-alt.github.io' }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json(), cors: res.headers.get('access-control-allow-origin') };
  };
  return { env, tables, sent, call, tick: (ms) => (clock += ms), now: () => clock };
}

test('save → "alert is on" message the browser can read → run sends a price alert', async () => {
  const t = await setup();
  const k = await browserKeys();
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', keys: k.keys };
  const save = {
    action: 'save',
    subscription,
    device: '0b0c1f9e-2a41-4c3e-9d8f-6a5b4c3d2e1f',
    lat: 41.0534,
    lon: -73.5387,
    place: 'Stamford',
    radiusKm: 8,
    grade: 'regular',
    threshold: 3.3,
    unit: 'gal',
    currency: 'USD',
    area: 'Y35NY',
  };
  const r = await t.call(save);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.cors, 'https://paulanthony-alt.github.io');
  assert.equal(r.body.pushed, true);
  assert.deepEqual(r.body.areaNow, { value: 3.43, period: '2026-12-08' });
  assert.equal(r.body.alert.threshold, 3.3);
  assert.equal(r.body.alert.p256dh, undefined, 'push keys never go back out');
  const row = t.tables.price_alerts[0];
  assert.deepEqual([row.lat, row.area_period, row.area_below], [41.05, '2026-12-08', false]);

  // What the push service got: VAPID, aes128gcm, and a message only the browser can read.
  assert.equal(t.sent.length, 1);
  const { url, init } = t.sent[0];
  assert.equal(url, subscription.endpoint);
  assert.match(init.headers.Authorization, new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${t.env.VAPID_PUBLIC_KEY}$`));
  assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
  const msg = JSON.parse(await decrypt(init.body, k));
  assert.equal(msg.title, 'Gasfinder price alert is on');
  assert.match(msg.body, /regular near Stamford is \$3\.30\/gal or less: a price shared within 5\.0 mi, or a new weekly New York City metro average\. At most one every 12 hours\./);

  // Saving again at once is refused; the confirmation is not repeated within a minute.
  assert.equal((await t.call(save)).status, 429);
  t.tick(10000);
  const again = await t.call({ ...save, threshold: 3.25 });
  assert.equal(again.status, 200);
  assert.equal(again.body.pushed, null);
  assert.equal(t.sent.length, 1);

  // get / delete need the endpoint.
  assert.equal((await t.call({ action: 'get', endpoint: subscription.endpoint })).body.alert.threshold, 3.25);
  assert.equal((await t.call({ action: 'get', endpoint: 'https://evil.example/' })).status, 400);

  // First run only sets the report cursor (old reports never fire).
  const run1 = await t.call({ action: 'run' });
  assert.deepEqual([run1.body.status, run1.body.reports, run1.body.sent], ['ok', 0, 0]);
  assert.equal((await t.call({ action: 'run' })).body.status, 'fresh');

  // A new shared price under the alert, and a new week under it too.
  t.tick(3600 * 1000);
  t.tables.price_reports.push({ ...report({ id: 8, price: 3.199, created_at: iso(t.now() - 60000) }) });
  t.tables.area_prices.push({ area: 'Y35NY', grade: 'regular', period: '2026-12-15', value: 3.22, source: 'eia' });
  const run2 = await t.call({ action: 'run' });
  assert.deepEqual([run2.body.reports, run2.body.sent], [1, 1]);
  const alertMsg = JSON.parse(await decrypt(t.sent[1].init.body, k));
  assert.equal(alertMsg.title, 'Regular $3.199/gal at Citgo');
  assert.deepEqual([t.tables.price_alerts[0].area_below, t.tables.price_alerts[0].area_period], [true, '2026-12-15']);

  // Turn it off.
  assert.equal((await t.call({ action: 'delete', endpoint: subscription.endpoint })).body.status, 'deleted');
  assert.equal(t.tables.price_alerts.length, 0);
});

test('a gone subscription is deleted; failures are retried, then dropped', async () => {
  let status = 410;
  const t = await setup({ pushStatus: () => status });
  const k = await browserKeys();
  const base = {
    action: 'save',
    subscription: { endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/gone', keys: k.keys },
    device: '0b0c1f9e-2a41-4c3e-9d8f-6a5b4c3d2e1f',
    lat: 41.05,
    lon: -73.54,
    radiusKm: 8,
    grade: 'regular',
    threshold: 3.3,
    unit: 'gal',
    currency: 'USD',
  };
  assert.equal((await t.call(base)).status, 410);
  assert.equal(t.tables.price_alerts.length, 0);

  status = 201;
  assert.equal((await t.call({ ...base, quiet: true })).status, 200);
  assert.equal(t.sent.length, 1, 'quiet saves send nothing');
  await t.call({ action: 'run' }); // sets the cursor
  status = 500;
  for (let i = 1; i <= 5; i++) {
    t.tick(10 * 60 * 1000);
    t.tables.price_reports.push({ ...report({ id: 100 + i, created_at: iso(t.now() - 1000) }) });
    const r = await t.call({ action: 'run' });
    if (i < 5) {
      assert.equal(r.body.failed, 1);
      assert.equal(t.tables.price_alerts[0].fails, i);
      assert.equal(t.tables.price_alerts[0].last_sent_at, null, 'not paused after a failure');
    } else assert.equal(r.body.removed, 1);
  }
  assert.equal(t.tables.price_alerts.length, 0);
});

test('limits: three alerts per device', async () => {
  const t = await setup();
  const device = '0b0c1f9e-2a41-4c3e-9d8f-6a5b4c3d2e1f';
  for (let i = 0; i < 4; i++) {
    const k = await browserKeys();
    const r = await t.call({
      action: 'save',
      quiet: true,
      subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/n${i}`, keys: k.keys },
      device,
      lat: 41.05,
      lon: -73.54,
      radiusKm: 8,
      grade: 'regular',
      threshold: 3.3,
      unit: 'gal',
      currency: 'USD',
    });
    assert.equal(r.status, i < 3 ? 200 : 429);
  }
});

test('without VAPID keys the function is off', async () => {
  const h = makeHandler({ SUPABASE_URL: 'x' }, async () => assert.fail('no calls'));
  const res = await h(new Request('https://fn.test/alerts', { method: 'POST', body: '{"action":"run"}' }));
  assert.deepEqual(await res.json(), { status: 'off' });
});

test('status page rows', async () => {
  const { facts, ago } = await import('../js/status.js');
  const now = Date.parse('2026-12-16T15:00:00Z');
  assert.equal(ago('2026-12-16T14:57:00Z', now), '3 min ago');
  assert.equal(ago('2026-12-16T10:00:00Z', now), '5 h ago');
  assert.equal(ago('2026-12-12T15:00:00Z', now), '4 days ago');
  const rows = Object.fromEntries(
    facts(
      {
        averages: { synced_at: '2026-12-16T12:17:00Z', last_error: null, latest_eia_week: '2026-12-14', latest_ny_region_week: null },
        alerts: { scheduled: true, last_ok_at: '2026-12-16T14:41:00Z', on: 1, last_run: { sent: 0 } },
        reports: { last_24h: 0, last_7d: 3, last_90d: 1200 },
        estimates: { station_checks: 4, pattern_stations: null },
        cron: [{ job: 'gasfinder-alerts', schedule: '41 * * * *', active: true, last_run: { at: '2026-12-16T14:41:00Z', status: 'succeeded' } }],
      },
      now,
    ),
  );
  assert.match(rows['Area averages'], /^Updated 3 h ago, from free U\.S\. EIA and NYSERDA data \(every 6 hours\)\.$/);
  assert.match(rows['Newest EIA week'], /Dec 14, 2026/);
  assert.equal(rows['New York regions'], undefined);
  assert.equal(rows['Price alerts'], 'Last checked 19 min ago (every hour) · 1 alert on');
  assert.equal(rows['Shared prices'], '0 in the last 24 hours · 3 in 7 days · 1,200 in 90 days');
  assert.equal(rows['Background job: alerts'], 'On, schedule 41 * * * * (UTC) · last started 19 min ago: succeeded');
});

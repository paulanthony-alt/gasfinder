import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DAY, fitModel, nowcast, valueAt, estimateFromReports, backtest, estimatesReady, marginFor, periodTime, weeklyChanges,
} from '../js/estimate.js';
import { areasFor, areaName, normCounty, EIA_AREAS } from '../js/areas.js';
import { averagesFromInputs, areaValueFn, stationEstimates } from '../js/averages.js';
import { applyEstimates, applyShared } from '../js/prices.js';
import { where } from '../js/stations.js';
import { deriveNyRegions, makeHandler } from '../supabase/functions/sync-averages/handler.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('the edge functions run the same estimate and area code as the app', () => {
  for (const f of ['estimate.js', 'areas.js'])
    assert.equal(readFileSync(new URL(`../supabase/functions/_shared/${f}`, import.meta.url), 'utf8'), readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8'), `${f} copies differ`);
});

test('areas: county decides the metro area, New York regions first', () => {
  const at = (region, county, towns = []) => areasFor({ lat: 0, lon: 0, region, county, towns });
  assert.deepEqual(at('CT', 'Fairfield County', ['Stamford']), ['Y35NY', 'R1X', 'NUS']);
  assert.deepEqual(at('CT', 'Fairfield County', ['Shelton']), ['R1X', 'NUS']);
  assert.deepEqual(at('CT', 'Western Connecticut Planning Region'), ['Y35NY', 'R1X', 'NUS']);
  assert.deepEqual(at('CT', 'Litchfield County', ['New Milford']), ['Y35NY', 'R1X', 'NUS']);
  assert.deepEqual(at('CT', 'Litchfield County', ['Torrington']), ['R1X', 'NUS']);
  assert.deepEqual(at('CT', 'Naugatuck Valley Planning Region', ['Waterbury']), ['R1X', 'NUS']);
  assert.deepEqual(at('NY', 'Nassau County', ['Hempstead']), ['NY-nassau', 'Y35NY', 'SNY', 'R1Y', 'NUS']);
  assert.deepEqual(at('NY', 'Kings County', ['New York', 'Brooklyn']), ['NY-new_york_city', 'Y35NY', 'SNY', 'R1Y', 'NUS']);
  assert.deepEqual(at('NY', 'Westchester County', ['White Plains']), ['NY-white_plains', 'Y35NY', 'SNY', 'R1Y', 'NUS']);
  assert.deepEqual(at('NY', 'Rockland County', ['Nyack']), ['Y35NY', 'SNY', 'R1Y', 'NUS']);
  assert.deepEqual(at('NY', 'Albany County', ['Albany']), ['NY-albany', 'SNY', 'R1Y', 'NUS']);
  assert.deepEqual(at('NJ', 'Bergen County', ['Hackensack']), ['Y35NY', 'R1Y', 'NUS']);
  assert.deepEqual(at('NJ', 'Camden County', ['Camden']), ['R1Y', 'NUS']);
  assert.deepEqual(at('MA', 'Middlesex County', ['Cambridge']), ['YBOS', 'SMA', 'R1X', 'NUS']);
  assert.deepEqual(at('NJ', 'Middlesex County', ['New Brunswick']), ['Y35NY', 'R1Y', 'NUS']);
  assert.deepEqual(at('CO', 'City and County of Denver', ['Denver']), ['YDEN', 'SCO', 'R40', 'NUS']);
  assert.deepEqual(at('IL', 'DuPage County'), ['YORD', 'R20', 'NUS']);
  assert.equal(normCounty('Du Page County'), 'DuPage');
  assert.equal(areaName('NY-nassau'), 'Long Island');
  assert.equal(areaName('Y35NY'), 'New York City metro');
  assert.equal(areaName('SNY'), 'New York State');
  assert.equal(areaName('R1X'), 'New England');
  assert.equal(EIA_AREAS.length, 27);
  assert.deepEqual(where({ county: 'Fairfield County', city: 'Stamford', suburb: 'Glenbrook' }), { county: 'Fairfield County', towns: ['Stamford', 'Glenbrook'] });
});

// A deterministic weekly series whose changes carry on by `carry`.
function series({ weeks = 400, carry = 0.6, start = '2019-01-07', seed = 7 } = {}) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const out = [];
  let v = 3;
  let d = 0;
  for (let i = 0; i < weeks; i++) {
    d = carry * d + rnd() * 0.12;
    v += d;
    out.push([periodTime(start) + i * 7 * DAY, Math.round(v * 1000) / 1000]);
  }
  return out;
}

test('nowcast model: learns how much of a weekly change carries on, and only keeps it if it helps', () => {
  const m = fitModel(series({ carry: 0.6 }));
  assert.ok(m.betaUp > 0.45 && m.betaUp < 0.75, JSON.stringify(m));
  assert.ok(m.betaDown > 0.45 && m.betaDown < 0.75, JSON.stringify(m));
  assert.ok(m.maeNowcast < m.maeWeekly);
  assert.equal(m.n, 104);
  const flat = fitModel(series({ carry: 0, seed: 11 }));
  assert.ok(flat.betaUp + flat.betaDown < 0.3 || flat.maeNowcast <= flat.maeWeekly, JSON.stringify(flat));
  assert.equal(fitModel(series({ weeks: 100 })), null);
  // A missing week breaks the run of consecutive weeks.
  const gap = series({ weeks: 10 }).filter((_, i) => i !== 5);
  assert.equal(weeklyChanges(gap).length, 5);
});

test('nowcast: extends the last weekly value by part of its change, for up to 10 days', () => {
  const t1 = periodTime('2026-12-14');
  const pts = [[t1 - 7 * DAY, 3.6], [t1, 3.5]];
  const model = { betaUp: 0.4, betaDown: 0.7, q80: 0.06 };
  let n = nowcast(pts, model, t1 + 7 * DAY);
  close(n.value, 3.43);
  close(n.low, 3.37);
  close(n.high, 3.49);
  assert.equal(n.weekly, 3.5);
  close(nowcast(pts, model, t1 + 3.5 * DAY).value, 3.465);
  close(nowcast(pts, model, t1 + 30 * DAY).value, 3.4); // capped at 10 days
  n = nowcast(pts, null, t1 + 7 * DAY);
  assert.equal(n.value, 3.5);
  assert.equal(n.low, null);
  close(nowcast([[t1 - 7 * DAY, 3.4], [t1, 3.5]], model, t1 + 7 * DAY).value, 3.54); // rising uses betaUp
});

test('area value at a time: straight line between weeks, nowcast after the last', () => {
  const t = periodTime('2026-11-30');
  const pts = [[t, 3.8], [t + 7 * DAY, 3.7], [t + 14 * DAY, 3.5]];
  assert.equal(valueAt(pts, null, t - DAY), 3.8);
  close(valueAt(pts, null, t + 3.5 * DAY), 3.75);
  close(valueAt(pts, { betaUp: 0, betaDown: 0.5, q80: 0.05 }, t + 21 * DAY), 3.4);
  assert.equal(valueAt([], null, t), null);
});

test('station estimate: older reports move with their area, newer ones weigh more', () => {
  const now = periodTime('2026-12-16');
  const area = (a, t) => (a === 'X' ? 3.5 + ((now - t) / DAY) * 0.01 : null); // area falling 1¢ a day
  // Reported $3.60 two weeks ago, when the area was 14¢ higher → about $3.46 now.
  let e = estimateFromReports([{ price: 3.6, at: now - 14 * DAY, area: 'X' }], now, area);
  close(e.value, 3.46);
  assert.equal(e.n, 1);
  close(e.ageDays, 14);
  // A fresh report pulls harder than an old one.
  e = estimateFromReports([
    { price: 3.6, at: now - 28 * DAY, area: 'X' }, // → 3.32 now
    { price: 3.45, at: now - DAY, area: 'X' }, // → 3.44 now
  ], now, area);
  assert.ok(e.value > 3.41 && e.value < 3.44, e.value);
  assert.equal(estimateFromReports([{ price: 3.6, at: now - 100 * DAY, area: 'X' }], now, area), null);
  assert.equal(estimateFromReports([{ price: 3.6, at: now - DAY, area: 'Y' }], now, area), null);
});

test('backtest: each later report checks the estimate from the earlier ones', () => {
  const t = periodTime('2026-10-01');
  const area = (a, x) => 3.5 - ((x - t) / DAY) * 0.005; // falling half a cent a day
  const reports = [];
  // Station A always 10¢ under the area; station B 5¢ over.
  for (let i = 0; i < 6; i++) {
    const at = t + i * 10 * DAY;
    reports.push({ station: 'A', grade: 'regular', price: area('X', at) - 0.1, at, area: 'X' });
    reports.push({ station: 'B', grade: 'regular', price: area('X', at) + 0.05, at, area: 'X' });
  }
  // An hour after A's last report: checked against A's older reports only,
  // since a report from the same day can't stand in for an estimate.
  reports.push({ station: 'A', grade: 'regular', price: 3.0, at: t + 50 * DAY + 3600e3, area: 'X' });
  const s = backtest(reports, area);
  assert.equal(s.n, 11);
  assert.ok(s.mae < 0.04, JSON.stringify(s)); // only the odd $3.00 is off
  assert.ok(s.q80 < 0.001, JSON.stringify(s));
  assert.ok(s.maeUnadjusted > s.mae); // moving reports with the area beats taking them as they are
  assert.equal(s.buckets['7-30'].n, 11);
  assert.equal(estimatesReady(s), false); // fewer than 20 checks
  assert.equal(estimatesReady({ n: 25, q80: 0.08 }), true);
  assert.equal(estimatesReady({ n: 25, q80: 0.2 }), false);
  assert.equal(marginFor(3, { q80: 0.1, buckets: { '0-7': { n: 12, q80: 0.05 } } }), 0.05);
  assert.equal(marginFor(3, { q80: 0.1, buckets: { '0-7': { n: 2, q80: 0.05 } } }), 0.1);
});

test('app averages: most local area with a recent series, brought up to today', () => {
  const inputs = {
    series: {
      'NY-nassau': { regular: [['2026-12-07', 3.58], ['2026-12-14', 3.48]] },
      Y35NY: { regular: [['2026-12-14', 3.448]], premium: [['2026-12-07', 4.2], ['2026-12-14', 4.1]] },
      SNY: { diesel: [['2026-10-05', 4.9]] }, // too old
      NUS: { diesel: [['2026-12-14', 4.5]] },
    },
    models: { 'NY-nassau': { regular: { betaUp: 0.4, betaDown: 0.7, q80: 0.05 } } },
  };
  const at = periodTime('2026-12-17'); // 3 days after the survey
  const a = averagesFromInputs(inputs, ['NY-nassau', 'Y35NY', 'SNY', 'R1Y', 'NUS'], at);
  close(a.regular.value, 3.48 - 0.7 * (3 / 7) * 0.1);
  assert.equal(a.regular.area, 'Long Island');
  assert.equal(a.regular.code, 'NY-nassau');
  assert.equal(a.regular.period, '2026-12-14');
  assert.equal(a.premium.code, 'Y35NY');
  assert.equal(a.premium.value, 4.1); // no model: the weekly number
  assert.equal(a.diesel.code, 'NUS');
  assert.equal(a.midgrade, undefined);
  const v = areaValueFn(inputs, 'regular');
  close(v('NY-nassau', periodTime('2026-12-10') + 12 * 3600e3), 3.53);
  assert.equal(v('NOPE', at), null);
});

test('station estimates: from US per-gallon reports with an area, with the checked margin', () => {
  const inputs = {
    series: { Y35NY: { regular: [['2026-11-30', 3.6], ['2026-12-07', 3.55], ['2026-12-14', 3.45]] } },
    models: {},
    stats: { n: 40, q80: 0.12, buckets: { '0-7': { n: 5, q80: 0.03 }, '7-30': { n: 20, q80: 0.08 }, '30-90': { n: 15, q80: 0.14 } } },
  };
  const t = (d) => periodTime(d);
  const r = (station, price, d, extra = {}) => ({ station, name: 'Shell', lat: 41.05, lon: -73.54, grade: 'regular', price, unit: 'gal', currency: 'USD', at: t(d), area: 'Y35NY', ...extra });
  const history = [
    r('osm:1', 3.5, '2026-11-30'),
    r('osm:1', 3.4, '2026-12-07', { unit: 'L' }), // not per gallon: skipped
    r('osm:2', 3.3, '2026-12-07', { area: null }), // no area: can't be moved
    r('osm:3', 3.9, '2026-12-07', { currency: 'CAD' }),
    r('osm:4', 3.7, '2026-12-07', { area: 'ZZZ' }), // area with no series
  ];
  const at = t('2026-12-14');
  const out = stationEstimates(history, inputs, at);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'osm:1');
  const e = out[0].est.regular;
  close(e.value, 3.5 + (3.45 - 3.6)); // moved down with the area: 3.35
  assert.equal(e.n, 1);
  close(e.ageDays, 14);
  close(e.high - e.value, 0.08); // the 7–30 day bucket's margin
  close(e.value - e.low, 0.08);
  // Without accuracy checks there is no range.
  assert.equal(stationEstimates(history, { ...inputs, stats: null }, at)[0].est.regular.low, null);
});

test('estimates attach to the matching station and never replace a price', () => {
  const osm = [
    { id: 'osm:1', name: 'Shell', lat: 41.05, lon: -73.54, prices: { regular: { value: 3.29, unit: 'gal', currency: 'USD', at: 1, source: 'shared' } } },
    { id: 'osm:2', name: 'Mobil', lat: 41.06, lon: -73.55, prices: {}, aliases: ['g:abc'] },
  ];
  const est = (id, lat, lon, value) => ({ id, name: 'X', lat, lon, est: { regular: { value, n: 1 } } });
  const out = applyEstimates(osm, [est('osm:1', 41.05, -73.54, 3.4), est('g:abc', 0, 0, 3.5), est('far', 41.2, -73.4, 3.6)]);
  assert.equal(out.length, 3);
  assert.equal(out[0].prices.regular.value, 3.29); // price kept; app shows est only where no price
  assert.equal(out[0].est.regular.value, 3.4);
  assert.equal(out[1].est.regular.value, 3.5); // matched by alias
  assert.deepEqual(out[2].prices, {}); // unmatched: its own station
  assert.equal(osm[0].est, undefined); // inputs untouched
  // applyShared still matches by alias and position after the refactor.
  const sh = applyShared(osm, [{ id: 'g:abc', lat: 0, lon: 0, prices: { regular: { value: 3.1, at: 5 } } }]);
  assert.equal(sh[1].prices.regular.value, 3.1);
});

test('New York regions: state figure plus the region’s usual gap', () => {
  const t = (d) => periodTime(d);
  const sny = [[t('2026-11-30'), 3.8], [t('2026-12-07'), 3.7], [t('2026-12-14'), 3.6]];
  const ny = ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'].map((date, i) => ({
    date: `${date}T00:00:00.000`,
    new_york_state_average_gal: String(4 - i * 0.1),
    nassau_average_gal: String(4 - i * 0.1 - 0.15 + (i === 3 ? 0.04 : 0)),
  }));
  const out = deriveNyRegions(sny, ny);
  const nassau = out.filter((r) => r.area === 'NY-nassau');
  assert.deepEqual(nassau.map((r) => r.period), ['2026-11-30', '2026-12-07', '2026-12-14']);
  close(nassau[2].value, 3.6 - 0.14); // mean gap of the last four weeks: -0.15 × 3, -0.11
  assert.equal(nassau[0].source, 'derived');
  assert.equal(out.filter((r) => r.area === 'NY-albany').length, 0); // no data for it
  // Gaps older than six weeks are not used.
  assert.equal(deriveNyRegions([[t('2027-03-01'), 3.6]], ny).length, 0);
});

test('sync-averages: fetches, derives, models, checks and records; then rests five hours', async () => {
  const now = periodTime('2026-12-16');
  const calls = [];
  const writes = {};
  const state = [{ key: 'eia_backfill', at: new Date(now).toISOString(), value: '2020-01-01' }];
  const snyLong = series({ weeks: 400, start: '2019-01-07' }).map(([t, v]) => [new Date(t).toISOString().slice(0, 10), v]);
  const jsonRes = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('api.eia.gov')) {
      const q = new URL(u).searchParams;
      assert.equal(q.get('api_key'), 'eia-secret');
      assert.equal(q.getAll('facets[duoarea][]').length, 27);
      const offset = +q.get('offset');
      const data = offset === 0 && !q.get('end')
        ? Array.from({ length: 5000 }, (_, i) => ({ period: '2026-12-14', duoarea: 'NUS', product: 'EPMR', value: '3.393', i }))
        : [{ period: q.get('end') ? '2019-06-03' : '2026-12-07', duoarea: 'SNY', product: 'EPMR', value: '3.1' }, { period: '2026-12-07', duoarea: 'SNY', product: 'XXX', value: '9' }];
      return jsonRes({ response: { total: q.get('end') ? 1 : 5001, data } });
    }
    if (u.includes('data.ny.gov')) {
      return jsonRes(['2026-07-06', '2026-07-13', '2026-07-20', '2026-07-27'].map((d) => ({ date: d, new_york_state_average_gal: '4', nassau_average_gal: '3.85' })));
    }
    const path = u.split('/rest/v1/')[1];
    if (path.startsWith('sync_state?select')) return jsonRes(state);
    if (path.startsWith('rpc/area_series')) return jsonRes([{ area: 'SNY', grade: 'regular', periods: snyLong.map((p) => p[0]), vals: snyLong.map((p) => p[1]) }]);
    if (path.startsWith('price_reports?')) {
      assert.match(path, /area=not\.is\.null/);
      assert.match(path, /select=station_id,station_name,brand,lat,lon,/);
      const r = (station_id, brand, lat, price, days) => ({ station_id, station_name: brand, brand, lat, lon: -73.5, grade: 'regular', price, created_at: new Date(now - days * DAY).toISOString(), area: 'SNY' });
      return jsonRes([
        r('osm:1', 'Shell', 41, '3.50', 20),
        r('osm:1', 'Shell', 41, '3.45', 5),
        r('osm:2', 'Shell', 41.01, '3.40', 4),
      ]);
    }
    if (init.method === 'DELETE') {
      (writes.deleted ||= []).push(path);
      return new Response(null, { status: 204 });
    }
    if (init.method === 'POST') {
      const table = path.split('?')[0];
      (writes[table] ||= []).push(...JSON.parse(init.body));
      assert.match(init.headers.Prefer, /merge-duplicates/);
      return new Response(null, { status: 201 });
    }
    throw new Error(`unexpected ${u}`);
  };
  const h = makeHandler({ EIA_API_KEY: 'eia-secret', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' }, fetchImpl, () => now);
  const res = await h(new Request('https://x/functions/v1/sync-averages', { method: 'POST' }));
  const body = await res.json();
  assert.equal(body.status, 'ok', JSON.stringify(body));
  assert.equal(body.eia, 5001); // two pages; the unknown product is dropped
  assert.equal(body.backfilled, 1);
  const eia = writes.area_prices.filter((r) => r.source === 'eia');
  assert.ok(eia.some((r) => r.area === 'SNY' && r.grade === 'regular' && r.period === '2019-06-03' && r.value === 3.1));
  const derived = writes.area_prices.filter((r) => r.source === 'derived');
  assert.ok(derived.length > 0 && derived.every((r) => r.area === 'NY-nassau'));
  assert.ok(writes.area_models.some((m) => m.area === 'SNY' && m.grade === 'regular' && m.q80 > 0));
  assert.deepEqual(writes.estimate_stats.map((s) => [s.id, s.n]), [[1, 1], [2, 3]]); // 2: each Shell predicted from the other
  assert.equal(writes.estimate_stats[1].stations, 2);
  assert.deepEqual(writes.brand_gaps.map((b) => [b.brand, b.stations]), [['shell', 2]]);
  assert.match(writes.deleted[0], /^brand_gaps\?updated_at=lt\./); // brands no longer reported are dropped
  assert.equal(body.brands, 1);
  const states = Object.fromEntries(writes.sync_state.map((s) => [s.key, s]));
  assert.equal(states.eia_backfill.value, '2019-01-01'); // one more year, stopping at the oldest date
  assert.ok(states.averages);
  assert.equal(JSON.stringify(body).includes('eia-secret'), false);

  // A second call within five hours does nothing.
  state.push({ key: 'averages', at: new Date(now - 3600e3).toISOString() });
  calls.length = 0;
  const again = await (await h(new Request('https://x/', { method: 'POST' }))).json();
  assert.equal(again.status, 'fresh');
  assert.equal(calls.length, 1);

  // Without an EIA key it is off.
  const off = await (await makeHandler({}, fetchImpl)(new Request('https://x/', { method: 'POST' }))).json();
  assert.equal(off.status, 'off');
});

test('sync-averages: a failed run is recorded for the status check, without the key', async () => {
  const now = periodTime('2026-12-16');
  const writes = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('sync_state?select')) return new Response('[]', { status: 200 });
    if (u.includes('api.eia.gov')) return new Response('down', { status: 503 });
    if (u.includes('sync_state?on_conflict')) {
      writes.push(...JSON.parse(init.body));
      return new Response(null, { status: 201 });
    }
    throw new Error(`unexpected ${u}`);
  };
  const h = makeHandler({ EIA_API_KEY: 'eia-secret', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc' }, fetchImpl, () => now);
  const res = await h(new Request('https://x/', { method: 'POST' }));
  assert.equal(res.status, 502);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].key, 'averages_error');
  assert.match(writes[0].value, /api\.eia\.gov answered 503/);
  assert.equal(JSON.stringify(writes).includes('eia-secret'), false);
});

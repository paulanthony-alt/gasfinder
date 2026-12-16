import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  haversineKm, compass, estimateDrive, formatDistance, convertPrice, tripCost, timeAgo, L_PER_GAL,
} from '../js/geo.js';
import { mergeStations, applyReports } from '../js/prices.js';
import { stationFromOsm } from '../js/stations.js';
import { demoStations, DEMO_PLACE } from '../js/demo.js';

test('haversine: known city pair', () => {
  // New York City Hall to Philadelphia City Hall is about 129.6 km.
  const km = haversineKm({ lat: 40.7128, lon: -74.006 }, { lat: 39.9526, lon: -75.1652 });
  assert.ok(Math.abs(km - 129.6) < 1, km);
  assert.equal(haversineKm({ lat: 1, lon: 1 }, { lat: 1, lon: 1 }), 0);
});

test('compass directions', () => {
  const o = { lat: 0, lon: 0 };
  assert.equal(compass(o, { lat: 1, lon: 0 }), 'N');
  assert.equal(compass(o, { lat: 0, lon: 1 }), 'E');
  assert.equal(compass(o, { lat: -1, lon: -1 }), 'SW');
});

test('drive estimate grows with distance and is at least a minute', () => {
  assert.equal(estimateDrive(0).minutes, 1);
  const a = estimateDrive(2);
  const b = estimateDrive(20);
  assert.ok(a.roadKm > 2 && b.minutes > a.minutes);
});

test('distance formatting', () => {
  assert.equal(formatDistance(1.609344, 'us'), '1.0 mi');
  assert.equal(formatDistance(0.05, 'us'), '164 ft');
  assert.equal(formatDistance(0.4, 'metric'), '400 m');
  assert.equal(formatDistance(32.2, 'metric'), '32 km');
});

test('price conversion between litres and gallons', () => {
  assert.equal(convertPrice(1, 'L', 'gal'), L_PER_GAL);
  assert.ok(Math.abs(convertPrice(L_PER_GAL, 'gal', 'L') - 1) < 1e-12);
  assert.equal(convertPrice(3, 'gal', 'gal'), 3);
});

test('trip cost counts the round trip', () => {
  const c = tripCost({ price: 3, fill: 10, roadKm: 16.09344, kmPerUnit: 32.18688 }); // 10 mi each way, 20 mpg
  assert.ok(Math.abs(c.tripFuel - 1) < 1e-9);
  assert.ok(Math.abs(c.total - 33) < 1e-9);
});

test('timeAgo', () => {
  const now = 1_000_000_000;
  assert.equal(timeAgo(now - 30_000, now), 'just now');
  assert.equal(timeAgo(now - 10 * 60_000, now), '10 min ago');
  assert.equal(timeAgo(now - 3 * 3600_000, now), '3 h ago');
  assert.equal(timeAgo(now - 3 * 86400_000, now), '3 d ago');
});

test('OSM element to station', () => {
  const s = stationFromOsm({
    type: 'way', id: 7, center: { lat: 1, lon: 2 },
    tags: { amenity: 'fuel', brand: 'Acme', 'addr:housenumber': '5', 'addr:street': 'Main St', 'addr:city': 'Town', 'fuel:diesel': 'no' },
  });
  assert.deepEqual(
    { id: s.id, name: s.name, lat: s.lat, lon: s.lon, address: s.address, diesel: s.diesel },
    { id: 'osm:way/7', name: 'Acme', lat: 1, lon: 2, address: '5 Main St, Town', diesel: false },
  );
});

test('provider stations merge onto nearby OSM stations, others are added', () => {
  const osm = [{ id: 'osm:node/1', name: 'A', lat: 48.0, lon: 2.0, address: '', prices: {} }];
  const price = { value: 1.8, unit: 'L', currency: 'EUR', source: 'fr', at: 1 };
  const merged = mergeStations(osm, [
    { id: 'fr:1', lat: 48.0005, lon: 2.0, address: '1 rue X', prices: { diesel: price } }, // ~55 m away
    { id: 'fr:2', lat: 48.05, lon: 2.0, address: '2 rue Y', prices: { diesel: price } }, // ~5.5 km away
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].prices.diesel.value, 1.8);
  assert.equal(merged[0].address, '1 rue X');
  assert.equal(merged[1].id, 'fr:2');
  assert.deepEqual(osm[0].prices, {}, 'input is not mutated');
});

test('own reports override older feed prices only', () => {
  const stations = [
    { id: 's1', prices: { regular: { value: 3, at: 100, source: 'fr' } } },
    { id: 's2', prices: { regular: { value: 3, at: 500, source: 'fr' } } },
  ];
  const reports = {
    s1: { regular: { value: 2.5, at: 200 } },
    s2: { regular: { value: 2.5, at: 200 } },
  };
  const out = applyReports(stations, reports);
  assert.equal(out[0].prices.regular.source, 'you');
  assert.equal(out[1].prices.regular.value, 3);
});

test('demo data is deterministic and inside the radius', () => {
  const a = demoStations(DEMO_PLACE, 8);
  const b = demoStations(DEMO_PLACE, 8);
  assert.deepEqual(a.map((s) => s.prices.regular.value), b.map((s) => s.prices.regular.value));
  for (const s of a) assert.ok(haversineKm(DEMO_PLACE, s) <= 8.01);
});

import { areasFor, pickAverages } from '../js/averages.js';

test('EIA areas without a county: metro by distance, state, region, then US', () => {
  assert.deepEqual(areasFor({ lat: 41.5, lon: -81.7, region: 'OH' }), ['YCLE', 'SOH', 'R20', 'NUS']); // Cleveland
  assert.deepEqual(areasFor({ lat: 39.96, lon: -83.0, region: 'OH' }), ['SOH', 'R20', 'NUS']); // Columbus
  assert.deepEqual(areasFor({ lat: 33.75, lon: -84.39, region: 'GA' }), ['R1Z', 'NUS']); // Atlanta
  assert.deepEqual(areasFor({ lat: 0, lon: 0 }), ['NUS']);
});

test('EIA averages: most specific area, latest week', () => {
  const rows = [
    { period: '2026-12-01', duoarea: 'SOH', product: 'EPMR', value: '3.01', 'area-name': 'OHIO' },
    { period: '2026-12-08', duoarea: 'SOH', product: 'EPMR', value: '3.05', 'area-name': 'OHIO' },
    { period: '2026-12-08', duoarea: 'NUS', product: 'EPMR', value: 3.2, 'area-name': 'U.S.' },
    { period: '2026-12-08', duoarea: 'NUS', product: 'EPD2D', value: 3.7, 'area-name': 'U.S.' },
  ];
  const a = pickAverages(rows, ['SOH', 'R20', 'NUS']);
  assert.deepEqual(a.regular, { value: 3.05, weekly: 3.05, area: 'Ohio', code: 'SOH', period: '2026-12-08' });
  assert.equal(a.diesel.area, 'US');
  assert.equal(a.premium, undefined);
});

import { applyShared } from '../js/prices.js';
import { toStations, bbox } from '../js/shared.js';

test('shared rows become stations with prices by grade', () => {
  const st = toStations([
    { station_id: 'osm:node/1', station_name: 'A', lat: 40, lon: -83, grade: 'regular', price: '3.199', unit: 'gal', currency: 'USD', reported_at: '2026-12-15T10:00:00Z', reports_24h: 3 },
    { station_id: 'osm:node/1', station_name: 'A', lat: 40, lon: -83, grade: 'diesel', price: 3.7, unit: 'gal', currency: 'USD', reported_at: '2026-12-15T09:00:00Z', reports_24h: 1 },
  ]);
  assert.equal(st.length, 1);
  assert.deepEqual(st[0].prices.regular, { value: 3.199, unit: 'gal', currency: 'USD', at: Date.parse('2026-12-15T10:00:00Z'), source: 'shared', count: 3 });
  assert.equal(st[0].prices.diesel.value, 3.7);
});

test('bbox covers the radius', () => {
  const b = bbox({ lat: 40, lon: -83 }, 10);
  assert.ok(haversineKm({ lat: 40, lon: -83 }, { lat: b.max_lat, lon: -83 }) >= 9.99);
  assert.ok(haversineKm({ lat: 40, lon: -83 }, { lat: 40, lon: b.max_lon }) >= 9.99);
});

test('shared prices apply by id, by position, or add a station; newer wins', () => {
  const stations = [
    { id: 'osm:node/1', lat: 40, lon: -83, prices: { regular: { value: 3, at: 500, source: 'fr' } } },
    { id: 'osm:node/2', lat: 41, lon: -83, prices: {} },
  ];
  const out = applyShared(stations, [
    { id: 'osm:node/1', lat: 40, lon: -83, prices: { regular: { value: 2.9, at: 400 }, diesel: { value: 3.5, at: 400 } } },
    { id: 'osm:node/old', lat: 41.0003, lon: -83, prices: { regular: { value: 3.1, at: 1 } } },
    { id: 'osm:node/far', lat: 45, lon: -83, prices: { regular: { value: 3.2, at: 1 } } },
  ]);
  assert.equal(out[0].prices.regular.value, 3, 'older shared price does not replace newer feed price');
  assert.equal(out[0].prices.diesel.value, 3.5);
  assert.equal(out[1].prices.regular.value, 3.1, 'matched by position');
  assert.equal(out.length, 3);
  assert.equal(out[2].id, 'osm:node/far');
  assert.deepEqual(stations[1].prices, {}, 'input not mutated');
});

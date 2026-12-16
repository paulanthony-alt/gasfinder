import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brandKey, stationGaps, brandGaps, patternOffset, patternBacktest, patternsReady, DAY,
} from '../js/estimate.js';
import { stationPatterns } from '../js/averages.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

// A repeatable "random" number in [-1, 1).
function rng(seed) {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 1073741824) - 1;
}

/** Stations on a grid ~0.7 km apart, two reports each, against a flat 3.50 area average. */
function world({ gapOf, seed = 7 }) {
  const r = rng(seed);
  const brands = ['Costco', 'Shell', 'Mobil', 'Gulf'];
  const reports = [];
  for (let i = 0; i < 48; i++) {
    const lat = 41 + Math.floor(i / 8) * 0.0063;
    const lon = -73.5 + (i % 8) * 0.0085;
    const brand = brands[i % 4];
    const gap = gapOf({ brand, lat, lon, i, r });
    for (const k of [0, 1])
      reports.push({ station: `osm:${i}`, brand, lat, lon, grade: 'regular', price: 3.5 + gap + 0.02 * r(), at: Date.now() - (10 + 20 * k) * DAY, area: 'Y35NY|regular' });
  }
  return reports;
}
const flat = () => 3.5;

test('brand keys: names and brands match across spellings', () => {
  assert.equal(brandKey('Shell'), 'shell');
  assert.equal(brandKey('Shell Gas Station'), 'shell');
  assert.equal(brandKey('Mobil Mart'), 'mobil');
  assert.equal(brandKey('7-Eleven'), '7eleven');
  assert.equal(brandKey("Sam's Club"), 'samsclub');
  assert.equal(brandKey('Cumberland Farms'), 'cumberlandfarms');
  assert.equal(brandKey('Gas'), null);
  assert.equal(brandKey(''), null);
});

test('station gaps, brand gaps shrunk towards zero, neighbourhood weighted by distance', () => {
  const reports = [
    { station: 'a', brand: 'Costco', lat: 41, lon: -73.5, price: 3.2, at: 1, area: 'x' },
    { station: 'a', brand: 'Costco', lat: 41, lon: -73.5, price: 3.3, at: 2, area: 'x' },
    { station: 'b', name: 'Costco Gasoline', lat: 41.01, lon: -73.5, price: 3.25, at: 1, area: 'x' },
    { station: 'c', brand: 'Shell', lat: 41.001, lon: -73.501, price: 3.7, at: 1, area: 'x' },
    { station: 'd', brand: 'Shell', lat: 41, lon: -73.5, price: 3.6, at: 1, area: 'nope' }, // no area series
  ];
  const gaps = stationGaps(reports, (area) => (area === 'x' ? 3.5 : null));
  assert.equal(gaps.length, 3);
  const a = gaps.find((g) => g.station === 'a');
  close(a.gap, -0.25);
  assert.equal(a.n, 2);
  assert.equal(gaps.find((g) => g.station === 'b').brand, 'costcogasoline'); // a different key: no brand tag on that report
  const brands = brandGaps(gaps);
  close(brands.costco.gap, -0.25 / 3, 1e-4); // one station, shrunk as if two more sat at the average
  assert.equal(brands.costco.stations, 1);
  close(brands.shell.gap, 0.2 / 3, 1e-4);

  // A Costco right next to station a: brand gap plus what's left of the neighbours' gaps.
  const bg = (b) => brands[b]?.gap ?? 0;
  const p = patternOffset({ lat: 41, lon: -73.5005, brand: 'costco' }, gaps, bg, { scaleKm: 2 });
  close(p.brand, brands.costco.gap);
  assert.equal(p.near, 3);
  assert.ok(p.hood < 0 && p.hood > -0.25, String(p.hood));
  close(p.offset, p.brand + p.hood);
  // Skipping a station leaves it out.
  const q = patternOffset({ lat: 41, lon: -73.5005, brand: 'costco' }, gaps, bg, { scaleKm: 2, skip: (g) => g.station === 'c' });
  assert.equal(q.near, 2);
});

test('patterns switch on where brands and neighbourhoods explain prices', () => {
  const brandGap = { Costco: -0.25, Shell: 0.1, Mobil: 0.05, Gulf: -0.05 };
  const reports = world({ gapOf: ({ brand, lon }) => brandGap[brand] + (lon > -73.47 ? 0.08 : -0.04) });
  const s = patternBacktest(reports, flat);
  assert.equal(s.stations, 48);
  assert.equal(s.n, 96);
  assert.ok(s.mae < s.maeUnadjusted / 2, JSON.stringify(s));
  assert.ok(s.q80 <= 0.2, JSON.stringify(s));
  assert.ok([1, 2, 4].includes(s.params.scaleKm));
  assert.equal(patternsReady(s), true);
});

test('patterns stay off when prices have no brand or neighbourhood pattern', () => {
  const reports = world({ gapOf: ({ r }) => 0.3 * r(), seed: 11 });
  const s = patternBacktest(reports, flat);
  assert.equal(s.stations, 48);
  assert.ok(s.mae >= s.maeUnadjusted * 0.95, JSON.stringify(s)); // no real gain
  assert.equal(patternsReady({ ...s }), s.mae < s.maeUnadjusted && s.q80 <= 0.2);
  assert.equal(patternsReady(s), false);
});

test('patterns need enough stations and checks, and must beat the plain average', () => {
  const ok = { stations: 20, n: 40, q80: 0.2, mae: 0.08, maeUnadjusted: 0.12 };
  assert.equal(patternsReady(ok), true);
  assert.equal(patternsReady({ ...ok, stations: 19 }), false);
  assert.equal(patternsReady({ ...ok, n: 39 }), false);
  assert.equal(patternsReady({ ...ok, q80: 0.21 }), false);
  assert.equal(patternsReady({ ...ok, mae: 0.12 }), false);
  assert.equal(patternsReady(null), false);
  // A station with no other station of its brand and none nearby isn't counted.
  const lone = [{ station: 'x', brand: 'Solo', lat: 40, lon: -74, price: 3.4, at: 1, area: 'a' }];
  assert.equal(patternBacktest(lone, flat).n, 0);
});

test('app: each station gets its brand gap and its neighbourhood, never its own reports', () => {
  const inputs = {
    series: { Y35NY: { regular: [['2026-11-30', 3.5], ['2026-12-07', 3.5], ['2026-12-14', 3.5]] } },
    models: {},
    brands: { mobil: { gap: -0.06, stations: 4 }, shell: { gap: 0.04, stations: 7 } },
    pattern: { params: { scaleKm: 2 } },
  };
  const at = Date.parse('2026-12-10T12:00:00Z');
  const h = (station, brand, lat, lon, price) => ({ station, brand, name: brand, lat, lon, grade: 'regular', price, unit: 'gal', currency: 'USD', at, area: 'Y35NY' });
  const history = [h('osm:node/9', 'Shell', 41.0005, -73.5, 3.6), h('osm:node/1', 'Mobil', 41, -73.5, 2.9)];
  const stations = [
    { id: 'osm:node/1', name: 'Mobil', brand: 'Mobil', lat: 41, lon: -73.5, prices: {} },
    { id: 'osm:node/2', name: 'Sunoco', brand: '', lat: 41.3, lon: -73.5, prices: {} }, // 33 km away, unknown brand
  ];
  const [mobil, far] = stationPatterns(stations, history, inputs);
  close(mobil.pattern.brand, -0.06);
  assert.equal(mobil.pattern.brandStations, 4);
  assert.equal(mobil.pattern.near, 1); // the Shell next door; its own $2.90 report is left out
  close(mobil.pattern.hood, (0.1 - 0.04) * Math.exp(-((0.0556 / 2) ** 2)) / (Math.exp(-((0.0556 / 2) ** 2)) + 1), 1e-3);
  assert.equal(far.pattern.near, 0);
  assert.equal(far.pattern.offset, 0);
  assert.equal(far.pattern.brandStations, 0);
});

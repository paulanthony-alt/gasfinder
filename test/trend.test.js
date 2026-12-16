import test from 'node:test';
import assert from 'node:assert/strict';
import { niceTicks, trendSummary, trendGeometry } from '../js/trend.js';

const DAY = 86400000;
const t = (d) => Date.parse(`${d}T12:00:00Z`);

test('trend ticks are clean round prices covering the data', () => {
  assert.deepEqual(niceTicks(3.43, 3.92), [3.4, 3.6, 3.8, 4]);
  assert.deepEqual(niceTicks(3.41, 3.47), [3.4, 3.45, 3.5]);
  assert.deepEqual(niceTicks(2.9, 4.6), [2.5, 3, 3.5, 4, 4.5, 5]);
});

test('trend summary: change over about four weeks, with the high and low', () => {
  const pts = [['2026-11-16', 3.8], ['2026-11-23', 3.75], ['2026-11-30', 3.678], ['2026-12-07', 3.573], ['2026-12-14', 3.448]].map(([d, v]) => [t(d), v]);
  const s = trendSummary(pts, { t: t('2026-12-16'), value: 3.426 });
  assert.equal(s.weeks, 4); // from Nov 16 (closest to 28 days before Dec 16... Nov 18)
  assert.ok(Math.abs(s.change - (3.426 - 3.8)) < 1e-9);
  assert.equal(s.high, 3.8);
  assert.equal(s.low, 3.426);
  // Without today's estimate the last week is the end.
  assert.ok(Math.abs(trendSummary(pts).change - (3.448 - 3.8)) < 1e-9);
});

test('trend geometry: inside the frame, newest on the right, today after the last week', () => {
  const pts = Array.from({ length: 10 }, (_, i) => [t('2026-10-05') + i * 7 * DAY, 3.9 - i * 0.05]);
  const today = { t: pts[9][0] + 2 * DAY, value: 3.42, low: 3.4, high: 3.44 };
  const g = trendGeometry(pts, today, { w: 400, h: 150 });
  assert.equal(g.pts.length, 10);
  for (const p of g.pts) assert.ok(p.x >= 44 && p.x <= 400 - 64 && p.y >= 10 && p.y <= 150 - 22, JSON.stringify(p));
  assert.ok(g.pts[0].y < g.pts[9].y); // falling prices go down
  assert.ok(g.end.x > g.pts[9].x && g.end.x <= 400 - 64 + 1e-9);
  assert.ok(g.end.yLow > g.end.y && g.end.yHigh < g.end.y);
  assert.match(g.line, /^M[\d.]+,[\d.]+(L[\d.]+,[\d.]+){9}$/);
  assert.ok(g.area.endsWith('Z'));
  assert.deepEqual(g.months.map((m) => new Date(m.t).getUTCMonth()), [9, 10, 11]); // Oct, Nov, Dec
});

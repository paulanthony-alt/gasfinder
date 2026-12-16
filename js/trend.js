// The area-average trend: a small line chart of the weekly averages, ending
// at today's estimate. Pure functions: app.js draws the result and adds hover.

const DAY = 86400000;

/** Clean tick values covering [min, max]: steps of 5, 10, 20, 25 or 50 cents. */
export function niceTicks(min, max, target = 4) {
  const span = Math.max(max - min, 0.05);
  const step = [0.05, 0.1, 0.2, 0.25, 0.5, 1].find((s) => span / s <= target) || 1;
  const lo = Math.floor(min / step + 1e-9) * step;
  const hi = Math.ceil(max / step - 1e-9) * step;
  const out = [];
  for (let v = lo; v <= hi + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

/**
 * The direction in words: change over the last 4 weeks to today's value, and
 * the high and low of the period. points: [[time, value]] weekly, oldest first.
 */
export function trendSummary(points, today) {
  if (!points?.length) return null;
  const end = today ?? { t: points[points.length - 1][0], value: points[points.length - 1][1] };
  const from = end.t - 28 * DAY;
  // The weekly value closest to four weeks before the end.
  const ref = points.reduce((m, p) => (Math.abs(p[0] - from) < Math.abs(m[0] - from) ? p : m));
  const change = end.value - ref[1];
  const all = [...points.map((p) => p[1]), end.value];
  const hi = points.reduce((m, p) => (p[1] > m[1] ? p : m));
  return { change, weeks: Math.round((end.t - ref[0]) / (7 * DAY)), high: Math.max(...all), low: Math.min(...all), highAt: hi[0] };
}

/**
 * Geometry for an SVG of width w and height h.
 * points: weekly [[t, v]]; today: { t, value, low, high } or null.
 * Returns scaled points, the line and area paths, ticks and month labels.
 */
export function trendGeometry(points, today, { w, h, pad = { l: 44, r: 64, t: 10, b: 22 } }) {
  const ts = points.map((p) => p[0]).concat(today ? [today.t] : []);
  const vs = points.map((p) => p[1]).concat(today ? [today.low ?? today.value, today.high ?? today.value] : []);
  const ticks = niceTicks(Math.min(...vs), Math.max(...vs));
  const t0 = Math.min(...ts);
  const t1 = Math.max(...ts);
  const v0 = ticks[0];
  const v1 = ticks[ticks.length - 1];
  const x = (t) => pad.l + ((t - t0) / Math.max(t1 - t0, 1)) * (w - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - v0) / Math.max(v1 - v0, 1e-9)) * (h - pad.t - pad.b);
  const pts = points.map(([t, v]) => ({ t, v, x: x(t), y: y(v) }));
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
  const base = y(v0);
  const area = pts.length ? `${line}L${pts[pts.length - 1].x.toFixed(1)},${base.toFixed(1)}L${pts[0].x.toFixed(1)},${base.toFixed(1)}Z` : '';
  const end = today ? { t: today.t, v: today.value, x: x(today.t), y: y(today.value), yLow: today.low != null ? y(today.low) : null, yHigh: today.high != null ? y(today.high) : null } : null;
  // A label at the first week of each month.
  const months = [];
  let last = '';
  for (const p of pts) {
    const d = new Date(p.t);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    if (key !== last && d.getUTCDate() <= 7) months.push({ x: p.x, t: p.t });
    last = key;
  }
  return { pts, line, area, end, ticks: ticks.map((v) => ({ v, y: y(v) })), months, pad, base };
}

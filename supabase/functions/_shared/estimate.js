// Price estimates from free public averages and people's price reports.
//
// Used by the app and by the sync-averages edge function. Keep this file and
// supabase/functions/_shared/estimate.js identical: a test checks.
//
// 1. Area average today. EIA's weekly averages are Monday prices, published a
//    day later. Retail prices take about a week to pass on a wholesale move,
//    and falls drag on longer than rises, so part of a week's change carries
//    on into the next. nowcast() extends the last weekly value by
//    beta × last week's change for the days since the survey. fitModel()
//    learns beta (separately for rises and falls) from each area's history and
//    keeps it only if that beats the plain weekly number on the last two years.
// 2. A station's price today. A station's price moves with its area, so a
//    report is brought up to today by how much the area average moved since
//    then (estimateFromReports). Newer reports weigh more. backtest() checks
//    this against every later report, and the app shows station estimates only
//    once enough of those checks were close (estimatesReady).
//
// Prices are in US dollars per gallon; points are [time in ms, value], oldest first.

export const DAY = 86400000;
export const MAX_NOWCAST_DAYS = 10; // don't extend a weekly value further than this
export const HALF_LIFE_DAYS = 14; // weight of a report halves every two weeks
export const MAX_REPORT_AGE_DAYS = 90;
export const READY = { minChecked: 20, maxQ80: 0.15 }; // when station estimates are shown
export const AGE_BUCKETS = [
  ['0-7', 0, 7],
  ['7-30', 7, 30],
  ['30-90', 30, 91],
];

/** EIA period 'YYYY-MM-DD' (a Monday) as a time, at midday UTC. */
export const periodTime = (p) => Date.parse(`${String(p).slice(0, 10)}T12:00:00Z`);

const weekApart = (a, b) => Math.round((b - a) / DAY) === 7;
const mean = (xs) => xs.reduce((t, x) => t + x, 0) / xs.length;
const round = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Value at quantile q (0–1) of a list of numbers. */
export function quantile(xs, q) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

/** [previous weekly change, next weekly change] for each run of three consecutive weeks. */
export function weeklyChanges(points) {
  const out = [];
  for (let i = 2; i < points.length; i++) {
    const [t0, a] = points[i - 2];
    const [t1, b] = points[i - 1];
    const [t2, c] = points[i];
    if (weekApart(t0, t1) && weekApart(t1, t2)) out.push([b - a, c - b]);
  }
  return out;
}

function fitBetas(pairs) {
  const fit = (ps) => {
    const xx = ps.reduce((t, [x]) => t + x * x, 0);
    return xx > 0 ? clamp(ps.reduce((t, [x, y]) => t + x * y, 0) / xx, 0, 1) : 0;
  };
  return { up: fit(pairs.filter(([x]) => x > 0)), down: fit(pairs.filter(([x]) => x <= 0)) };
}

/**
 * Learn how much of last week's change carries on, from an area's weekly history.
 * Tested on the last testWeeks weeks with betas fitted on the weeks before.
 * Returns null without enough history.
 */
export function fitModel(points, { testWeeks = 104, minPairs = 150 } = {}) {
  const pairs = weeklyChanges(points);
  if (pairs.length < minPairs) return null;
  const split = Math.max(52, pairs.length - testWeeks);
  const train = fitBetas(pairs.slice(0, split));
  const test = pairs.slice(split);
  const naive = test.map(([, y]) => Math.abs(y));
  const model = test.map(([x, y]) => Math.abs(y - (x > 0 ? train.up : train.down) * x));
  const useIt = mean(model) < mean(naive);
  const all = fitBetas(pairs);
  return {
    betaUp: useIt ? round(all.up, 3) : 0,
    betaDown: useIt ? round(all.down, 3) : 0,
    n: test.length,
    maeWeekly: round(mean(naive)),
    maeNowcast: round(useIt ? mean(model) : mean(naive)),
    q80: round(quantile(useIt ? model : naive, 0.8)), // typical error one week after the survey
  };
}

/**
 * An area's average at time `at`: the last weekly value, extended by the
 * model for the days since. low/high cover about 80% of past errors.
 */
export function nowcast(points, model, at) {
  if (!points?.length) return null;
  const [t1, v1] = points[points.length - 1];
  const prev = points.length > 1 ? points[points.length - 2] : null;
  const days = Math.max(0, (at - t1) / DAY);
  const f = Math.min(days, MAX_NOWCAST_DAYS) / 7;
  const trend = prev && weekApart(prev[0], t1) ? v1 - prev[1] : 0;
  const beta = !model ? 0 : trend > 0 ? model.betaUp : model.betaDown;
  const value = v1 + beta * f * trend;
  const err = model ? model.q80 * f : null;
  return {
    value,
    low: err == null ? null : value - err,
    high: err == null ? null : value + err,
    weekly: v1,
    period: t1,
    days,
    trend,
  };
}

/** An area's average at any time: between weekly values, a straight line; after the last, the nowcast. */
export function valueAt(points, model, t) {
  if (!points?.length) return null;
  if (t <= points[0][0]) return points[0][1];
  if (t >= points[points.length - 1][0]) return nowcast(points, model, t).value;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const [ta, va] = points[lo];
  const [tb, vb] = points[hi];
  return va + ((vb - va) * (t - ta)) / (tb - ta);
}

/**
 * A station's price at time `at`, from its earlier reports.
 * reports: [{ price, at, area }]; areaValue(area, t) gives that area's average.
 * Each report is moved by its area's change since it was made; newer ones weigh more.
 */
export function estimateFromReports(reports, at, areaValue) {
  let sw = 0;
  let sv = 0;
  let n = 0;
  let newest = -Infinity;
  for (const r of reports) {
    const age = (at - r.at) / DAY;
    if (!(age >= 0 && age <= MAX_REPORT_AGE_DAYS)) continue;
    const then = areaValue(r.area, r.at);
    const now = areaValue(r.area, at);
    if (then == null || now == null) continue;
    const w = 0.5 ** (age / HALF_LIFE_DAYS);
    sw += w;
    sv += w * (r.price + now - then);
    n++;
    newest = Math.max(newest, r.at);
  }
  if (!n) return null;
  return { value: sv / sw, n, newest, ageDays: (at - newest) / DAY };
}

const bucketOf = (ageDays) => AGE_BUCKETS.find(([, lo, hi]) => ageDays >= lo && ageDays < hi)?.[0];

/**
 * How close estimates would have been: each report is compared with the
 * estimate from that station's reports made at least minGapDays earlier.
 * reports: [{ station, grade, price, at, area }].
 */
export function backtest(reports, areaValue, { minGapDays = 1 } = {}) {
  const groups = new Map();
  for (const r of reports) {
    const k = `${r.station}|${r.grade}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const checks = [];
  for (const list of groups.values()) {
    list.sort((a, b) => a.at - b.at);
    for (const r of list) {
      const prior = list.filter((p) => p.at <= r.at - minGapDays * DAY);
      if (!prior.length) continue;
      const est = estimateFromReports(prior, r.at, areaValue);
      if (!est) continue;
      checks.push({ err: r.price - est.value, naive: r.price - prior[prior.length - 1].price, age: est.ageDays });
    }
  }
  const abs = (xs) => xs.map(Math.abs);
  const summary = (cs) => ({ n: cs.length, q80: cs.length ? round(quantile(abs(cs.map((c) => c.err)), 0.8)) : null });
  return {
    n: checks.length,
    mae: checks.length ? round(mean(abs(checks.map((c) => c.err)))) : null,
    q80: summary(checks).q80,
    bias: checks.length ? round(mean(checks.map((c) => c.err))) : null,
    maeUnadjusted: checks.length ? round(mean(abs(checks.map((c) => c.naive)))) : null,
    buckets: Object.fromEntries(AGE_BUCKETS.map(([name]) => [name, summary(checks.filter((c) => bucketOf(c.age) === name))])),
  };
}

/** Whether backtested station estimates are close enough to show. */
export const estimatesReady = (stats) => !!stats && stats.n >= READY.minChecked && stats.q80 != null && stats.q80 <= READY.maxQ80;

/** The ± margin for an estimate whose newest report is ageDays old. */
export function marginFor(ageDays, stats) {
  const b = stats?.buckets?.[bucketOf(ageDays)];
  return b && b.n >= 10 && b.q80 != null ? b.q80 : stats?.q80 ?? null;
}

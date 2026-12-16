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
// 3. Stations nobody has reported. A station sits a fairly steady amount above
//    or below its area average, and its brand and neighbourhood explain part of
//    that. stationGaps() turns reports into each station's usual gap; a brand's
//    gap is the average of its stations' gaps, pulled towards zero when few
//    stations back it; a neighbourhood's is what is left of nearby stations'
//    gaps, weighted by distance. patternBacktest() predicts every reported
//    station from the other stations only, and the app shows these estimates
//    only once that beats the plain area average closely enough (patternsReady).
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

// ---------- 3. brand and neighbourhood patterns ----------

export const PATTERN_READY = { minStations: 20, minChecked: 40, maxQ80: 0.2 };
export const PATTERN_SCALES_KM = [1, 2, 4]; // neighbourhood sizes tried; the best one on the check is used
const K_BRAND = 2; // a brand's gap is shrunk as if two more of its stations sat at the average
const K_NEAR = 1; // the same for a neighbourhood, in units of one station right next door
const NEAR_MAX_KM = 8;

const STOP_WORDS = ['gas', 'station', 'stations', 'fuel', 'fuels', 'petrol', 'service', 'services', 'inc', 'llc', 'the', 'and', 'co', 'mart', 'market', 'food', 'express'];

/** A brand or station name as a key: "Shell", "Shell Gas Station" → "shell"; "7-Eleven" → "7eleven". */
export function brandKey(name) {
  const words =
    String(name || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/['’]/g, '')
      .match(/[a-z0-9]+/g) || [];
  return words.filter((w) => !STOP_WORDS.includes(w)).join('').slice(0, 60) || null;
}

function km(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/**
 * Each reported station's usual gap from its area average.
 * reports: [{ station, brand, name, lat, lon, price, at, area }]; areaValue(area, t) as for backtest.
 * Returns [{ station, brand, lat, lon, gap, n, checks: [{ price, base }] }].
 */
export function stationGaps(reports, areaValue) {
  const by = new Map();
  for (const r of reports) {
    const base = areaValue(r.area, r.at);
    if (base == null || !(r.price > 0)) continue;
    let s = by.get(r.station);
    if (!s) by.set(r.station, (s = { station: r.station, brand: brandKey(r.brand || r.name), lat: r.lat, lon: r.lon, sum: 0, checks: [] }));
    s.sum += r.price - base;
    s.checks.push({ price: r.price, base });
  }
  return [...by.values()].map(({ sum, ...s }) => ({ ...s, gap: sum / s.checks.length, n: s.checks.length }));
}

/** Each brand's gap: the sum of its stations' gaps over (stations + K_BRAND). */
export function brandGaps(stations) {
  const acc = new Map();
  for (const s of stations) {
    if (!s.brand) continue;
    const a = acc.get(s.brand) || { sum: 0, n: 0 };
    a.sum += s.gap;
    a.n++;
    acc.set(s.brand, a);
  }
  return Object.fromEntries([...acc].map(([b, a]) => [b, { gap: round(a.sum / (a.n + K_BRAND)), stations: a.n }]));
}

/**
 * How far a station is likely to sit from its area average: its brand's gap
 * plus its neighbourhood's. point: { lat, lon, brand (a brandKey) }.
 * brandGap(brand) gives a brand's gap (0 if unknown); skip(station, km) leaves
 * stations out (the station itself).
 */
export function patternOffset(point, stations, brandGap, { scaleKm = 2, skip = () => false } = {}) {
  const brand = point.brand ? brandGap(point.brand) : 0;
  let sw = 0;
  let sv = 0;
  let near = 0;
  for (const s of stations) {
    const d = km(point, s);
    if (d > NEAR_MAX_KM || skip(s, d)) continue;
    const w = Math.exp(-((d / scaleKm) ** 2));
    sw += w;
    sv += w * (s.gap - (s.brand ? brandGap(s.brand) : 0));
    if (d <= 2 * scaleKm) near++;
  }
  const hood = sv / (sw + K_NEAR);
  return { offset: brand + hood, brand, hood, near };
}

/**
 * How close brand-and-neighbourhood estimates would have been for stations
 * nobody had reported: each reported station is predicted from the others only,
 * counting the stations that would get one (another station of their brand, or
 * one nearby, was reported).
 * Tries each neighbourhood size and keeps the best. maeUnadjusted is the plain
 * area average's error on the same reports.
 */
export function patternBacktest(reports, areaValue, scales = PATTERN_SCALES_KM) {
  const stations = stationGaps(reports, areaValue);
  const tot = new Map();
  for (const s of stations) {
    if (!s.brand) continue;
    const a = tot.get(s.brand) || { sum: 0, n: 0 };
    a.sum += s.gap;
    a.n++;
    tot.set(s.brand, a);
  }
  let best = null;
  for (const scaleKm of scales) {
    const errs = [];
    const base = [];
    const stationsChecked = [];
    for (const s of stations) {
      // Brand gaps without this station.
      const brandGap = (b) => {
        const a = tot.get(b);
        if (!a) return 0;
        const own = b === s.brand;
        const n = a.n - (own ? 1 : 0);
        return n > 0 ? (a.sum - (own ? s.gap : 0)) / (n + K_BRAND) : 0;
      };
      const { offset, near } = patternOffset(s, stations, brandGap, { scaleKm, skip: (o) => o.station === s.station });
      // Only stations the app would show an estimate for: some other station of its brand, or one nearby.
      const sameBrand = s.brand ? (tot.get(s.brand)?.n || 0) - 1 : 0;
      if (!sameBrand && !near) continue;
      stationsChecked.push(s.station);
      for (const c of s.checks) {
        errs.push(c.price - (c.base + offset));
        base.push(c.price - c.base);
      }
    }
    if (!errs.length) {
      best ||= { n: 0, stations: 0, mae: null, q80: null, bias: null, maeUnadjusted: null, params: null };
      continue;
    }
    const abs = errs.map(Math.abs);
    const r = {
      n: errs.length,
      stations: new Set(stationsChecked).size,
      mae: round(mean(abs)),
      q80: round(quantile(abs, 0.8)),
      bias: round(mean(errs)),
      maeUnadjusted: round(mean(base.map(Math.abs))),
      params: { scaleKm },
    };
    if (!best?.n || r.mae < best.mae) best = r;
  }
  return best;
}

/** Whether brand-and-neighbourhood estimates are close enough to show. */
export const patternsReady = (stats) =>
  !!stats &&
  stats.stations >= PATTERN_READY.minStations &&
  stats.n >= PATTERN_READY.minChecked &&
  stats.q80 != null &&
  stats.q80 <= PATTERN_READY.maxQ80 &&
  stats.mae < stats.maeUnadjusted;

// US area average prices, used as a baseline next to station prices.
//
// Normally they come from the app's own database (filled by the sync-averages
// edge function from EIA and NYSERDA), already brought up to today: see
// js/estimate.js. When that isn't available, the app asks EIA for the plain
// weekly numbers (fetchAverages), with your own key or through the eia edge
// function.

import { PRODUCTS, areasFor, areaName } from './areas.js';
import { nowcast, valueAt, periodTime, estimateFromReports, marginFor, stationGaps, patternOffset, brandKey, DAY } from './estimate.js';

export { areasFor };

const STALE_DAYS = 28; // a series whose last value is older than this is skipped

/**
 * Today's averages from the app's database (see estimate_inputs in schema.sql).
 * inputs: { series: { area: { grade: [[period, value], ...] } }, models: { area: { grade: model } } }
 * Returns { [grade]: { value, low, high, weekly, period, days, trend, code, area } }, using
 * for each grade the most local area that has a recent series.
 */
export function averagesFromInputs(inputs, areas, at = Date.now()) {
  const out = {};
  for (const grade of Object.keys(PRODUCTS)) {
    for (const code of areas) {
      const pts = points(inputs, code, grade);
      if (!pts.length || at - pts[pts.length - 1][0] > STALE_DAYS * DAY) continue;
      const nc = nowcast(pts, inputs.models?.[code]?.[grade] || null, at);
      out[grade] = { ...nc, period: new Date(nc.period).toISOString().slice(0, 10), code, area: areaName(code) };
      break;
    }
  }
  return out;
}

/** An area's series as [[time, value]], oldest first. */
export function points(inputs, code, grade) {
  return (inputs?.series?.[code]?.[grade] || []).map(([p, v]) => [periodTime(p), +v]);
}

/** areaValue(code, t) for estimateFromReports, from the same inputs; null if the area or grade is missing. */
export function areaValueFn(inputs, grade) {
  const cache = new Map();
  return (code, t) => {
    if (!cache.has(code)) cache.set(code, points(inputs, code, grade));
    const pts = cache.get(code);
    return pts.length ? valueAt(pts, inputs.models?.[code]?.[grade] || null, t) : null;
  };
}

/**
 * Estimates for stations from their shared reports (see fetchStationHistory).
 * Each report is moved with its area's average since it was made; low/high is
 * the margin that covered 80% of past checks for estimates of that age.
 * Returns [{ id, name, lat, lon, est: { [grade]: { value, low, high, n, newest, ageDays } } }].
 */
export function stationEstimates(history, inputs, at = Date.now()) {
  const byStation = new Map();
  for (const r of history || []) {
    if (r.unit !== 'gal' || r.currency !== 'USD' || !r.area || !PRODUCTS[r.grade] || !(r.price > 0)) continue;
    let s = byStation.get(r.station);
    if (!s) byStation.set(r.station, (s = { id: r.station, name: r.name || 'Gas station', lat: r.lat, lon: r.lon, reports: {} }));
    (s.reports[r.grade] ||= []).push(r);
  }
  const fns = {};
  const out = [];
  for (const s of byStation.values()) {
    const est = {};
    for (const [grade, reports] of Object.entries(s.reports)) {
      const e = estimateFromReports(reports, at, (fns[grade] ||= areaValueFn(inputs, grade)));
      if (!e) continue;
      const m = marginFor(e.ageDays, inputs?.stats);
      est[grade] = { ...e, low: m == null ? null : e.value - m, high: m == null ? null : e.value + m };
    }
    if (Object.keys(est).length) out.push({ id: s.id, name: s.name, lat: s.lat, lon: s.lon, est });
  }
  return out;
}

/** areaValue('area|grade', t) over every series in the inputs. */
export function areaValueAll(inputs) {
  const fns = {};
  return (key, t) => {
    const [code, grade] = key.split('|');
    return (fns[grade] ||= areaValueFn(inputs, grade))(code, t);
  };
}

/**
 * For each station, how far it is likely to sit from the area average, from
 * its brand's gap (inputs.brands, learned from every reported station) and the
 * gaps of reported stations near it (history). Its own reports are left out,
 * as in the check that switches these estimates on.
 * Returns the stations with s.pattern = { offset, brand, hood, near, brandStations }.
 */
export function stationPatterns(stations, history, inputs) {
  const usable = (history || []).filter((r) => r.unit === 'gal' && r.currency === 'USD' && r.area && PRODUCTS[r.grade]);
  const gaps = stationGaps(
    usable.map((r) => ({ ...r, area: `${r.area}|${r.grade}` })),
    areaValueAll(inputs),
  );
  const brandGap = (b) => inputs?.brands?.[b]?.gap ?? 0;
  const scaleKm = inputs?.pattern?.params?.scaleKm || 2;
  return stations.map((s) => {
    const brand = brandKey(s.brand || s.name);
    const ids = new Set([s.id, ...(s.aliases || [])]);
    const p = patternOffset({ lat: s.lat, lon: s.lon, brand }, gaps, brandGap, {
      scaleKm,
      skip: (g, d) => ids.has(g.station) || d < 0.03,
    });
    return { ...s, pattern: { ...p, brandStations: (brand && inputs?.brands?.[brand]?.stations) || 0 } };
  });
}

/**
 * From EIA rows, pick for each grade the latest price of the most specific area.
 * Returns { [grade]: { value, area, code, period } }.
 */
export function pickAverages(rows, areas) {
  const out = {};
  for (const [grade, product] of Object.entries(PRODUCTS)) {
    for (const code of areas) {
      const hit = rows
        .filter((r) => r.product === product && r.duoarea === code && r.value != null && r.value !== '')
        .sort((a, b) => String(b.period).localeCompare(String(a.period)))[0];
      if (hit) {
        out[grade] = { value: +hit.value, weekly: +hit.value, area: areaName(code), code, period: hit.period };
        break;
      }
    }
  }
  return out;
}

/**
 * Plain weekly EIA averages for a US place, cached for 12 hours.
 * from: { apiKey } to ask EIA directly with your own key, or
 *       { proxy: { url, headers } } to go through the app's eia edge function.
 * Resolves to {} when the edge function has no EIA key set up.
 */
export async function fetchAverages(place, from) {
  const areas = areasFor(place).filter((a) => !a.startsWith('NY-'));
  const key = `gf.eia.${areas.join(',')}`;
  try {
    const hit = JSON.parse(localStorage.getItem(key));
    if (hit && Date.now() - hit.at < 12 * 3600 * 1000) return hit.data;
  } catch {
    /* ignore */
  }
  const q = new URLSearchParams({ frequency: 'weekly', 'data[0]': 'value', 'sort[0][column]': 'period', 'sort[0][direction]': 'desc', length: '200' });
  for (const a of areas) q.append('facets[duoarea][]', a);
  for (const p of Object.values(PRODUCTS)) q.append('facets[product][]', p);
  // Only the last few weeks are needed.
  const since = new Date(Date.now() - 35 * 86400 * 1000);
  q.set('start', since.toISOString().slice(0, 10));

  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    let res;
    if (from.apiKey) {
      q.set('api_key', from.apiKey);
      res = await fetch(`https://api.eia.gov/v2/petroleum/pri/gnd/data/?${q}`, { signal: ctl.signal });
      if (res.status === 403 || res.status === 401) throw new Error('the EIA API key was refused');
    } else {
      res = await fetch(`${from.proxy.url}?${q}`, { signal: ctl.signal, headers: from.proxy.headers });
      if (res.status === 503) return {}; // not set up on the server
    }
    if (!res.ok) throw new Error(`EIA answered ${res.status}`);
    const json = await res.json();
    const data = pickAverages(json.response?.data || [], areas);
    try {
      localStorage.setItem(key, JSON.stringify({ at: Date.now(), data }));
    } catch {
      /* ignore */
    }
    return data;
  } finally {
    clearTimeout(t);
  }
}

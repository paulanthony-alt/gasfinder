// sync-averages: keeps the app's area averages and estimate checks up to date,
// from free public data. pg_cron calls it every six hours (see README); it does
// nothing if it ran less than five hours ago, so calling it more often is harmless.
//
// Each run:
//   1. EIA weekly retail prices for every area the app uses: the last six
//      weeks, plus one more year of history (back to 2019) until it has it all.
//   2. NYSERDA's weekly New York regional averages, turned into 'NY-<region>'
//      series: EIA's New York State figure plus the region's usual gap
//      (the mean of its last four published weeks).
//   3. A nowcast model per area and grade (fitModel in estimate.js).
//   4. A check of station estimates against later reports (backtest).
//   5. Brand gaps from reported stations, and a check of brand-and-
//      neighbourhood estimates for unreported stations (patternBacktest).
// Each run's outcome is kept in sync_state ('averages', or 'averages_error'
// when it fails) for service_status() in supabase/schema.sql.
// Needs EIA_API_KEY (a Supabase secret); SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

import { corsHeaders, json } from '../_shared/http.js';
import { EIA_AREAS, PRODUCTS, NY_REGIONS } from '../_shared/areas.js';
import { fitModel, backtest, valueAt, periodTime, DAY, stationGaps, brandGaps, patternBacktest } from '../_shared/estimate.js';

const GRADE_OF = Object.fromEntries(Object.entries(PRODUCTS).map(([g, p]) => [p, g]));
export const OLDEST = '2019-01-01';
const MIN_GAP_MS = 5 * 3600 * 1000;
const NYSERDA = 'https://data.ny.gov/resource/nqur-w4p7.json';
const day = (t) => new Date(t).toISOString().slice(0, 10);

/** NYSERDA rows → 'NY-<region>' regular-gas series on top of EIA's New York State series. */
export function deriveNyRegions(snyPoints, nyserdaRows) {
  const rows = nyserdaRows
    .map((r) => ({ t: periodTime(r.date), state: parseFloat(r.new_york_state_average_gal), r }))
    .filter((x) => Number.isFinite(x.t) && Number.isFinite(x.state))
    .sort((a, b) => a.t - b.t);
  const out = [];
  for (const key of Object.keys(NY_REGIONS)) {
    const offsets = rows
      .map((x) => [x.t, parseFloat(x.r[`${key}_average_gal`]) - x.state])
      .filter(([, o]) => Number.isFinite(o));
    let j = 0;
    for (const [t, v] of snyPoints) {
      while (j < offsets.length && offsets[j][0] <= t) j++;
      const last = offsets.slice(Math.max(0, j - 4), j);
      if (last.length < 2 || t - last[last.length - 1][0] > 42 * DAY) continue;
      const off = last.reduce((s, [, o]) => s + o, 0) / last.length;
      out.push({ area: `NY-${key}`, grade: 'regular', period: day(t), value: Math.round((v + off) * 1000) / 1000, source: 'derived' });
    }
  }
  return out;
}

export function makeHandler(env, fetchImpl = fetch, now = () => Date.now()) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const db = async (path, init = {}) => {
    const res = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`database answered ${res.status} for ${path.split('?')[0]}`);
    return res.status === 204 || init.method === 'POST' || init.method === 'DELETE' ? null : res.json();
  };
  const upsert = async (table, conflict, rows) => {
    for (let i = 0; i < rows.length; i += 1000)
      await db(`${table}?on_conflict=${conflict}`, {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(rows.slice(i, i + 1000)),
      });
  };
  const setState = (k, at, value = null) => upsert('sync_state', 'key', [{ key: k, at: new Date(at).toISOString(), value }]);

  async function getJson(url, tries = 2) {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(45000) });
        if (res.ok) return await res.json();
        last = new Error(`${new URL(url).host} answered ${res.status}`);
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  async function fetchEia(start, end) {
    const rows = [];
    for (let offset = 0; ; offset += 5000) {
      const q = new URLSearchParams({ api_key: env.EIA_API_KEY, frequency: 'weekly', 'data[0]': 'value', start, offset: String(offset), length: '5000' });
      if (end) q.set('end', end);
      for (const a of EIA_AREAS) q.append('facets[duoarea][]', a);
      for (const p of Object.values(PRODUCTS)) q.append('facets[product][]', p);
      const j = await getJson(`https://api.eia.gov/v2/petroleum/pri/gnd/data/?${q}`);
      const data = j?.response?.data || [];
      rows.push(...data);
      if (data.length < 5000 || offset + 5000 >= +(j?.response?.total || 0)) return rows;
    }
  }
  const eiaRows = (rows) =>
    rows
      .filter((r) => GRADE_OF[r.product] && EIA_AREAS.includes(r.duoarea) && r.value != null && r.value !== '' && +r.value > 0)
      .map((r) => ({ area: r.duoarea, grade: GRADE_OF[r.product], period: String(r.period).slice(0, 10), value: +r.value, source: 'eia' }));

  return async (req) => {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!env.EIA_API_KEY) return json({ status: 'off' }, 200, cors);
    const t0 = now();
    try {
      const st = Object.fromEntries(((await db('sync_state?select=key,at,value')) || []).map((s) => [s.key, s]));
      if (st.averages && t0 - Date.parse(st.averages.at) < MIN_GAP_MS) return json({ status: 'fresh', at: st.averages.at }, 200, cors);

      // 1. EIA: recent weeks, then one more year of history if any is missing.
      const recent = eiaRows(await fetchEia(day(t0 - 42 * DAY)));
      await upsert('area_prices', 'area,grade,period', recent);
      let backfilled = 0;
      const cursor = st.eia_backfill?.value || day(t0);
      if (cursor > OLDEST) {
        const end = day(Date.parse(cursor) - DAY);
        const start = day(Math.max(Date.parse(OLDEST), Date.parse(end) - 365 * DAY));
        const older = eiaRows(await fetchEia(start, end));
        await upsert('area_prices', 'area,grade,period', older);
        await setState('eia_backfill', t0, start);
        backfilled = older.length;
      }

      // 2. Series so far, then the New York regions on top of New York State.
      const series = new Map();
      const all = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/area_series`, {
        method: 'POST',
        headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_since: OLDEST }),
        signal: AbortSignal.timeout(30000),
      });
      if (!all.ok) throw new Error(`database answered ${all.status} for area_series`);
      for (const s of await all.json()) series.set(`${s.area}|${s.grade}`, s.periods.map((p, i) => [periodTime(p), +s.vals[i]]));

      let derived = [];
      const sny = series.get('SNY|regular');
      if (sny?.length) {
        const ny = await getJson(`${NYSERDA}?$limit=5000&$order=date&$where=${encodeURIComponent("date >= '2018-06-01'")}`);
        derived = deriveNyRegions(sny, Array.isArray(ny) ? ny : []);
        await upsert('area_prices', 'area,grade,period', derived);
        const byArea = new Map();
        for (const r of derived) {
          if (!byArea.has(r.area)) byArea.set(r.area, []);
          byArea.get(r.area).push([periodTime(r.period), r.value]);
        }
        for (const [area, pts] of byArea) series.set(`${area}|regular`, pts);
      }

      // 3. Nowcast models.
      const models = [];
      for (const [k, pts] of series) {
        const m = fitModel(pts);
        if (!m) continue;
        const [area, grade] = k.split('|');
        models.push({ area, grade, ...m, updated_at: new Date(t0).toISOString() });
      }
      await upsert('area_models', 'area,grade', models);

      // 4. How close station estimates would have been.
      const reports = [];
      for (let from = 0; ; from += 1000) {
        const page = await db(
          `price_reports?select=station_id,station_name,brand,lat,lon,grade,price,created_at,area&unit=eq.gal&currency=eq.USD&area=not.is.null` +
            `&created_at=gte.${day(t0 - 180 * DAY)}&order=created_at.asc`,
          { headers: { 'Range-Unit': 'items', Range: `${from}-${from + 999}` } },
        );
        reports.push(...page);
        if (page.length < 1000) break;
      }
      // Series are looked up as 'area|grade', so one backtest covers every grade.
      const modelOf = Object.fromEntries(models.map((m) => [`${m.area}|${m.grade}`, m]));
      const areaValue = (k, t) => {
        const pts = series.get(k);
        return pts?.length ? valueAt(pts, modelOf[k] || null, t) : null;
      };
      const checked = reports.map((r) => ({
        station: r.station_id, name: r.station_name, brand: r.brand, lat: r.lat, lon: r.lon,
        grade: r.grade, price: +r.price, at: Date.parse(r.created_at), area: `${r.area}|${r.grade}`,
      }));
      const stats = backtest(checked, areaValue);
      const at = new Date(t0).toISOString();
      await upsert('estimate_stats', 'id', [{ id: 1, ...stats, updated_at: at }]);

      // 5. Brand gaps, and how close brand-and-neighbourhood estimates would have been.
      const brands = Object.entries(brandGaps(stationGaps(checked, areaValue))).map(([brand, b]) => ({ brand, ...b, updated_at: at }));
      await upsert('brand_gaps', 'brand', brands);
      await db(`brand_gaps?updated_at=lt.${encodeURIComponent(at)}`, { method: 'DELETE' });
      const pattern = patternBacktest(checked, areaValue);
      await upsert('estimate_stats', 'id', [{ id: 2, ...pattern, updated_at: at }]);

      const summary = { eia: recent.length, backfilled, derived: derived.length, models: models.length, reports: reports.length, brands: brands.length, ms: now() - t0 };
      await setState('averages', t0, JSON.stringify(summary));
      return json({ status: 'ok', ...summary, stats, pattern }, 200, cors);
    } catch (e) {
      const error = String(e?.message || e);
      // Kept for service_status(), the status page and the daily check.
      await setState('averages_error', now(), error.slice(0, 300)).catch(() => {});
      return json({ status: 'error', error }, 502, cors);
    }
  };
}

// alerts: price-drop alerts by Web Push. Free: the browsers' own push services
// deliver the messages, and the work runs in this function and the database.
//
// POST { action: 'save', subscription, device, lat, lon, place, radiusKm,
//        grade, threshold, unit, currency, area?, quiet? }
//      Turns an alert on (or changes it) for one browser, and sends an
//      "alert is on" message so the person sees it works. One alert per browser.
// POST { action: 'get', endpoint }     The browser's alert, if it has one.
// POST { action: 'delete', endpoint }  Turns it off and deletes the row.
// POST { action: 'run' }               pg_cron calls this every hour (see
//      supabase/schedule.sql); it does nothing if it ran under 9 minutes ago.
//      Each run's outcome is kept in sync_state for service_status(): 'alerts'
//      (the last run, or its error) and 'alerts_ok' (the last that finished).
//
// An alert fires when
//   * someone shares a price at or below the alert's price, for its grade,
//     within its radius (a real reported price, never an estimate), or
//   * a new weekly area average (EIA, or EIA with NYSERDA for New York regions)
//     comes out at or below it, after the one before was above.
// At most one price alert every 12 hours per alert.
//
// Secrets: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (the key pair that signs the
// app's push messages; the public half is also in js/config.js). Optional:
// VAPID_SUBJECT (default: the app's address), ALERTS_MAX (default 5000).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.

import { corsHeaders, json } from '../_shared/http.js';
import { areaName } from '../_shared/areas.js';
import { sendPush, endpointOk, keysOk } from '../_shared/webpush.js';

export const APP_URL = 'https://paulanthony-alt.github.io/gasfinder/';
export const COOLDOWN_MS = 12 * 3600 * 1000;
const RUN_GAP_MS = 9 * 60 * 1000;
const KEEP_DAYS = 180;
const MAX_PER_DEVICE = 3;
const MAX_FAILS = 5;
const GRADE = { regular: 'Regular', midgrade: 'Midgrade', premium: 'Premium', diesel: 'Diesel' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GAL_L = 3.785411784;
const KM_PER_MI = 1.609344;
const COLUMNS = 'id,endpoint,p256dh,auth,device_id,lat,lon,place,radius_km,grade,threshold,unit,currency,area,area_period,area_below,saved_at,confirmed_at,last_sent_at,fails';

export const toUnit = (v, from, to) => (from === to ? v : from === 'gal' ? v / GAL_L : v * GAL_L);

function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const money = (v, currency, digits) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
const clean = (s, max = 80) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max) : '');
const distText = (km, unit) => (unit === 'gal' ? `${(km / KM_PER_MI).toFixed(1)} mi` : `${km.toFixed(1)} km`);
const weekText = (period) => new Date(`${period}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
function agoText(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}
const surveyName = (area) => (area?.startsWith('NY-') ? 'EIA and NYSERDA weekly surveys' : 'EIA weekly survey');

/** What one alert should do on this run: the row changes, and the message to send (or null). */
export function decide(a, reports, latest, now, appUrl = APP_URL) {
  const patch = {};
  let message = null;
  const T = Number(a.threshold);
  const per = `/${a.unit}`;
  const cool = a.last_sent_at && now - Date.parse(a.last_sent_at) < COOLDOWN_MS;

  if (!cool) {
    const since = Date.parse(a.saved_at);
    let best = null;
    for (const r of reports) {
      if (r.grade !== a.grade || r.currency !== a.currency || !(Date.parse(r.created_at) > since)) continue;
      const km = haversineKm(a, r);
      if (km > Number(a.radius_km)) continue;
      const p = toUnit(Number(r.price), r.unit, a.unit);
      if (p > T + 1e-9) continue;
      if (!best || p < best.p - 1e-9 || (Math.abs(p - best.p) <= 1e-9 && km < best.km)) best = { r, p, km };
    }
    if (best) {
      const { r, p, km } = best;
      message = {
        title: `${GRADE[a.grade]} ${money(p, a.currency, 3)}${per} at ${clean(r.station_name) || 'a station'}`,
        body: `${distText(km, a.unit)} from ${a.place || 'your alert spot'}, shared by a Gasfinder user ${agoText(now - Date.parse(r.created_at))}. Your alert: ${money(T, a.currency, 2)}${per} or less.`,
        url: `${appUrl}?${new URLSearchParams({ lat: Number(r.lat).toFixed(5), lon: Number(r.lon).toFixed(5), grade: a.grade })}`,
        tag: 'gf-alert',
      };
    }
  }

  const l = a.area && a.currency === 'USD' ? latest[`${a.area}|${a.grade}`] : null;
  if (l && (!a.area_period || l.period > a.area_period)) {
    const v = toUnit(Number(l.value), 'gal', a.unit);
    const below = v <= T + 1e-9;
    patch.area_period = l.period;
    patch.area_below = below;
    if (below && a.area_below !== true && !message && !cool)
      message = {
        title: `${areaName(a.area)} average ${GRADE[a.grade].toLowerCase()}: ${money(v, 'USD', 3)}${per}`,
        body: `${surveyName(a.area)}, week of ${weekText(l.period)}: at or below your ${money(T, 'USD', 2)}${per} alert. Single stations are often above or below the average.`,
        url: appUrl,
        tag: 'gf-alert',
      };
  }
  if (message) patch.last_sent_at = new Date(now).toISOString();
  return { patch, message };
}

/** The checked alert fields from a save request, or null. */
export function parseSave(b) {
  const sub = b?.subscription;
  const lat = Number(b?.lat);
  const lon = Number(b?.lon);
  const radius = Number(b?.radiusKm);
  const threshold = Number(b?.threshold);
  const usd = b?.currency === 'USD';
  if (
    !endpointOk(sub?.endpoint) ||
    !keysOk(sub?.keys) ||
    !UUID.test(b?.device || '') ||
    !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) ||
    !(radius >= 0.5 && radius <= 40) ||
    !GRADE[b?.grade] ||
    !(threshold > 0 && threshold < 1000) ||
    !['gal', 'L'].includes(b?.unit) ||
    !/^[A-Z]{3}$/.test(b?.currency || '') ||
    (b?.area != null && !/^[A-Za-z0-9_-]{2,30}$/.test(b.area))
  )
    return null;
  return {
    endpoint: sub.endpoint,
    p256dh: sub.keys.p256dh,
    auth: sub.keys.auth,
    device_id: b.device.toLowerCase(),
    lat: Math.round(lat * 100) / 100, // about 1 km: enough to find stations nearby
    lon: Math.round(lon * 100) / 100,
    place: clean(b.place) || null,
    radius_km: Math.round(radius * 100) / 100,
    grade: b.grade,
    threshold: Math.round(threshold * 1000) / 1000,
    unit: b.unit,
    currency: b.currency,
    area: usd && b.area ? b.area : null,
  };
}

/** What the app shows about a saved alert (no push keys). */
const publicAlert = (a) => ({
  place: a.place,
  lat: a.lat,
  lon: a.lon,
  radiusKm: Number(a.radius_km),
  grade: a.grade,
  threshold: Number(a.threshold),
  unit: a.unit,
  currency: a.currency,
  area: a.area,
  savedAt: a.saved_at,
  lastSentAt: a.last_sent_at,
});

export function makeHandler(env, fetchImpl = fetch, now = () => Date.now()) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT || APP_URL };
  const appUrl = env.APP_URL || APP_URL;
  const maxAlerts = parseInt(env.ALERTS_MAX, 10) > 0 ? parseInt(env.ALERTS_MAX, 10) : 5000;

  const db = async (path, init = {}) => {
    const res = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`database answered ${res.status} for ${path.split('?')[0]}`);
    if (init.count) return parseInt((res.headers.get('content-range') || '').split('/')[1], 10) || 0;
    return res.status === 204 || init.method === 'DELETE' || init.method === 'PATCH' || (init.method === 'POST' && !init.returning) ? null : res.json();
  };
  const byEndpoint = (e) => `price_alerts?endpoint=eq.${encodeURIComponent(e)}`;
  const setState = (k, value) =>
    db('sync_state?on_conflict=key', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ key: k, at: new Date(now()).toISOString(), value }]),
    });
  const push = (a, message, opts = {}) =>
    sendPush({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, message, vapid, { fetchImpl, now: now(), topic: 'price-alert', ...opts }).catch(() => 0);

  /** Latest weekly average per area and grade, for the areas given. */
  async function latestAverages(areas) {
    if (!areas.length) return {};
    const since = new Date(now() - 60 * 86400000).toISOString().slice(0, 10);
    const rows = await db(
      `area_prices?select=area,grade,period,value&source=neq.nyserda&period=gte.${since}&area=in.(${areas.map(encodeURIComponent).join(',')})&order=period.desc&limit=5000`,
    );
    const out = {};
    for (const r of rows) out[`${r.area}|${r.grade}`] ??= r;
    return out;
  }

  async function save(b) {
    const row = parseSave(b);
    if (!row) return [{ error: 'Bad request' }, 400];
    const [existing] = await db(`${byEndpoint(row.endpoint)}&select=${COLUMNS}`);
    if (existing && now() - Date.parse(existing.saved_at) < 5000) return [{ error: 'Saved a moment ago. Try again in a few seconds.' }, 429];
    if (!existing) {
      const mine = await db(`price_alerts?device_id=eq.${row.device_id}&select=id`, { method: 'HEAD', headers: { Prefer: 'count=exact' }, count: true });
      if (mine >= MAX_PER_DEVICE) return [{ error: 'This device already has the most alerts it can have.' }, 429];
      const all = await db('price_alerts?select=id', { method: 'HEAD', headers: { Prefer: 'count=exact' }, count: true });
      if (all >= maxAlerts) return [{ error: 'Gasfinder has all the alerts it can send for now. Try again later.' }, 503];
    }
    // Start from the latest weekly average, so only a new week can fire.
    const l = row.area ? (await latestAverages([row.area]))[`${row.area}|${row.grade}`] : null;
    const areaNow = l ? { value: toUnit(Number(l.value), 'gal', row.unit), period: l.period } : null;
    const at = new Date(now()).toISOString();
    Object.assign(row, {
      saved_at: at,
      fails: 0,
      area_period: l?.period ?? null,
      area_below: areaNow ? areaNow.value <= row.threshold + 1e-9 : null,
    });
    // Same place and price as before: keep the 12-hour pause; otherwise start fresh.
    const same = existing && ['lat', 'lon', 'radius_km', 'grade', 'threshold', 'unit', 'currency'].every((k) => Number(existing[k]) === Number(row[k]) || existing[k] === row[k]);
    if (!same) row.last_sent_at = null;
    const [saved] = await db('price_alerts?on_conflict=endpoint', {
      method: 'POST',
      returning: true,
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: JSON.stringify([row]),
    });

    let pushed = null;
    const recent = existing?.confirmed_at && now() - Date.parse(existing.confirmed_at) < 60000;
    if (!b.quiet && !recent) {
      const per = `/${row.unit}`;
      const status = await push(
        saved,
        {
          title: 'Gasfinder price alert is on',
          body: `You’ll get a message when ${row.grade} near ${row.place || 'this spot'} is ${money(row.threshold, row.currency, 2)}${per} or less: a price shared within ${distText(row.radius_km, row.unit)}${row.area ? `, or a new weekly ${areaName(row.area)} average` : ''}. At most one every 12 hours.`,
          url: appUrl,
          tag: 'gf-alert-on',
        },
        { topic: 'alert-on' },
      );
      pushed = status >= 200 && status < 300;
      if (status === 404 || status === 410) {
        await db(byEndpoint(row.endpoint), { method: 'DELETE' });
        return [{ error: 'This browser’s notification address no longer works. Turn notifications off and on for this site, then try again.' }, 410];
      }
      if (pushed) await db(byEndpoint(row.endpoint), { method: 'PATCH', body: JSON.stringify({ confirmed_at: at }) });
    }
    return [{ status: 'saved', pushed, alert: publicAlert(saved), areaNow }, 200];
  }

  async function run() {
    const t0 = now();
    const [last] = await db('sync_state?key=eq.alerts&select=at,value');
    if (last && t0 - Date.parse(last.at) < RUN_GAP_MS) return [{ status: 'fresh' }, 200];
    await setState('alerts', JSON.stringify({ started: true }));

    // Old alerts nobody renewed.
    await db(`price_alerts?saved_at=lt.${new Date(t0 - KEEP_DAYS * 86400000).toISOString()}`, { method: 'DELETE' });

    // Reports since the last run, by id (ids only grow).
    const [cur] = await db('sync_state?key=eq.alerts_cursor&select=value');
    let cursor = parseInt(cur?.value, 10);
    let reports = [];
    if (Number.isFinite(cursor)) {
      reports = await db(
        `price_reports?select=id,station_name,lat,lon,grade,price,unit,currency,created_at&id=gt.${cursor}&order=id.asc&limit=5000`,
      );
      if (reports.length) cursor = reports[reports.length - 1].id;
    } else {
      const [top] = await db('price_reports?select=id&order=id.desc&limit=1');
      cursor = top?.id ?? 0;
    }

    const alerts = await db(`price_alerts?select=${COLUMNS}&order=id.asc&limit=${maxAlerts}`);
    const latest = await latestAverages([...new Set(alerts.map((a) => a.area).filter(Boolean))]);
    const counts = { alerts: alerts.length, reports: reports.length, sent: 0, failed: 0, removed: 0 };

    const work = alerts.map((a) => ({ a, ...decide(a, reports, latest, t0, appUrl) })).filter((w) => w.message || Object.keys(w.patch).length);
    for (let i = 0; i < work.length; i += 10) {
      await Promise.all(
        work.slice(i, i + 10).map(async ({ a, patch, message }) => {
          if (message) {
            const status = await push(a, message);
            if (status === 404 || status === 410 || (!(status >= 200 && status < 300) && a.fails + 1 >= MAX_FAILS)) {
              counts.removed++;
              return db(`price_alerts?id=eq.${a.id}`, { method: 'DELETE' });
            }
            if (status >= 200 && status < 300) {
              counts.sent++;
              patch.fails = 0;
            } else {
              counts.failed++;
              patch.fails = a.fails + 1;
              delete patch.last_sent_at; // try again next run
            }
          }
          return db(`price_alerts?id=eq.${a.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
        }),
      );
    }

    await db('sync_state?on_conflict=key', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify([{ key: 'alerts_cursor', at: new Date(now()).toISOString(), value: String(cursor) }]),
    });
    const summary = { ...counts, seconds: Math.round((now() - t0) / 100) / 10 };
    await setState('alerts', JSON.stringify(summary));
    await setState('alerts_ok', JSON.stringify(summary));
    return [{ status: 'ok', ...summary }, 200];
  }

  return async (req) => {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json({ error: 'Use POST' }, 405, cors);
    if (!vapid.publicKey || !vapid.privateKey) return json({ status: 'off' }, 200, cors);
    let b;
    try {
      b = await req.json();
    } catch {
      return json({ error: 'Bad JSON' }, 400, cors);
    }
    try {
      let out;
      if (b?.action === 'save') out = await save(b);
      else if (b?.action === 'get' || b?.action === 'delete') {
        if (!endpointOk(b.endpoint)) return json({ error: 'Bad request' }, 400, cors);
        if (b.action === 'delete') {
          await db(byEndpoint(b.endpoint), { method: 'DELETE' });
          out = [{ status: 'deleted' }, 200];
        } else {
          const [a] = await db(`${byEndpoint(b.endpoint)}&select=${COLUMNS}`);
          out = [{ status: a ? 'on' : 'none', alert: a ? publicAlert(a) : null }, 200];
        }
      } else if (b?.action === 'run') out = await run();
      else return json({ error: 'Unknown action' }, 400, cors);
      return json(out[0], out[1], cors);
    } catch (e) {
      console.error('alerts:', e.message);
      if (b?.action === 'run') await setState('alerts', JSON.stringify({ error: e.message.slice(0, 300) })).catch(() => {});
      return json({ error: 'Alerts are unavailable right now.' }, 502, cors);
    }
  };
}

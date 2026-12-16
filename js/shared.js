// Shared price reports through Supabase's REST API (no SDK needed).
// See supabase/schema.sql for the database side.

import { SHARED } from './config.js';
import { KM_PER_MI } from './geo.js';

const KEY_DEVICE = 'gf.device.v1';
const KEY_QUEUE = 'gf.shareQueue.v1';

export const sharedEnabled = () => !!(SHARED.url && SHARED.anonKey);

/** Anonymous random id for this browser; used only for the server's rate limits. */
export function deviceId() {
  try {
    let id = localStorage.getItem(KEY_DEVICE);
    if (!id) localStorage.setItem(KEY_DEVICE, (id = crypto.randomUUID()));
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

const base = () => SHARED.url.replace(/\/$/, '');
const authHeaders = () => ({ apikey: SHARED.anonKey, Authorization: `Bearer ${SHARED.anonKey}` });

async function call(path, body, { minimal = false, api = 'rest/v1', timeoutMs = 12000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base()}/${api}/${path}`, {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        ...authHeaders(),
        'Content-Type': 'application/json',
        ...(minimal ? { Prefer: 'return=minimal' } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = `server answered ${res.status}`;
      try {
        const j = await res.json();
        if (j.message || j.error) msg = j.message || j.error;
      } catch {
        /* ignore */
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return minimal ? null : res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Calls one of the app's edge functions (see supabase/functions). */
export const callFunction = (name, body) => call(name, body, { api: 'functions/v1', timeoutMs: 20000 });

/** Rectangle around a point, in degrees. */
export function bbox({ lat, lon }, radiusKm) {
  const dLat = radiusKm / 111.0; // slightly generous so the box always covers the radius
  const dLon = radiusKm / (111.0 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  return { min_lat: lat - dLat, max_lat: lat + dLat, min_lon: lon - dLon, max_lon: lon + dLon };
}

/**
 * Turn rows from prices_near() into
 * { stations: [{ id, name, lat, lon, prices }] } with prices keyed by grade.
 */
export function toStations(rows) {
  const byId = new Map();
  for (const r of rows) {
    let s = byId.get(r.station_id);
    if (!s) {
      s = { id: r.station_id, name: r.station_name || 'Gas station', lat: r.lat, lon: r.lon, address: '', prices: {} };
      byId.set(r.station_id, s);
    }
    s.prices[r.grade] = {
      value: +r.price,
      unit: r.unit,
      currency: r.currency,
      at: Date.parse(r.reported_at),
      source: 'shared',
      count: r.reports_24h || 1,
    };
  }
  return [...byId.values()];
}

/** Recent shared reports around a place. */
export async function fetchShared(place, radiusKm) {
  if (!sharedEnabled()) return [];
  await flushQueue();
  // A little wider than the search radius so edge stations are covered.
  const rows = await call('rpc/prices_near', bbox(place, Math.min(radiusKm * 1.1, 25 * KM_PER_MI)));
  return toStations(rows || []);
}

/**
 * Google's current prices near a place, through the google-prices edge function
 * (it holds the Google key and keeps use inside Google's free allowance).
 * Returns { status, stations }: status is 'ok', 'off' (no key set up), or
 * 'daily' / 'monthly' / 'device' when a free-allowance cap is reached.
 */
export async function fetchGooglePrices(place, radiusKm) {
  if (!sharedEnabled()) return { status: 'off', stations: [] };
  const body = { lat: place.lat, lon: place.lon, radiusKm: Math.min(radiusKm, 50), device: deviceId() };
  const r = await call('google-prices', body, { api: 'functions/v1', timeoutMs: 15000 });
  return { status: r?.status || 'error', stations: Array.isArray(r?.stations) ? r.stations : [] };
}

/** Where to read EIA averages without a key of your own: the eia edge function. */
export const eiaProxy = () => (sharedEnabled() ? { url: `${base()}/functions/v1/eia`, headers: authHeaders() } : null);

/**
 * Area series, trend models and accuracy checks for estimates (estimate_inputs
 * in schema.sql), from the app's database: { series, models, stats, synced_at }.
 */
export async function fetchEstimateInputs(areas, days = 120) {
  if (!sharedEnabled() || !areas.length) return null;
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  return call('rpc/estimate_inputs', { p_areas: areas.slice(0, 12), p_since: since });
}

/** Shared reports from the last 90 days around a place, for station estimates. */
export async function fetchStationHistory(place, radiusKm) {
  if (!sharedEnabled()) return [];
  const rows = await call('rpc/station_history', bbox(place, Math.min(radiusKm * 1.1, 25 * KM_PER_MI)));
  return (rows || []).map((r) => ({
    station: r.station_id,
    name: r.station_name,
    lat: r.lat,
    lon: r.lon,
    grade: r.grade,
    price: +r.price,
    unit: r.unit,
    currency: r.currency,
    at: Date.parse(r.reported_at),
    area: r.area,
    brand: r.brand,
  }));
}

/**
 * Share one report. Failed sends wait in a queue and retry on the next load.
 * area: the code of the area average shown for this grade (US only), so the
 * report can later be moved with that average for estimates.
 */
export async function shareReport({ station, grade, value, unit, currency, area }) {
  if (!sharedEnabled()) return 'off';
  const row = {
    station_id: station.id,
    station_name: (station.name || '').slice(0, 120),
    lat: station.lat,
    lon: station.lon,
    grade,
    price: Math.round(value * 1000) / 1000,
    unit,
    currency,
    device_id: deviceId(),
  };
  if (area) row.area = area;
  // The brand from OpenStreetMap, for brand patterns (estimates for unreported stations).
  if (station.brand) row.brand = String(station.brand).slice(0, 60);
  try {
    await call('price_reports', row, { minimal: true });
    return 'shared';
  } catch (e) {
    // The same price from this device in the last 10 minutes: it is already shared.
    if (e.status === 400 && /just reported/.test(e.message)) return 'shared';
    // 4xx means the server refused this report (rate limit, bad value): don't retry.
    if (e.status && e.status < 500) throw e;
    queue((q) => [...q.filter((r) => !(r.station_id === row.station_id && r.grade === grade)), row]);
    return 'queued';
  }
}

function queue(fn) {
  let q = [];
  try {
    q = JSON.parse(localStorage.getItem(KEY_QUEUE)) || [];
  } catch {
    /* ignore */
  }
  if (fn) {
    q = fn(q).slice(-50);
    try {
      localStorage.setItem(KEY_QUEUE, JSON.stringify(q));
    } catch {
      /* ignore */
    }
  }
  return q;
}

async function flushQueue() {
  const q = queue();
  if (!q.length) return;
  const left = [];
  for (const row of q) {
    try {
      await call('price_reports', row, { minimal: true });
    } catch (e) {
      if (!e.status || e.status >= 500) left.push(row);
    }
  }
  queue(() => left);
}

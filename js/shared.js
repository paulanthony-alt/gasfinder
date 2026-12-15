// Shared price reports through Supabase's REST API (no SDK needed).
// See supabase/schema.sql for the database side.

import { SHARED } from './config.js';
import { KM_PER_MI } from './geo.js';

const KEY_DEVICE = 'gf.device.v1';
const KEY_QUEUE = 'gf.shareQueue.v1';

export const sharedEnabled = () => !!(SHARED.url && SHARED.anonKey);

/** Anonymous random id for this browser; used only for the server's rate limit. */
function deviceId() {
  try {
    let id = localStorage.getItem(KEY_DEVICE);
    if (!id) localStorage.setItem(KEY_DEVICE, (id = crypto.randomUUID()));
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

async function call(path, body, { minimal = false } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const res = await fetch(`${SHARED.url.replace(/\/$/, '')}/rest/v1/${path}`, {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        apikey: SHARED.anonKey,
        Authorization: `Bearer ${SHARED.anonKey}`,
        'Content-Type': 'application/json',
        ...(minimal ? { Prefer: 'return=minimal' } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = `server answered ${res.status}`;
      try {
        const j = await res.json();
        if (j.message) msg = j.message;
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

/** Share one report. Failed sends wait in a queue and retry on the next load. */
export async function shareReport({ station, grade, value, unit, currency }) {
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
  try {
    await call('price_reports', row, { minimal: true });
    return 'shared';
  } catch (e) {
    // 4xx means the server refused this report (rate limit, duplicate, bad value): don't retry.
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

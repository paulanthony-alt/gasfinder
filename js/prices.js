// Fuel price providers. Each returns stations with prices in their native unit,
// which are then matched onto the OpenStreetMap stations by position.
//
// Coverage depends on where open price data exists:
//   France   – government open data, no key needed
//   Germany  – Tankerkönig (free API key, entered in Settings)
//   US       – Google Maps prices, within Google's free monthly allowance,
//              when this copy of the app is set up for it (see README)
//   Anywhere – prices people report, shared or saved on this device

import { haversineKm } from './geo.js';
import { fetchGooglePrices } from './shared.js';

const MATCH_KM = 0.12; // a provider station within 120 m is the same station

async function getJson(url, timeoutMs = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const ts = (v) => {
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : null;
};

const france = {
  id: 'fr',
  name: 'prix-carburants.gouv.fr',
  covers: (country) => country === 'fr',
  async fetch({ lat, lon }, radiusKm) {
    const where = `within_distance(geom, geom'POINT(${lon} ${lat})', ${Math.round(radiusKm)}km)`;
    const url =
      'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/' +
      'prix-des-carburants-en-france-flux-instantane-v2/records' +
      `?limit=100&where=${encodeURIComponent(where)}`;
    const data = await getJson(url);
    const p = (r, k) =>
      r[`${k}_prix`] != null
        ? { value: +r[`${k}_prix`], unit: 'L', currency: 'EUR', source: 'fr', at: ts(r[`${k}_maj`]) }
        : null;
    return (data.results || []).map((r) => ({
      id: `fr:${r.id}`,
      name: r.adresse ? `Station ${r.ville || ''}`.trim() : 'Station',
      address: [r.adresse, r.ville].filter(Boolean).join(', '),
      lat: r.geom?.lat ?? +r.latitude / 1e5,
      lon: r.geom?.lon ?? +r.longitude / 1e5,
      prices: clean({
        regular: p(r, 'e10') || p(r, 'sp95'),
        midgrade: p(r, 'sp95'),
        premium: p(r, 'sp98'),
        diesel: p(r, 'gazole'),
      }),
    }));
  },
};

const germany = {
  id: 'de',
  name: 'Tankerkönig (MTS-K)',
  covers: (country, settings) => country === 'de' && !!settings.tankerkoenigKey,
  async fetch({ lat, lon }, radiusKm, settings) {
    const rad = Math.min(25, Math.max(1, radiusKm));
    const url =
      `https://creativecommons.tankerkoenig.de/json/list.php?lat=${lat}&lng=${lon}` +
      `&rad=${rad}&sort=dist&type=all&apikey=${encodeURIComponent(settings.tankerkoenigKey)}`;
    const data = await getJson(url);
    if (!data.ok) throw new Error(data.message || 'Tankerkönig refused the request');
    const now = Date.now();
    const p = (v) => (typeof v === 'number' && v > 0 ? { value: v, unit: 'L', currency: 'EUR', source: 'de', at: now } : null);
    return (data.stations || []).map((s) => ({
      id: `de:${s.id}`,
      name: s.name || s.brand || 'Tankstelle',
      brand: s.brand || '',
      address: [[s.street, s.houseNumber].filter(Boolean).join(' '), s.place].filter(Boolean).join(', '),
      lat: s.lat,
      lon: s.lng,
      open: s.isOpen,
      prices: clean({ regular: p(s.e10), midgrade: p(s.e5), diesel: p(s.diesel) }),
    }));
  },
};

// Google's prices may only be shown on a Google map, so this runs only while
// the app shows one (opts.googleMap). Its stations only add prices to the
// OpenStreetMap stations (matchOnly): Google's own place data isn't kept.
const NOTE = {
  daily: 'Google prices are paused until tomorrow, to stay inside the free allowance.',
  device: 'You’ve used today’s Google price lookups on this device. They come back tomorrow.',
  monthly: 'Google prices are paused until next month, to stay inside the free allowance.',
};
const google = {
  id: 'google',
  name: 'Google Maps',
  covers: (country, settings, opts) => country === 'us' && !!opts.googleMap,
  async fetch(where, radiusKm) {
    const { status, stations } = await fetchGooglePrices(where, radiusKm);
    if (status === 'off') return { stations: [], silent: true };
    if (status === 'error') throw new Error('Google prices are unavailable right now');
    return { stations: stations.map((s) => ({ ...s, matchOnly: true })), note: NOTE[status] };
  },
};

export const PROVIDERS = [france, germany, google];

export const SOURCE_LABEL = {
  fr: 'Gov. open data',
  de: 'Tankerkönig',
  google: 'Google Maps',
  you: 'Your report',
  shared: 'Shared report',
  demo: 'Sample',
};

function clean(o) {
  for (const k of Object.keys(o)) if (!o[k]) delete o[k];
  return o;
}

const words = (s) => new Set(String(`${s.name || ''} ${s.brand || ''}`).toLowerCase().match(/[a-z0-9]{3,}/g) || []);
const sameName = (a, b) => {
  const wa = words(a);
  for (const w of words(b)) if (wa.has(w) && !['gas', 'station', 'fuel', 'the'].includes(w)) return true;
  return false;
};

/**
 * Attach provider prices to OSM stations: the nearest station within MATCH_KM,
 * preferring one whose name or brand matches (two stations often face each
 * other across a road). A provider station that matches no OSM station is
 * added as its own station, unless it is marked matchOnly.
 */
export function mergeStations(osm, providerStations) {
  const out = osm.map((s) => ({ ...s, prices: { ...s.prices } }));
  for (const ps of providerStations) {
    const near = out
      .map((s) => [s, haversineKm(s, ps)])
      .filter(([, d]) => d < MATCH_KM)
      .sort((a, b) => a[1] - b[1]);
    const best = (near.find(([s]) => sameName(s, ps)) || near[0])?.[0];
    if (best) {
      Object.assign(best.prices, ps.prices);
      if (!best.address && ps.address && !ps.matchOnly) best.address = ps.address;
      if (ps.open !== undefined) best.open = ps.open;
      best.aliases = [...(best.aliases || []), ps.id];
    } else if (!ps.matchOnly) {
      out.push({ brand: '', hours: '', ...ps });
    }
  }
  return out;
}

/** Overlay the user's own reports where they are newer than provider data. */
export function applyReports(stations, reports) {
  return stations.map((s) => {
    const mine = reports[s.id];
    if (!mine) return s;
    const prices = { ...s.prices };
    for (const [grade, r] of Object.entries(mine)) {
      const cur = prices[grade];
      if (!cur || !cur.at || r.at >= cur.at) prices[grade] = { ...r, source: 'you' };
    }
    return { ...s, prices };
  });
}

/**
 * Load prices from every provider that covers this country. Never throws.
 * A provider returns a list of stations, or { stations, note, silent }.
 */
export async function fetchPrices(where, radiusKm, country, settings, opts = {}) {
  const active = PROVIDERS.filter((p) => p.covers(country, settings, opts));
  const results = await Promise.allSettled(active.map((p) => p.fetch(where, radiusKm, settings)));
  const stations = [];
  const providers = [];
  const errors = [];
  const notes = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      const v = Array.isArray(r.value) ? { stations: r.value } : r.value;
      stations.push(...v.stations);
      if (v.note) notes.push(v.note);
      if (!v.silent && !v.note) providers.push(active[i].name);
    } else errors.push(`${active[i].name}: ${r.reason?.message || 'failed'}`);
  });
  return { stations, providers, errors, notes };
}

/** Whether live prices could exist for this country, for the status line. */
export function coverageFor(country, settings) {
  if (country === 'fr') return 'live';
  if (country === 'de') return settings.tankerkoenigKey ? 'live' : 'needs-key';
  return 'reports';
}

/**
 * Overlay shared community reports. Matched by station id, else by position;
 * a shared price replaces another only when it is newer.
 */
export function applyShared(stations, shared) {
  const out = stations.map((s) => ({ ...s, prices: { ...s.prices } }));
  const extra = [];
  for (const ss of shared) {
    const s = findStation(out, ss);
    if (!s) {
      extra.push({ brand: '', hours: '', ...ss });
      continue;
    }
    for (const [grade, p] of Object.entries(ss.prices)) {
      const cur = s.prices[grade];
      if (!cur || !cur.at || p.at > cur.at) s.prices[grade] = p;
    }
  }
  return [...out, ...extra];
}

/** The station a shared report belongs to: same id or alias, else the nearest within MATCH_KM. */
function findStation(list, ss) {
  let s = list.find((x) => x.id === ss.id || x.aliases?.includes(ss.id));
  if (s) return s;
  let bestKm = MATCH_KM;
  for (const x of list) {
    const d = haversineKm(x, ss);
    if (d < bestKm) [s, bestKm] = [x, d];
  }
  return s || null;
}

/**
 * Attach station estimates (from stationEstimates in averages.js) as s.est.
 * They never replace a price: the app shows an estimate only where a station
 * has no price for the grade, and ranks it after real prices.
 */
export function applyEstimates(stations, estimates) {
  const out = stations.map((s) => ({ ...s }));
  const extra = [];
  for (const e of estimates) {
    const s = findStation(out, e);
    if (s) s.est = { ...s.est, ...e.est };
    else extra.push({ id: e.id, name: e.name, lat: e.lat, lon: e.lon, brand: '', hours: '', address: '', prices: {}, est: e.est });
  }
  return [...out, ...extra];
}

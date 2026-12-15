// Fuel price providers. Each returns stations with prices in their native unit,
// which are then matched onto the OpenStreetMap stations by position.
//
// Coverage depends on where open price data exists:
//   France   – government open data, no key needed
//   Germany  – Tankerkönig (free API key, entered in Settings)
//   Anywhere – prices you report yourself, saved on this device
// Other countries (including the US) publish no free station-level price feed,
// so there the app relies on your own reports.

import { haversineKm } from './geo.js';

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

export const PROVIDERS = [france, germany];

export const SOURCE_LABEL = {
  fr: 'Gov. open data',
  de: 'Tankerkönig',
  you: 'Your report',
  shared: 'Shared report',
  demo: 'Sample',
};

function clean(o) {
  for (const k of Object.keys(o)) if (!o[k]) delete o[k];
  return o;
}

/**
 * Attach provider prices to OSM stations. A provider station that matches no
 * OSM station (within MATCH_KM) is added as its own station.
 */
export function mergeStations(osm, providerStations) {
  const out = osm.map((s) => ({ ...s, prices: { ...s.prices } }));
  for (const ps of providerStations) {
    let best = null;
    let bestKm = MATCH_KM;
    for (const s of out) {
      const d = haversineKm(s, ps);
      if (d < bestKm) {
        best = s;
        bestKm = d;
      }
    }
    if (best) {
      Object.assign(best.prices, ps.prices);
      if (!best.address && ps.address) best.address = ps.address;
      if (ps.open !== undefined) best.open = ps.open;
      best.aliases = [...(best.aliases || []), ps.id];
    } else {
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

/** Load prices from every provider that covers this country. Never throws. */
export async function fetchPrices(where, radiusKm, country, settings) {
  const active = PROVIDERS.filter((p) => p.covers(country, settings));
  const results = await Promise.allSettled(active.map((p) => p.fetch(where, radiusKm, settings)));
  const stations = [];
  const providers = [];
  const errors = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      stations.push(...r.value);
      providers.push(active[i].name);
    } else errors.push(`${active[i].name}: ${r.reason?.message || 'failed'}`);
  });
  return { stations, providers, errors };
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
    let s = out.find((x) => x.id === ss.id || x.aliases?.includes(ss.id));
    if (!s) {
      let bestKm = MATCH_KM;
      for (const x of out) {
        const d = haversineKm(x, ss);
        if (d < bestKm) [s, bestKm] = [x, d];
      }
    }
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

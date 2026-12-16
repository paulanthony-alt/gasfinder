// US weekly average retail prices from the U.S. Energy Information Administration
// (EIA open data, free API key). These are area averages, not station prices:
// the app shows them as a baseline next to station prices.

import { haversineKm } from './geo.js';

const PRODUCTS = { regular: 'EPMR', midgrade: 'EPMM', premium: 'EPMP', diesel: 'EPD2D' };

// States with their own EIA series.
const STATES = ['CA', 'CO', 'FL', 'MA', 'MN', 'NY', 'OH', 'TX', 'WA'];

// Metro areas with their own series, with a center point.
const CITIES = [
  ['Y05LA', 'Los Angeles', 34.05, -118.24],
  ['Y05SF', 'San Francisco', 37.77, -122.42],
  ['Y35NY', 'New York City', 40.71, -74.01],
  ['Y44HO', 'Houston', 29.76, -95.37],
  ['Y48SE', 'Seattle', 47.61, -122.33],
  ['YBOS', 'Boston', 42.36, -71.06],
  ['YCLE', 'Cleveland', 41.5, -81.69],
  ['YDEN', 'Denver', 39.74, -104.99],
  ['YMIA', 'Miami', 25.76, -80.19],
  ['YORD', 'Chicago', 41.88, -87.63],
];

// PADD regions (EIA's petroleum districts) by state.
const PADD = {
  R1X: 'CT ME MA NH RI VT',
  R1Y: 'DE DC MD NJ NY PA',
  R1Z: 'FL GA NC SC VA WV',
  R20: 'IL IN IA KS KY MI MN MO NE ND SD OH OK TN WI',
  R30: 'AL AR LA MS NM TX',
  R40: 'CO ID MT UT WY',
  R50: 'AK AZ CA HI NV OR WA',
};

/** EIA area codes for a place, most specific first, ending with the US average. */
export function areasFor({ lat, lon }, state) {
  const out = [];
  for (const [code, , clat, clon] of CITIES) if (haversineKm({ lat, lon }, { lat: clat, lon: clon }) < 40) out.push(code);
  if (STATES.includes(state)) out.push(`S${state}`);
  const padd = Object.keys(PADD).find((k) => PADD[k].split(' ').includes(state));
  if (padd) out.push(padd);
  out.push('NUS');
  return out;
}

/**
 * From EIA rows, pick for each grade the latest price of the most specific area.
 * Returns { [grade]: { value, area, period } }.
 */
export function pickAverages(rows, areas) {
  const out = {};
  for (const [grade, product] of Object.entries(PRODUCTS)) {
    for (const area of areas) {
      const hit = rows
        .filter((r) => r.product === product && r.duoarea === area && r.value != null && r.value !== '')
        .sort((a, b) => String(b.period).localeCompare(String(a.period)))[0];
      if (hit) {
        out[grade] = { value: +hit.value, area: cleanArea(hit['area-name'], area), period: hit.period };
        break;
      }
    }
  }
  return out;
}

function cleanArea(name, code) {
  if (code === 'NUS') return 'US';
  if (code.startsWith('R')) return { R1X: 'New England', R1Y: 'Central Atlantic', R1Z: 'Lower Atlantic', R20: 'Midwest', R30: 'Gulf Coast', R40: 'Rocky Mountain', R50: 'West Coast' }[code];
  const city = CITIES.find((c) => c[0] === code);
  if (city) return city[1];
  const n = String(name || code).replace(/^(USA|U\.S\.)\s*-?\s*/i, '').trim() || code;
  return n.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Weekly averages for a US place. Cached for 12 hours.
 * from: { apiKey } to ask EIA directly with your own key, or
 *       { proxy: { url, headers } } to go through the app's eia edge function.
 * Resolves to {} when the edge function has no EIA key set up.
 */
export async function fetchAverages(place, state, from) {
  const areas = areasFor(place, state);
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

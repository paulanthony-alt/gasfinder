// Station locations from OpenStreetMap (Overpass API) and place lookup (Nominatim).

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const NOMINATIM = 'https://nominatim.openstreetmap.org';

async function fetchJson(url, opts = {}, timeoutMs = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctl.signal });
    if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

function cacheGet(key, maxAgeMs) {
  try {
    const hit = JSON.parse(sessionStorage.getItem(key));
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.data;
  } catch {
    /* ignore */
  }
  return null;
}
function cacheSet(key, data) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), data }));
  } catch {
    /* ignore */
  }
}

function addressOf(t) {
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  const city = t['addr:city'] || t['addr:town'] || t['addr:village'] || '';
  return [street, city].filter(Boolean).join(', ');
}

/** Turn one Overpass element into a station record. */
export function stationFromOsm(el) {
  const t = el.tags || {};
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  const brand = t.brand || t.operator || '';
  return {
    id: `osm:${el.type}/${el.id}`,
    name: t.name || brand || 'Gas station',
    brand,
    lat,
    lon,
    address: addressOf(t),
    hours: t.opening_hours || '',
    diesel: t['fuel:diesel'] === 'yes' ? true : t['fuel:diesel'] === 'no' ? false : null,
    prices: {},
  };
}

/** Gas stations within radiusKm of {lat, lon}. */
export async function fetchStations({ lat, lon }, radiusKm) {
  const r = Math.round(radiusKm * 1000);
  const key = `gf.osm.${lat.toFixed(3)},${lon.toFixed(3)},${r}`;
  const cached = cacheGet(key, 30 * 60 * 1000);
  if (cached) return cached;

  const q = `[out:json][timeout:25];(node["amenity"="fuel"](around:${r},${lat},${lon});way["amenity"="fuel"](around:${r},${lat},${lon}););out center tags;`;
  let lastErr;
  for (const url of OVERPASS) {
    try {
      const data = await fetchJson(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(q),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      const stations = (data.elements || [])
        .map(stationFromOsm)
        .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
      cacheSet(key, stations);
      return stations;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`Couldn't load stations from OpenStreetMap (${lastErr?.message || 'network error'}).`);
}

/** Forward geocode a typed place: city, ZIP/postcode or address. */
export async function searchPlace(text) {
  const url = `${NOMINATIM}/search?format=jsonv2&limit=1&addressdetails=1&q=${encodeURIComponent(text)}`;
  const [hit] = await fetchJson(url, { headers: { 'Accept-Language': navigator.language } });
  if (!hit) throw new Error(`No place found for “${text}”.`);
  return {
    lat: +hit.lat,
    lon: +hit.lon,
    label: shortLabel(hit.address) || hit.display_name.split(',')[0],
    country: hit.address?.country_code || '',
    region: regionCode(hit.address),
    ...where(hit.address),
  };
}

/** Reverse geocode coordinates to a short label and a country code. */
export async function reversePlace({ lat, lon }) {
  try {
    const url = `${NOMINATIM}/reverse?format=jsonv2&zoom=14&addressdetails=1&lat=${lat}&lon=${lon}`;
    const hit = await fetchJson(url, { headers: { 'Accept-Language': navigator.language } }, 10000);
    return { label: shortLabel(hit.address) || 'your location', country: hit.address?.country_code || '', region: regionCode(hit.address), ...where(hit.address) };
  } catch {
    return { label: 'your location', country: '', region: '', county: '', towns: [] };
  }
}

/** County and town names, used to pick the right area average. */
export function where(a = {}) {
  return {
    county: a.county || '',
    towns: [...new Set([a.city, a.town, a.municipality, a.village, a.hamlet, a.suburb].filter(Boolean))],
  };
}

/** State or province code, e.g. 'OH' from 'US-OH'. */
function regionCode(a = {}) {
  return (a['ISO3166-2-lvl4'] || '').split('-')[1] || '';
}

function shortLabel(a = {}) {
  const place = a.city || a.town || a.village || a.suburb || a.hamlet || a.county || '';
  const region = (a.country_code === 'us' && regionCode(a)) || a.state || a.country || '';
  return [place, region].filter(Boolean).join(', ');
}

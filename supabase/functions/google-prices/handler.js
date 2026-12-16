// google-prices: current pump prices near a point, from Google Places API (New).
//
// Free by design. Google bills this request type (Nearby Search with fuel
// options, an "Enterprise + Atmosphere" SKU) only above 1,000 calls a month per
// billing account. Every call is counted in the database first
// (google_quota_take in supabase/schema.sql), and the function stops calling
// Google at the caps below, so usage stays inside the free allowance:
//   GOOGLE_MONTHLY_CAP       default 900 calls per calendar month (Pacific time)
//   GOOGLE_DAILY_CAP         default 30 calls per day, for everyone together
//   GOOGLE_DEVICE_DAILY_CAP  default 8 calls per day from one browser
//
// The Google key (GOOGLE_PLACES_KEY) is a Supabase secret and never reaches the
// browser. Prices are passed through, never stored: Google's terms allow
// keeping only place IDs.

import { corsHeaders, json } from '../_shared/http.js';
import { toStations } from './parse.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = 'places.id,places.displayName,places.formattedAddress,places.location,places.fuelOptions';

const num = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

export function makeHandler(env, fetchImpl = fetch) {
  const limits = {
    p_monthly: num(env.GOOGLE_MONTHLY_CAP, 900),
    p_daily: num(env.GOOGLE_DAILY_CAP, 30),
    p_device_daily: num(env.GOOGLE_DEVICE_DAILY_CAP, 8),
  };
  return async (req) => {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return json({ error: 'Use POST' }, 405, cors);
    if (!env.GOOGLE_PLACES_KEY) return json({ status: 'off', stations: [] }, 200, cors);

    let body;
    try {
      body = await req.json();
    } catch {
      return json({ error: 'Bad JSON' }, 400, cors);
    }
    const lat = Number(body?.lat);
    const lon = Number(body?.lon);
    const radiusKm = Number(body?.radiusKm);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && radiusKm > 0 && radiusKm <= 50) || !UUID.test(body?.device || ''))
      return json({ error: 'Bad request' }, 400, cors);

    // Count the call before making it, so the caps can never be overrun.
    let verdict;
    try {
      const q = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/google_quota_take`, {
        method: 'POST',
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ p_device: body.device, ...limits }),
        signal: AbortSignal.timeout(8000),
      });
      if (!q.ok) throw new Error(`quota check answered ${q.status}`);
      verdict = await q.json();
    } catch {
      return json({ status: 'error', error: 'Quota check failed', stations: [] }, 502, cors);
    }
    if (verdict !== 'ok') return json({ status: verdict, stations: [] }, 200, cors);

    try {
      const g = await fetchImpl('https://places.googleapis.com/v1/places:searchNearby', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_PLACES_KEY, 'X-Goog-FieldMask': FIELDS },
        body: JSON.stringify({
          includedTypes: ['gas_station'],
          maxResultCount: 20,
          rankPreference: 'DISTANCE',
          locationRestriction: { circle: { center: { latitude: lat, longitude: lon }, radius: Math.round(radiusKm * 1000) } },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!g.ok) return json({ status: 'error', error: `Google answered ${g.status}`, stations: [] }, 502, cors);
      const data = await g.json();
      return json({ status: 'ok', stations: toStations(data.places) }, 200, cors);
    } catch {
      return json({ status: 'error', error: 'Google did not answer', stations: [] }, 502, cors);
    }
  };
}

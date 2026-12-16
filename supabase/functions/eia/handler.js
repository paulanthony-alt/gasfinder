// eia: weekly average retail prices from the U.S. Energy Information
// Administration, with the app's own free EIA key (EIA_API_KEY, a Supabase
// secret), so nobody has to enter a key in the app. Only the gasoline/diesel
// retail price dataset can be read through it, and only the data rows are
// passed back (EIA echoes the request, key included, in its answer).

import { corsHeaders, json } from '../_shared/http.js';

const ALLOWED = /^(frequency|data\[0\]|sort\[0\]\[(column|direction)\]|length|start|end|facets\[(duoarea|product)\]\[\])$/;

export function makeHandler(env, fetchImpl = fetch) {
  return async (req) => {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'GET') return json({ error: 'Use GET' }, 405, cors);
    if (!env.EIA_API_KEY) return json({ error: 'not configured' }, 503, cors);

    const q = new URLSearchParams();
    for (const [k, v] of new URL(req.url).searchParams) if (ALLOWED.test(k) && v.length <= 40) q.append(k, v);
    if (+(q.get('length') || 0) > 500) q.set('length', '500');
    q.set('api_key', env.EIA_API_KEY);
    try {
      const r = await fetchImpl(`https://api.eia.gov/v2/petroleum/pri/gnd/data/?${q}`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return json({ error: `EIA answered ${r.status}` }, 502, cors);
      const body = await r.json();
      return json({ response: { data: body?.response?.data || [] } }, 200, { ...cors, 'Cache-Control': 'public, max-age=3600' });
    } catch {
      return json({ error: 'EIA did not answer' }, 502, cors);
    }
  };
}

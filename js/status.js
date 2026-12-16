// status.html: shows service_status() from the database (see supabase/schema.sql).

import { SHARED } from './config.js';

const $ = (s) => document.querySelector(s);

/** "3 min ago", "5 h ago", "2 days ago". */
export function ago(iso, now = Date.now()) {
  const m = Math.round((now - Date.parse(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const week = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const n = (x) => Number(x || 0).toLocaleString();

/** The rows of the status list: [label, text]. */
export function facts(s, now = Date.now()) {
  const a = s.averages || {};
  const al = s.alerts || {};
  const r = s.reports || {};
  const rows = [];
  rows.push([
    'Area averages',
    a.synced_at
      ? `Updated ${ago(a.synced_at, now)}, from free U.S. EIA and NYSERDA data (every 6 hours).${a.last_error ? ` The last try failed ${ago(a.last_error.at, now)}: ${a.last_error.message}` : ''}`
      : 'Not updated yet.',
  ]);
  rows.push(['Newest EIA week', a.latest_eia_week ? week(a.latest_eia_week) : 'None']);
  if (a.latest_ny_region_week) rows.push(['New York regions', `Week of ${week(a.latest_ny_region_week)} (EIA’s state figure plus each region’s usual NYSERDA gap)`]);
  rows.push([
    'Price alerts',
    al.scheduled
      ? `${al.last_ok_at ? `Last checked ${ago(al.last_ok_at, now)}` : 'Not run yet'} (every hour) · ${n(al.on)} alert${al.on === 1 ? '' : 's'} on${al.last_run?.error ? ` · the last run failed: ${al.last_run.error}` : ''}`
      : 'Not scheduled.',
  ]);
  rows.push(['Shared prices', `${n(r.last_24h)} in the last 24 hours · ${n(r.last_7d)} in 7 days · ${n(r.last_90d)} in 90 days`]);
  const e = s.estimates || {};
  rows.push(['Estimate checks', `Station estimates checked against ${n(e.station_checks)} later shared prices; brand and neighbourhood patterns from ${n(e.pattern_stations)} stations.`]);
  for (const j of s.cron || [])
    rows.push([
      `Background job: ${j.job.replace(/^gasfinder-/, '')}`,
      `${j.active ? 'On' : 'Off'}, schedule ${j.schedule} (UTC)${j.last_run ? ` · last started ${ago(j.last_run.at, now)}: ${j.last_run.status}` : ''}`,
    ]);
  return rows;
}

async function load() {
  try {
    if (!SHARED.url) throw new Error('This copy of Gasfinder has no database set up.');
    const res = await fetch(`${SHARED.url.replace(/\/$/, '')}/rest/v1/rpc/service_status`, {
      method: 'POST',
      headers: { apikey: SHARED.anonKey, Authorization: `Bearer ${SHARED.anonKey}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!res.ok) throw new Error(`The database answered ${res.status}.`);
    const s = await res.json();
    const problems = s.problems || [];
    const overall = $('#overall');
    overall.className = `overall ${problems.length ? 'bad' : 'good'}`;
    overall.textContent = problems.length ? `${problems.length} problem${problems.length > 1 ? 's' : ''}` : 'Everything is up to date';
    const list = $('#problems');
    list.hidden = !problems.length;
    list.replaceChildren(...problems.map((p) => Object.assign(document.createElement('li'), { textContent: p })));
    $('#facts').replaceChildren(
      ...facts(s).flatMap(([k, v]) => [Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: v })]),
    );
    $('#checked').textContent = `Checked ${new Date(s.checked_at).toLocaleString()}.`;
  } catch (e) {
    $('#overall').className = 'overall bad';
    $('#overall').textContent = `Couldn’t check: ${e.message}`;
  }
}

if (typeof document !== 'undefined' && document.querySelector('#facts')) load();

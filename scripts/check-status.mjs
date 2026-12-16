// Daily service check, run by .github/workflows/monitor.yml (and by hand:
// `node scripts/check-status.mjs`). Asks the database for service_status() with
// the app's public key and fails (exit 1) if it lists problems or can't be
// reached. GitHub emails the repository owner when a scheduled run fails.
import { appendFileSync } from 'node:fs';
import { SHARED } from '../js/config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function status() {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${SHARED.url.replace(/\/$/, '')}/rest/v1/rpc/service_status`, {
        method: 'POST',
        headers: { apikey: SHARED.anonKey, Authorization: `Bearer ${SHARED.anonKey}`, 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) return await res.json();
      last = new Error(`the database answered ${res.status}`);
    } catch (e) {
      last = e;
    }
    await sleep(10000 * (i + 1));
  }
  throw last;
}

const summary = (line) => process.env.GITHUB_STEP_SUMMARY && appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);

if (!SHARED.url || !SHARED.anonKey) {
  console.log('No database set up in js/config.js; nothing to check.');
  process.exit(0);
}
try {
  const s = await status();
  const a = s.averages || {};
  const al = s.alerts || {};
  const facts = [
    `Area averages synced: ${a.synced_at || 'never'}`,
    `Newest EIA week: ${a.latest_eia_week || 'none'}`,
    a.last_error ? `Last sync error (${a.last_error.at}): ${a.last_error.message}` : null,
    `Price alerts: ${al.scheduled ? `last finished run ${al.last_ok_at || 'never'}, ${al.on} on` : 'not scheduled'}`,
    `Shared prices: ${s.reports?.last_24h ?? '?'} in 24 h, ${s.reports?.last_7d ?? '?'} in 7 days`,
  ].filter(Boolean);
  facts.forEach((f) => console.log(f));
  summary(`### Gasfinder status\n\n${facts.map((f) => `- ${f}`).join('\n')}\n`);
  if (s.problems?.length) {
    for (const p of s.problems) console.log(`::error::${p}`);
    summary(`**Problems:**\n\n${s.problems.map((p) => `- ${p}`).join('\n')}\n\nDetails: https://paulanthony-alt.github.io/gasfinder/status.html`);
    process.exit(1);
  }
  console.log('All good.');
} catch (e) {
  console.log(`::error::Couldn't get the service status: ${e.message}`);
  process.exit(1);
}

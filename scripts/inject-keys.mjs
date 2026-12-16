// Used by the deploy workflow: writes the Google Maps browser key from the
// GOOGLE_MAPS_BROWSER_KEY environment variable (a repository secret) into the
// built copy of js/config.js. Without the variable it changes nothing, and the
// app uses its OpenStreetMap map.
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const key = (process.env.GOOGLE_MAPS_BROWSER_KEY || '').trim();
if (!key) {
  console.log('No GOOGLE_MAPS_BROWSER_KEY: keeping the OpenStreetMap map.');
  process.exit(0);
}
if (!/^[A-Za-z0-9_-]{30,60}$/.test(key)) {
  console.error('GOOGLE_MAPS_BROWSER_KEY does not look like a Google API key.');
  process.exit(1);
}
const src = readFileSync(file, 'utf8');
const out = src.replace("mapsKey: ''", `mapsKey: '${key}'`);
if (out === src) {
  console.error(`No "mapsKey: ''" placeholder in ${file}.`);
  process.exit(1);
}
writeFileSync(file, out);
console.log('Google Maps browser key added.');

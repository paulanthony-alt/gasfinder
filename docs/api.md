# Gasfinder API

Everything the Gasfinder app reads and writes goes through this API, so a future website or app can use the same data. It is free: Supabase's free plan, public data sources, and the browsers' own push services. There is no separate account or key to apply for.

- **Base URL:** `https://nlfqzrvuhbyyzefcckap.supabase.co`
- **Key:** the public *anon* key in [`js/config.js`](../js/config.js) (`SHARED.anonKey`). It is public by design: the database lets it do only what is listed below. Send it on every request in two headers:

  ```
  apikey: <anon key>
  Authorization: Bearer <anon key>
  ```

- **Formats:** JSON in and out. Times are ISO 8601 in UTC; dates are `YYYY-MM-DD`. Prices are numbers with up to 3 decimals, in the unit (`gal` or `L`) and currency (ISO 4217) given next to them.
- **Browsers:** the database endpoints (`/rest/v1/…`) answer any website. The edge functions (`/functions/v1/…`) answer browsers only from the app's own site and `localhost`. A new website must be added to the `ALLOWED_ORIGINS` secret (comma-separated origins) in Supabase.

In the examples, set the key first:

```bash
KEY=$(grep -o "anonKey: '[^']*'" js/config.js | cut -d"'" -f2)
```

## Rules for anything built on it

These come from the data sources' terms and from what the app promises its users. A new website or app must keep them too.

1. **Real prices and estimates stay apart.** A shared report is a real price someone saw. Anything computed (today's area average, station estimates) must be shown as an estimate (“≈”, “est.”, a range), must never be ranked as the cheapest, and must never be pre-filled into a price report.
2. **Nothing made up.** A station with no report and no estimate has no price. Don't fill gaps with averages presented as station prices.
3. **No Google prices.** Google's pump prices (the `google-prices` function) are not part of this API. Google's terms allow showing them only on a Google map, live, and never storing or deriving data from them. They are never in the database, in reports or in estimates.
4. **No scraping.** Every source here is open data or reported by users: OpenStreetMap (stations), U.S. EIA and NYSERDA (weekly averages), and Gasfinder users (reports).
5. **Keys stay on the server.** Only the anon key and the push public key (`PUSH.publicKey`) go in a client. The EIA key and the push private key are Supabase secrets.
6. **Credit the sources:** “Stations © OpenStreetMap contributors”, “Averages: U.S. EIA” (and “NYSERDA” for New York regions).

## Reading prices

### `prices_near`: current shared prices in a map box

The newest report for each station and grade from the last 7 days, with how many reports that station and grade got in the last 24 hours.

`POST /rest/v1/rpc/prices_near`

| Field | Type | |
| --- | --- | --- |
| `min_lat`, `max_lat`, `min_lon`, `max_lon` | number | The box. At most 2° tall and 2° wide; a bigger box returns nothing. |

Returns up to 3,000 rows: `station_id` (e.g. `osm:node/123`), `station_name`, `lat`, `lon`, `grade` (`regular`, `midgrade`, `premium`, `diesel`), `price`, `unit`, `currency`, `reported_at`, `reports_24h`.

```bash
curl -s https://nlfqzrvuhbyyzefcckap.supabase.co/rest/v1/rpc/prices_near \
  -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"min_lat":40.98,"max_lat":41.13,"min_lon":-73.64,"max_lon":-73.44}'
```

### `station_history`: reports from the last 90 days

For estimates: every report from the last 90 days in a box (same limits as above) that was compared with an area average.

`POST /rest/v1/rpc/station_history` with the same four fields. Returns up to 3,000 rows, newest first: the `prices_near` fields without `reports_24h`, plus `area` (the area average it was compared with, see [Areas](#areas)) and `brand` (from OpenStreetMap, may be null). No device ids.

## Averages and estimates

### `estimate_inputs`: everything needed for today's averages and estimates

`POST /rest/v1/rpc/estimate_inputs`

| Field | Type | |
| --- | --- | --- |
| `p_areas` | text[] | Up to 12 area codes, most local first (see [Areas](#areas)). |
| `p_since` | date | Oldest week wanted. The server never goes back more than 200 days. |

Returns one object:

| Key | What it is |
| --- | --- |
| `series` | `{ area: { grade: [[week, $/gal], …] } }`: weekly averages. EIA weeks are the Monday of the survey. `NY-<region>` series are EIA's New York State figure plus the region's usual NYSERDA gap. |
| `models` | `{ area: { grade: { betaUp, betaDown, n, maeWeekly, maeNowcast, q80 } } }`: how much of last week's change carries on, and the errors that decide whether it is used (`maeNowcast < maeWeekly`) and how wide the range is (`q80`). |
| `stats` | Accuracy check of station estimates from a station's own older reports: `n` checks, `mae`, `q80`, `bias`, `maeUnadjusted`, `buckets` by report age. |
| `pattern` | Accuracy check of brand and neighbourhood estimates: `n`, `stations`, `mae`, `q80`, `maeUnadjusted`, `params`. |
| `brands` | `{ brand: { gap, stations } }`: a brand's usual gap from the area average, in $/gal. |
| `synced_at` | When the server last refreshed all of this. |

Don't reimplement the maths: [`js/estimate.js`](../js/estimate.js), [`js/averages.js`](../js/averages.js) and [`js/areas.js`](../js/areas.js) are plain JavaScript modules with no page or DOM code, and the server runs the same files. `averagesFromInputs(inputs, areasFor(place))` gives today's averages with their likely ranges, `stationEstimates(history, inputs)` and `stationPatterns(stations, history, inputs)` give station estimates. Show station estimates only when `estimatesReady(inputs.stats)` and `patternsReady(inputs.pattern)` say so.

```bash
curl -s https://nlfqzrvuhbyyzefcckap.supabase.co/rest/v1/rpc/estimate_inputs \
  -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"p_areas":["Y35NY","SNY","R1Y","NUS"],"p_since":"2026-06-01"}'
```

### `eia`: EIA's weekly figures, straight through

A fallback when the database can't answer: EIA's own API with the server's key. Only the retail gasoline and diesel price dataset, only these query fields: `frequency`, `data[0]`, `sort[0][column]`, `sort[0][direction]`, `length` (at most 500), `start`, `end`, `facets[duoarea][]`, `facets[product][]`. Returns `{ response: { data: [...] } }` as EIA sends it. Cached for an hour.

`GET /functions/v1/eia?frequency=weekly&data[0]=value&facets[duoarea][]=Y35NY&facets[product][]=EPMR&sort[0][column]=period&sort[0][direction]=desc&length=4`

### Areas

| Code | Area |
| --- | --- |
| `Y05LA`, `Y05SF`, `Y35NY`, `Y44HO`, `Y48SE`, `YBOS`, `YCLE`, `YDEN`, `YMIA`, `YORD` | Metro areas: Los Angeles, San Francisco, New York City metro, Houston, Seattle, Boston, Cleveland, Denver, Miami, Chicago (each defined by its counties) |
| `SCA`, `SCO`, `SFL`, `SMA`, `SMN`, `SNY`, `SOH`, `STX`, `SWA` | States with their own EIA series |
| `R1X`, `R1Y`, `R1Z`, `R20`, `R30`, `R40`, `R50` | Regions (PADDs): New England, Central Atlantic, Lower Atlantic, Midwest, Gulf Coast, Rocky Mountain, West Coast |
| `NUS` | United States |
| `NY-<region>` | 16 New York State regions from NYSERDA, e.g. `NY-nassau`, `NY-white_plains`, `NY-buffalo` (all in `NY_REGIONS` in `js/areas.js`) |

`areasFor({ lat, lon, region, county, towns })` in `js/areas.js` gives the right codes for a place, most local first (`region` is the two-letter state, `county` as Nominatim names it, e.g. `Nassau County`, `towns` the town names, used in Connecticut). For Stamford, CT it gives `Y35NY`, `R1X`, `NUS`. Grades map to EIA products as regular `EPMR`, midgrade `EPMM`, premium `EPMP`, diesel `EPD2D`.

## Adding prices

`POST /rest/v1/price_reports` with header `Prefer: return=minimal`.

| Field | Type | |
| --- | --- | --- |
| `station_id` | text, 3–80 | The station's id, e.g. `osm:node/123` for OpenStreetMap |
| `station_name` | text, ≤ 120 | Optional |
| `lat`, `lon` | number | The station's position |
| `grade` | text | `regular`, `midgrade`, `premium` or `diesel` |
| `price` | number | > 0 and < 1000, up to 3 decimals |
| `unit` | text | `gal` or `L` |
| `currency` | text | ISO 4217, e.g. `USD` |
| `device_id` | uuid | A random id kept on the device; used only for the rate limit and never readable |
| `area` | text | Optional: the area average shown with this grade (US), so the report can feed estimates |
| `brand` | text, ≤ 60 | Optional: the station's brand from OpenStreetMap |

The server stamps the time (no back-dating). Answers `201` when saved. Refusals come back as `400` with a `message`: “Too many reports from this device. Try again later.” (30 an hour per device) or “This price was just reported.” (the same price for the same station and grade from the same device within 10 minutes; treat it as saved). Reports can't be read back raw, edited or deleted with the anon key.

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://nlfqzrvuhbyyzefcckap.supabase.co/rest/v1/price_reports \
  -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -H "Prefer: return=minimal" \
  -d '{"station_id":"osm:node/123","station_name":"Shell","lat":41.06,"lon":-73.53,"grade":"regular","price":3.299,"unit":"gal","currency":"USD","device_id":"0b0c1f9e-2a41-4c3e-9d8f-6a5b4c3d2e1f","area":"Y35NY","brand":"Shell"}'
```

Only send prices a person actually saw on a station's sign.

## Price alerts

Web Push notifications when gas near a place drops to a price. Delivered by the browser's own push service (Chrome and Edge through Google FCM, Firefox through Mozilla, Safari and Home Screen apps on iPhone and iPad through Apple, Edge on Windows through Microsoft), all free. Only these push services are accepted. On iPhone and iPad, Web Push works only in a site added to the Home Screen (iOS 16.4 and later). A native app would need its own push setup; this API sends Web Push only.

An alert fires when someone shares a price at or below it, for its grade, within its radius (a real report, never an estimate), or when a new weekly area average comes out at or below it after the week before was above. At most one message every 12 hours per alert. One alert per push subscription, at most 3 per device.

`POST /functions/v1/alerts` (browsers only from allowed origins, see above):

| `action` | Other fields | Answer |
| --- | --- | --- |
| `save` | `subscription` (from `PushManager.subscribe` with `applicationServerKey` = `PUSH.publicKey` from `js/config.js`, as `subscription.toJSON()`), `device` (uuid), `lat`, `lon`, `place` (≤ 80 characters, shown in messages), `radiusKm` (0.5–40), `grade`, `threshold`, `unit`, `currency`, `area` (optional, US dollars only), `quiet` (optional: no “alert is on” message) | `{ status: 'saved', pushed, alert, areaNow }`. `pushed` is whether the push service took the “alert is on” message (`null` when none was sent). `410` if the push service says the subscription is gone; `429` when saved under 5 seconds ago or the device has 3 alerts. |
| `get` | `endpoint` | `{ status: 'on' \| 'none', alert }` |
| `delete` | `endpoint` | `{ status: 'deleted' }` |

`alert` is `{ place, lat, lon, radiusKm, grade, threshold, unit, currency, area, savedAt, lastSentAt }`; push keys are never sent back. The server keeps the place rounded to about 1 km and deletes an alert when it is turned off, when the push service says it is gone, after 5 failed sends in a row, or 180 days after it was last saved (the app saves it again quietly once a month while it is used).

Messages arrive encrypted (RFC 8291) and decrypt to `{ title, body, url, tag }`. A service worker shows them; see the `push` and `notificationclick` handlers in [`sw.js`](../sw.js).

## Service status

`POST /rest/v1/rpc/service_status` with `{}`. Health facts and counts only:

| Key | What it is |
| --- | --- |
| `averages` | `synced_at`, `last_error` (only if newer than the last success), `latest_eia_week`, `latest_ny_region_week` (the newest `NY-<region>` week) |
| `alerts` | `scheduled`, `last_run_at`, `last_ok_at`, `last_run` (counts of the last run, or its error), `on` (alerts on) |
| `reports` | Shared reports in the `last_24h`, `last_7d` and `last_90d` |
| `estimates` | `station_checks`, `pattern_stations` |
| `cron` | The scheduled jobs, with when each last started |
| `problems` | Plain-language problems; empty when all is well |

[`status.html`](https://paulanthony-alt.github.io/gasfinder/status.html) shows it, and [`.github/workflows/monitor.yml`](../.github/workflows/monitor.yml) checks it every day; a failed check emails the repository owner.

```bash
curl -s https://nlfqzrvuhbyyzefcckap.supabase.co/rest/v1/rpc/service_status \
  -H "apikey: $KEY" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{}'
```

## Limits and changes

- Everything runs on Supabase's free plan. Keep clients light: one `prices_near` and one `estimate_inputs` per search is what the app does, and `station_history` only once estimates are switched on.
- Stations come from OpenStreetMap's Overpass API and places from Nominatim, not from this API. Both are free with fair-use rules: identify your app and don't send bulk requests.
- There is no version number. Fields are added, not removed or renamed; anything that would break a client is announced in the repository first. The database side is in [`supabase/schema.sql`](../supabase/schema.sql) and the functions in [`supabase/functions/`](../supabase/functions/).

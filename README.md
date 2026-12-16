# Gasfinder

Find the cheapest gas stations near you and see roughly how far away each one is.

- **Your location**: share it from the browser, or type a city, ZIP or address.
- **Every station nearby** comes from OpenStreetMap, shown on a map and in a list.
- **Ranked by price**: Regular, Mid, Premium or Diesel. Sort by *Cheapest*, *Nearest* or *Best value*. Best value adds the fuel you burn driving there and back.
- **How far**: straight-line distance, compass direction, and an estimated drive time (see below). Each station has a one-tap **Directions** link.
- **Savings**: how far the cheapest price is below the area average, and what that saves on a typical fill-up.
- **Price trend** (US): the area's weekly average over the last 6 months, with today's estimate and how much it moved in the last 4 weeks. Hover or use the arrow keys to read each week, or open it as a table.
- **Price alerts**: a notification on your phone or computer when gas near you drops to your price. See [Price alerts](#price-alerts-web-push).
- **Your own prices**: tap *Add price* to save the price you see at a station. It ranks with the rest and is stamped with the time you entered it.
- **Share**: the share button in the top bar sends the app's link; *Share* on a station sends its price and a link that opens the app at that station. Links show a preview picture in chat apps.
- Works on phones; installable as a home-screen app (PWA).

## Where prices come from

Station-level fuel prices are published as free open data in only a few countries:

| Area | Source | Setup |
| --- | --- | --- |
| France | prix-carburants (government open data) | none |
| Germany | Tankerkönig / MTS-K | free API key, paste it in Settings |
| US | station prices from Google Maps, inside Google's free monthly allowance | one-time setup, see [Google prices](#google-prices-free-tier) |
| US | your area's average price, estimated for today from the weekly surveys of the U.S. Energy Information Administration (EIA) and, in New York State, NYSERDA | a free EIA key on the server, see [Estimates](#estimates) |
| Everywhere, incl. the US | prices people report in the app | none |

The US has no free, open station-price feed (the big price apps keep theirs private). Google Maps shows US pump prices, and its Places API gives them to apps, billed per request but free up to a monthly allowance. Once set up, the app asks Google for the stations around each search and keeps the number of requests inside that allowance (see below), so it costs nothing. When the allowance for the day or month is used up, or Google has no price for a station, the app falls back to shared reports and the area average.

The area average is a baseline: the summary shows what a fill-up costs at the average, and each price is marked as so many cents below or above it. See [Estimates](#estimates) for where it comes from.

Reports are saved in your browser. Once shared prices are set up (below), they are also shared with everyone using your copy of the app.

## Shared prices (Supabase)

With shared prices on, a price anyone reports shows up for everyone nearby, marked “Shared report” with its age and how many reports that station got today. The newest report wins, so a wrong price is fixed by reporting the right one. Reports older than 7 days are not shown. Until it is set up, the app works as before and reports stay on each device.

One-time setup, about 5 minutes, free tier:

1. Create a free account and a new project at [supabase.com](https://supabase.com).
2. In the project, open **SQL Editor**, paste all of [`supabase/schema.sql`](supabase/schema.sql) and press **Run**.
3. Open **Project Settings → API** and copy the **Project URL** and the **anon public** key.
4. Paste both into [`js/config.js`](js/config.js) and publish the app again.

The anon key is meant to be public. The database lets it do only two things: add a report (checked, and limited to 30 an hour per device) and read recent reports inside a small map area. Nobody can edit or delete reports, or read the anonymous device ids. A report contains the station, its position, the grade, the price and the time, nothing about the person. Each person can turn sharing off in Settings.

**Adding prices quickly.** One form takes every grade on the sign; leave the others blank. Type the digits as shown: `3499` means $3.499 (also for other currencies priced in single units, such as €1.859). A price someone already shared can be confirmed with one tap (“Still $3.399?”); Google's prices and estimates never can. The app offers the form by itself when your location puts you within 150 m of a station, and when you come back to the app a few minutes after asking directions to one (for 3 hours). On a phone with the app installed, long-press its icon for **Add a price**: it finds you and opens the form for the station you're at. Before saving, a price more than 30% from the area average, outside $1.50–$9 a gallon, or a mid or premium below regular is pointed out once (“Save anyway” saves it).

Reports that fail to send because of a network problem are kept and sent the next time the app loads stations. To delete old rows, see the end of `schema.sql`.

## Google prices (free tier)

Two Google keys and one EIA key, all free, set up once. The keys never go in the code: the server keys are Supabase secrets and the browser key is a GitHub repository secret that the deploy workflow writes into the published copy.

1. **Google Cloud**: create a project at [console.cloud.google.com](https://console.cloud.google.com) and link a billing account (Google requires a card on file even for free use). Enable **Places API (New)** and **Maps JavaScript API**.
2. **Server key**: create an API key, restrict it to *Places API (New)* only. In Supabase, **Edge Functions → Secrets**, add it as `GOOGLE_PLACES_KEY`.
3. **Browser key**: create a second API key, restrict it to *Maps JavaScript API* and to the websites `https://paulanthony-alt.github.io/*` and `http://localhost:8080/*`. In GitHub, **Settings → Secrets and variables → Actions**, add it as `GOOGLE_MAPS_BROWSER_KEY`, then re-run the **Deploy to GitHub Pages** workflow.
4. **Caps in Google Cloud**: on the **Quotas** page set *Maps JavaScript API map loads per day* to 300, and *Places API (New) SearchNearby requests per minute* to 10. Add a budget of $1 with email alerts under **Billing → Budgets & alerts**.
5. **EIA key**: register at [eia.gov/opendata](https://www.eia.gov/opendata/register.php) (free, by email). In Supabase **Edge Functions → Secrets**, add it as `EIA_API_KEY`.

The edge functions are in `supabase/functions/` (`google-prices` and `eia`); the database counter they use is at the end of `schema.sql`.

**Why it stays free.** Google charges for each request type only above a monthly free allowance per billing account: 1,000 a month for a Nearby Search that includes fuel prices, 10,000 map loads a month for the Maps JavaScript API. Google can't cap the Places API per day, so the `google-prices` function counts every request in the database before making it and stops at 900 a month, 30 a day for everyone together, and 8 a day per browser (change with the `GOOGLE_MONTHLY_CAP`, `GOOGLE_DAILY_CAP` and `GOOGLE_DEVICE_DAILY_CAP` secrets). The map is capped by Google's own daily quota (step 4). One search costs one request and returns up to 20 stations. Switching grade or sort doesn't ask again.

**Google's rules.** Google's prices may only be shown on a Google map, so the map switches to Google Maps when the browser key is set, and Google is only asked while it is shown. If Google refuses the key, the app goes back to the OpenStreetMap map without Google prices. Prices are shown, never stored: they aren't cached, copied into price reports, or included in shared text (a shared station link opens the app, which shows them). Google's prices only fill in stations that OpenStreetMap already has, matched by position and brand.

**Try it without location**: press *Try with sample data*, or open `/#demo`. Sample stations and prices are made up and labelled as such.

## Estimates

Everything here is free public data plus the prices people share; nothing comes from Google's prices (Google's terms don't allow storing them or deriving data from them), and nothing is scraped. An estimate is always marked as one (“≈”, “est.”, a dashed sign and a likely range), is never pre-filled into a price report or put in shared text, and is never ranked as the cheapest: real prices always come first.

**Area average for today (on now).** EIA surveys stations every Monday and publishes the averages a day later. The app picks the most local series by county: 10 metro areas (the New York City one covers northern and central New Jersey, New York City, Long Island, Westchester, Rockland, Orange and Putnam, and Fairfield County, CT except Shelton), 9 states, then the region (PADD), then the US. In New York State it goes a step further with NYSERDA's weekly regional prices on data.ny.gov (16 regions such as Long Island, Westchester or Buffalo): the region's usual gap from the state average, added to EIA's state figure. Retail prices take a while to pass on a wholesale change, falls more slowly than rises, so part of last week's change carries on into this week. The app learns how much from each area's history since 2019 and uses it only where that beat the plain weekly number over the last two years (for regular it did in most areas, by about 1¢ a gallon in New York; it didn't in Chicago, Cleveland, Ohio, Miami, Florida or the Midwest as a whole, where prices move in sharp cycles, so there the weekly number is used as is). The likely range covers 80% of past errors for the days since the survey.

**Station estimates (switch on by themselves once accurate).** A shared price stays useful after the 7 days it is shown for: the station's price moved with its area's average since then. So a station with only older reports (up to 90 days) gets an estimate: each report moved by the area's change since it was made, newer reports weighing more. Before any of that is shown, the method is checked against every later shared price: the app turns station estimates on only after 20 such checks, with 80% of them within 15¢. The range shown is what covered 80% of the checks for reports of that age. Until then the summary says how many checks there are so far.

**Stations nobody has reported (switch on by themselves once accurate).** A station sits a fairly steady amount above or below its area average, and its brand and neighbourhood explain part of that. From every shared report the app learns each reported station's usual gap, each brand's gap (the brand is taken from OpenStreetMap and sent with each report; a brand backed by few stations is pulled towards zero), and what is left of nearby stations' gaps, weighted by distance. A station with no reports then gets today's area average plus its brand's and neighbourhood's gap, e.g. “Estimate: 9¢ below the area average, from 6 reported Mobil stations and 3 reported stations nearby”. Stations with neither another reported station of their brand nor one nearby get nothing. No brand or area numbers are written into the code: all of them come from reports. To check it, every reported station is predicted from the other stations only, exactly the situation of an unreported one; the app switches these estimates on only with at least 20 such stations and 40 checks, 80% of them within 20¢, and a smaller error than the plain area average. The range shown is what covered 80% of those checks. An estimate from a station's own reports always takes precedence.

**How it runs, free.** The `sync-averages` edge function downloads EIA and NYSERDA figures, learns the trend models and brand gaps, runs the accuracy checks, and stores the results in the database (tables `area_prices`, `area_models`, `brand_gaps`, `estimate_stats`). The database runs it every 6 hours with `pg_cron` ([`supabase/schedule.sql`](supabase/schedule.sql)); it does real work at most once every 5 hours. The app reads one small summary per search (`estimate_inputs`), and nearby report history only once either kind of station estimate is on. If the database can't answer, the app falls back to EIA's plain weekly numbers through the `eia` function, or with your own EIA key from Settings.

Setup, once: add the free EIA key as the `EIA_API_KEY` secret (step 5 above), deploy the `sync-averages` function, run it once by hand (each run also fills one more year of history, so run it about 8 times for the full history back to 2019), then run `schedule.sql` in the SQL editor.

## Price alerts (Web Push)

Under the trend chart, **Price alert** asks for a price and sends a notification when either happens near the place you're looking at:

- someone shares a price at or below it, for your grade, within your search radius (a real report, never an estimate), or
- a new weekly area average comes out at or below it (after the week before was above).

At most one alert every 12 hours, plus one “alert is on” message when you save it. One alert per browser; change or turn it off from the same button. On iPhone and iPad, alerts work only from the Home Screen app (Share → Add to Home Screen, iOS 16.4 or later); the dialog says so.

**Free.** Messages go through the browsers' own push services (Google for Chrome, Mozilla for Firefox, Apple for Safari, Microsoft for Edge on Windows) at no cost. The `alerts` edge function checks for new prices every hour, started by `pg_cron` ([`supabase/schedule.sql`](supabase/schedule.sql)). It encrypts each message for the one browser that should read it (RFC 8291) and signs it with the app's own key pair (VAPID), using nothing but the built-in WebCrypto: no third-party push service and no account.

**What is stored.** The browser's push address and keys, the place rounded to about 1 km, the grade, the price and the radius, in the `price_alerts` table, which only the function can read. Turning the alert off deletes the row. So do the push service saying the address is gone, 5 failed sends in a row, or 180 days without a save (the app saves it again quietly once a month while you use it).

Setup, once: run `node scripts/vapid-keys.mjs`, put the public key in `js/config.js` (`PUSH.publicKey`) and both keys in Supabase as the Edge Function secrets `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, deploy the `alerts` function, and run `schedule.sql`. With no public key in `config.js`, alerts are hidden.

## Monitoring

[`status.html`](https://paulanthony-alt.github.io/gasfinder/status.html) (linked in Settings) shows whether the area averages are up to date, the newest EIA week, when price alerts last ran, and how many prices were shared lately. It reads `service_status()` in the database, which lists any problems in plain words: averages not synced for 13 hours, an EIA week more than 11 days old, or alerts not finishing a run for 3 hours. Failed runs of `sync-averages` and `alerts` are recorded with their error.

Every day at 13:23 UTC the **Daily service check** workflow ([`.github/workflows/monitor.yml`](.github/workflows/monitor.yml)) runs `scripts/check-status.mjs`, which fails when there are problems. GitHub emails the repository owner about failed scheduled runs. GitHub pauses scheduled workflows after 60 days without commits; turn it back on from the **Actions** tab if that happens. Run the same check by hand with `node scripts/check-status.mjs`.

## API

Everything the app reads and writes is documented in [`docs/api.md`](docs/api.md), for a future website or app: shared prices, report history, averages and estimates, adding prices, price alerts and service status, with the limits and the rules that come with the data (estimates labelled as such, no Google prices, no scraping).

## How the distance is estimated

1. Straight-line (great-circle) distance from you to the station.
2. Road distance ≈ straight line × 1.3, a typical detour factor for street grids.
3. Drive time from that road distance at an average speed that rises with distance: 28 km/h (17 mph) for short city hops, 40 km/h (25 mph) for medium, 60 km/h (37 mph) beyond 12 km.

These are approximations shown with “≈”. The Directions link gives the exact route.

## Run it

It is a static site with no build step. Geolocation needs `https://` or `localhost`.

```bash
npm start
```

Then open http://localhost:8080. Any static server works too, e.g. `python3 -m http.server 8080`.

It is published with GitHub Pages at https://paulanthony-alt.github.io/gasfinder/ . The workflow in `.github/workflows/pages.yml` runs the tests and deploys on every push. One-time setup: in the repository's **Settings → Pages**, set **Source** to **GitHub Actions**. Any other static host (Netlify, Cloudflare Pages) works too.

## Tests

```bash
npm test
```

Unit tests cover the distance maths, unit conversion, trip cost, station parsing, price merging, area averages, shared reports, price entry and typo checks, the area mapping by county, the trend models, station estimates, brand and neighbourhood patterns and their accuracy checks, the trend chart's scales, Web Push encryption (against the worked example in RFC 8291) and signing, the alert rules, the status page, and the `sync-averages` and `alerts` functions (with the network and database mocked).

## Files

| Path | What it does |
| --- | --- |
| `index.html`, `css/styles.css` | Layout and look |
| `js/app.js` | State, rendering, dialogs |
| `js/mapview.js` | The map: Google Maps with a browser key, otherwise Leaflet + OpenStreetMap |
| `js/geo.js` | Distance, direction, drive time, units |
| `js/stations.js` | OpenStreetMap stations (Overpass) and place search (Nominatim) |
| `js/prices.js` | Price providers, matching prices to stations, your reports |
| `js/averages.js` | US area averages for today and station estimates, from the database or EIA |
| `js/areas.js` | Which EIA and NYSERDA areas a place is in, by state and county |
| `js/estimate.js` | Trend models, today's averages, station estimates, brand and neighbourhood patterns, and their accuracy checks (shared with the edge functions) |
| `js/shared.js`, `js/config.js` | Shared price reports, Google prices and averages through Supabase, and their settings |
| `supabase/schema.sql` | Database: shared reports, the Google request counter, area prices, trend models, accuracy checks, price alerts and `service_status()` |
| `supabase/schedule.sql` | Runs `sync-averages` every 6 hours and `alerts` every hour with `pg_cron` |
| `supabase/functions/` | Edge functions: `google-prices` (Google Places, capped at the free allowance), `eia` (averages with the server's EIA key), `sync-averages` (EIA and NYSERDA figures, models and checks) and `alerts` (price alerts by Web Push; `_shared/webpush.js` does the encryption and signing) |
| `scripts/inject-keys.mjs` | Deploy step: writes the Google Maps browser key from the repository secret |
| `js/entry.js` | Reading typed prices (3499 → 3.499) and spotting likely typos |
| `js/trend.js` | The trend chart's scales and summary |
| `js/alerts.js` | Price alerts in the browser: permission, push subscription, save and remove |
| `status.html`, `js/status.js` | The service status page |
| `docs/api.md` | The API, for other websites and apps |
| `scripts/check-status.mjs`, `.github/workflows/monitor.yml` | The daily service check |
| `scripts/vapid-keys.mjs` | Makes the key pair for price alerts |
| `js/store.js` | Settings and reports in localStorage |
| `js/demo.js` | Sample data |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline shell, alert notifications, install and home-screen icons |
| `og.png` | Link preview picture for chats and social apps |

Map data © OpenStreetMap contributors. With Google set up: map and station prices © Google.

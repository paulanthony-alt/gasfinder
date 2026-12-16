# Gasfinder

Find the cheapest gas stations near you and see roughly how far away each one is.

- **Your location**: share it from the browser, or type a city, ZIP or address.
- **Every station nearby** comes from OpenStreetMap, shown on a map and in a list.
- **Ranked by price**: Regular, Mid, Premium or Diesel. Sort by *Cheapest*, *Nearest* or *Best value*. Best value adds the fuel you burn driving there and back.
- **How far**: straight-line distance, compass direction, and an estimated drive time (see below). Each station has a one-tap **Directions** link.
- **Savings**: how far the cheapest price is below the area average, and what that saves on a typical fill-up.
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
| US | your state's or metro area's weekly average, from the U.S. Energy Information Administration (EIA) | a free EIA key on the server (same section), or your own in Settings |
| Everywhere, incl. the US | prices people report in the app | none |

The US has no free, open station-price feed (the big price apps keep theirs private). Google Maps shows US pump prices, and its Places API gives them to apps, billed per request but free up to a monthly allowance. Once set up, the app asks Google for the stations around each search and keeps the number of requests inside that allowance (see below), so it costs nothing. When the allowance for the day or month is used up, or Google has no price for a station, the app falls back to shared reports and the area average.

The weekly area average is a baseline: the summary shows what a fill-up costs at the average, and each price is marked as so many cents below or above it. EIA uses the most specific series it has: 10 metro areas (e.g. Chicago, Houston, Los Angeles), 9 states (CA, CO, FL, MA, MN, NY, OH, TX, WA), then the regional (PADD) average, then the US average.

Reports are saved in your browser. Once shared prices are set up (below), they are also shared with everyone using your copy of the app.

## Shared prices (Supabase)

With shared prices on, a price anyone reports shows up for everyone nearby, marked “Shared report” with its age and how many reports that station got today. The newest report wins, so a wrong price is fixed by reporting the right one. Reports older than 7 days are not shown. Until it is set up, the app works as before and reports stay on each device.

One-time setup, about 5 minutes, free tier:

1. Create a free account and a new project at [supabase.com](https://supabase.com).
2. In the project, open **SQL Editor**, paste all of [`supabase/schema.sql`](supabase/schema.sql) and press **Run**.
3. Open **Project Settings → API** and copy the **Project URL** and the **anon public** key.
4. Paste both into [`js/config.js`](js/config.js) and publish the app again.

The anon key is meant to be public. The database lets it do only two things: add a report (checked, and limited to 30 an hour per device) and read recent reports inside a small map area. Nobody can edit or delete reports, or read the anonymous device ids. A report contains the station, its position, the grade, the price and the time, nothing about the person. Each person can turn sharing off in Settings.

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

Unit tests cover the distance maths, unit conversion, trip cost, station parsing, price merging, area averages and shared reports.

## Files

| Path | What it does |
| --- | --- |
| `index.html`, `css/styles.css` | Layout and look |
| `js/app.js` | State, rendering, dialogs |
| `js/mapview.js` | The map: Google Maps with a browser key, otherwise Leaflet + OpenStreetMap |
| `js/geo.js` | Distance, direction, drive time, units |
| `js/stations.js` | OpenStreetMap stations (Overpass) and place search (Nominatim) |
| `js/prices.js` | Price providers, matching prices to stations, your reports |
| `js/averages.js` | US weekly area averages (EIA) |
| `js/shared.js`, `js/config.js` | Shared price reports, Google prices and averages through Supabase, and their settings |
| `supabase/schema.sql` | Database: shared reports, and the Google request counter |
| `supabase/functions/` | Edge functions: `google-prices` (Google Places, capped at the free allowance) and `eia` (averages with the server's EIA key) |
| `scripts/inject-keys.mjs` | Deploy step: writes the Google Maps browser key from the repository secret |
| `js/store.js` | Settings and reports in localStorage |
| `js/demo.js` | Sample data |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline shell, install and home-screen icons |
| `og.png` | Link preview picture for chats and social apps |

Map data © OpenStreetMap contributors. With Google set up: map and station prices © Google.

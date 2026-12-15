# Gasfinder

Find the cheapest gas stations near you and see roughly how far away each one is.

- **Your location**: share it from the browser, or type a city, ZIP or address.
- **Every station nearby** comes from OpenStreetMap, shown on a map and in a list.
- **Ranked by price**: Regular, Mid, Premium or Diesel. Sort by *Cheapest*, *Nearest* or *Best value*. Best value adds the fuel you burn driving there and back.
- **How far**: straight-line distance, compass direction, and an estimated drive time (see below). Each station has a one-tap **Directions** link.
- **Savings**: how far the cheapest price is below the area average, and what that saves on a typical fill-up.
- **Your own prices**: tap *Add price* to save the price you see at a station. It ranks with the rest and is stamped with the time you entered it.
- Works on phones; installable as a home-screen app (PWA).

## Where prices come from

Station-level fuel prices are published as free open data in only a few countries:

| Area | Source | Setup |
| --- | --- | --- |
| France | prix-carburants (government open data) | none |
| Germany | Tankerkönig / MTS-K | free API key, paste it in Settings |
| US | your state's or metro area's weekly average, from the U.S. Energy Information Administration (EIA) | free API key, paste it in Settings |
| Everywhere, incl. the US | prices you report in the app | none |

The US has no free public station-price feed (the big price apps keep theirs private), so in the US the app shows every station with distance and drive time, and ranks by the prices you add. With an EIA key ([register here](https://www.eia.gov/opendata/register.php)) it also shows the weekly average for your area, used as a baseline: the summary shows what a fill-up costs at the average, and each price you add is marked as so many cents below or above it. EIA uses the most specific series it has: 10 metro areas (e.g. Chicago, Houston, Los Angeles), 9 states (CA, CO, FL, MA, MN, NY, OH, TX, WA), then the regional (PADD) average, then the US average.

Reports are saved in your browser only. Sharing them between users would need a small backend, which is the natural next step.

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

To put it online, publish the folder on any static host (GitHub Pages, Netlify, Cloudflare Pages).

## Tests

```bash
npm test
```

Unit tests cover the distance maths, unit conversion, trip cost, station parsing, price merging and report handling.

## Files

| Path | What it does |
| --- | --- |
| `index.html`, `css/styles.css` | Layout and look |
| `js/app.js` | State, rendering, map, dialogs |
| `js/geo.js` | Distance, direction, drive time, units |
| `js/stations.js` | OpenStreetMap stations (Overpass) and place search (Nominatim) |
| `js/prices.js` | Price providers, matching prices to stations, your reports |
| `js/averages.js` | US weekly area averages (EIA) |
| `js/store.js` | Settings and reports in localStorage |
| `js/demo.js` | Sample data |
| `sw.js`, `manifest.webmanifest` | Offline shell and install |

Map data © OpenStreetMap contributors.

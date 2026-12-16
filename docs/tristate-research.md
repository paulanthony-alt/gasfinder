# Tri-state gas price system: research and proposal

Scope: Connecticut, New York and New Jersey. Research date: December 16, 2026.
Status: **proposal, awaiting approval. Nothing here has been implemented.**

How claims are marked:
- ✅ **Verified**: confirmed from the provider's own documentation or official pages found during research.
- ⚠️ **Partly verified**: comes from secondary reporting, or the official page was found but not read in full.
- ❓ **Unverified**: not confirmed. Must be checked with the vendor before relying on it.

Some official pages (GasBuddy's terms, Google's developer docs, EIA's tables, the state open-data portals) could not be opened directly from the research environment. Their content was confirmed through search results that quote them. Where that wasn't enough, the claim is marked ⚠️ or ❓.

---

## 1. Bottom line

1. **There is no free, authorized source of station-level gas prices for CT, NY or NJ.** None of the three states publishes per-station prices. GasBuddy and AAA have no public API, and their terms restrict reuse.
2. **Authorized station-level prices exist only through paid licenses.** OPIS (owned by Dow Jones) covers about 150,000 US stations and is the data behind AAA and, per press reports, Google Maps. The other commercial options are Barchart, HERE and TomTom, which are enterprise-gated. Google Places API is pay-per-call and resells OPIS-backed prices, but its terms forbid storing them.
3. **Free, authorized sources cover averages and station locations, not station prices:**
   - EIA: weekly averages for New York State, the New York City metro area, New England (PADD 1A) and the Central Atlantic (PADD 1B).
   - NYSERDA: weekly averages for New York regions.
   - Station locations: OpenStreetMap plus each state's underground-storage-tank registry.
4. **Recommended approach:** build the system on the free, authorized sources plus verified crowdsourced reports, which the current Gasfinder app already collects. Design it so a licensed commercial feed can be added later without a rewrite. Get quotes from OPIS and the others now, and decide on a feed once the core is working.

---

## 2. Source-by-source findings

### AAA Gas Prices (gasprices.aaa.com)
- ✅ Publishes daily state and metro averages for regular, midgrade, premium and diesel. The data is updated daily around 3 a.m. ET by OPIS.
- ✅ Its terms say commercial use of protected content is "strictly prohibited", and the footer carries an OPIS/AAA copyright.
- ❓ No public API found. Third-party scrapers exist; using them would bypass AAA's terms, so they are **excluded**.
- **Use:** none directly. AAA's numbers reach us indirectly through NYSERDA (see below).

### GasBuddy (owned by PDI Technologies since 2021)
- ✅ Has crowdsourced station-level prices, but no public API. Third-party sources say so explicitly.
- ⚠️ Licensed access exists only through PDI, for example to university researchers under PDI's data-use policies. No commercial feed with published terms was found.
- ⚠️ Its terms of service live at gasbuddy.com/Disclaimer/USA (updated June 22, 2026), but I couldn't read them. Many vendors sell GasBuddy scrapers; using them would be unauthorized, so they are **excluded**.
- **Use:** none, unless PDI offers a license. It's worth one inquiry.

### U.S. Energy Information Administration (EIA)
- ✅ Free API (v2) with a free key. The retail price route is `petroleum/pri/gnd`.
- ✅ Weekly survey of about 1,000 outlets every Monday, published Monday evening or Tuesday. Data for selected areas goes back to the 1990s/2000s. EIA changed its method on May 14, 2018, so earlier figures aren't directly comparable.
- ✅ Covers the U.S., PADD regions, nine states and ten cities:
  - **New York State** is one of the nine states.
  - **There is no Connecticut or New Jersey state series.** CT falls in PADD 1A (New England); NY and NJ fall in PADD 1B (Central Atlantic).
  - The **New York City** series samples a multi-state metro area. It includes Bronx and Kings counties in NY; Bergen, Essex, Hudson and Hunterdon counties in NJ; and Fairfield County, CT (except Shelton) plus part of Litchfield County. ⚠️ The full county list wasn't visible; it's at eia.gov/petroleum/gasdiesel/gas_nyc_counties.php.
- ✅ Rate limits: no published hard limit. EIA's FAQ says staying under about 9,000 requests an hour and 5 a second avoids throttling. That is far more than this system needs.
- **Use:** official weekly baselines and long-term history. Gasfinder already uses it.

### Official state datasets
- **New York.** ✅ data.ny.gov dataset `nqur-w4p7`, "Gasoline Retail Prices Weekly Average by Region: Beginning January 2017". Weekly, covering NY State and 16 metro regions, with CSV and JSON downloads through the Socrata API. ⚠️ Sources differ on whether it is built from AAA's Daily Fuel Gauge or from EIA, and NYSERDA's page cites EIA. Each region still has to be mapped to counties.
- **Connecticut.** ✅ No state gasoline price series. CT DEEP surveys only heating oil and propane, and CT DOT posts a weekly diesel average for contract adjustments. ✅ The station-location side is available: data.ct.gov underground-storage-tank datasets `utni-rddb` (facility and tank details, updated weekly) and `ddp2-c9uu` (active facilities).
- **New Jersey.** ✅ No station-level or weekly state gasoline series. The Treasury contract fuel page appears stale (latest entry seen: 2022). ✅ Locations: NJDEP "Underground Storage Tanks in New Jersey" on NJ's ArcGIS open-data portal, updated nightly per its catalog record. ⚠️ The direct download URL wasn't confirmed.
- **New York locations.** ✅ data.ny.gov `pteg-c78n`, "Bulk Storage Facilities in New York State" (DEC petroleum bulk storage), with CSV export. ⚠️ It includes non-retail tanks, and it isn't confirmed whether a retail filter is possible.

### Google Maps Platform (Places API, New)
- ✅ The `fuelOptions` field returns, for each fuel type a station sells, the price, the fuel type (e.g. `REGULAR_UNLEADED`, `MIDGRADE`, `PREMIUM`, `DIESEL`, `E85`) and `updateTime`.
- ✅ Billing: fuel data is in the "Enterprise + Atmosphere" tier. Place Details at that tier lists at **$25 per 1,000 calls** in the first tier, falling to $2.28 at the highest volume. Enterprise SKUs get 1,000 free calls a month. ❓ The Nearby Search price at that tier wasn't confirmed.
- ✅ **Storage:** the Places policies forbid caching or storing Places content. Only place IDs may be kept. So Google prices can be **shown live, but not stored for history**, which rules Google out as the main source for trend tracking.
- ⚠️ In the US the prices come from OPIS, per press reports and Google's own advice to report wrong prices to OPIS. Google publishes no freshness guarantee.
- ❓ No cash-versus-credit distinction is documented.

### Other mapping and commercial providers
- **OPIS.** ✅ Tracks prices and margins for about 150,000 US stations. Offers custom retail feeds (daily, weekly, monthly), raw data, a free trial or demo, and data through the ICE API. ❓ Prices, redistribution rights (public display) and history-storage rights are not published; a quote is required. Phone 888-301-2645.
- **Barchart OnDemand `getFuelPrices`.** ✅ Queries by ZIP plus distance, county, state or FIPS code, and returns JSON or CSV. ⚠️ Subscription-gated; the fields returned depend on the license. ❓ Not confirmed that it returns station-level retail prices. Needs a sample response from sales.
- **HERE Fuel Prices API (v3).** ✅ REST API that searches stations by radius and fuel type, with modeled prices filling gaps. ✅ Not enabled for every customer; fuel fields come back empty without entitlement. ❓ US coverage and pricing not confirmed.
- **TomTom Fuel Prices API.** ✅ Data refreshes every 10 minutes, but it's restricted to automotive applications and is not in the free or pay-as-you-grow plans; you have to contact sales. ❓ US coverage not confirmed.
- **Marketplace "gas price APIs"** (Apify, Zyla, CollectAPI and the like). ✅ Most are scrapers of GasBuddy or AAA, or resell EIA's averages. **Excluded:** the scrapers break the source sites' terms, and the EIA resales add nothing over EIA's free API.

### Independent and open databases
- **OpenStreetMap (Overpass API).** ✅ Free station locations, names, brands and addresses, under the ODbL license (attribution required). ✅ The public Overpass servers limit use by server resources; fine for nightly bulk pulls of three states. No prices.
- **NREL Alternative Fuels Data Center.** ⚠️ Free API for alternative-fuel stations (E85, biodiesel, EV). No gasoline prices.
- **Waze.** ⚠️ Crowdsourced prices, but no public API. Not usable.
- **Gasfinder's own reports.** ✅ Already running: Supabase table, rate-limited, latest report per station and grade. This becomes the crowdsourced layer.

---

## 3. Comparison table

| Source | Station-level prices | Regional averages | History | Update speed | API | Cost | Coverage in CT/NY/NJ | Restrictions |
|---|---|---|---|---|---|---|---|---|
| AAA | ❓ not public | ✅ state and metro | ❌ none public | Daily | ❌ no public API | — | All three states | ✅ Commercial use prohibited; don't scrape |
| GasBuddy | ✅ crowdsourced | Partial | Researchers only via PDI | Near real time | ❌ none | Licensing unknown | All three states | ⚠️ Terms restrict; don't scrape |
| EIA | ❌ | ✅ NY State, NYC metro, PADD 1A/1B | ✅ years back | Weekly (Mondays) | ✅ free key | Free | NY state; CT and NJ only via region or NYC metro | Attribution; soft rate limit |
| NYSERDA / data.ny.gov | ❌ | ✅ NY State and 16 regions | ✅ since 2017 | Weekly | ✅ Socrata | Free | NY only | Open data |
| CT and NJ state datasets | ❌ (locations only) | ❌ | — | Weekly (CT) / nightly (NJ) | ✅ CT Socrata; NJ ArcGIS | Free | CT, NJ locations | Includes non-retail tanks |
| NY DEC bulk storage registry | ❌ (locations only) | ❌ | — | Nightly (DEC search) | ✅ CSV | Free | NY locations | Includes non-retail tanks |
| Google Places fuelOptions | ✅ (OPIS-backed) | ❌ | ❌ storing not allowed | "Updated regularly" | ✅ | $25/1,000 calls (Details, first tier); 1,000 free a month | US ✅ | ✅ No caching except place IDs; attribution |
| OPIS | ✅ ~150k stations | ✅ down to ZIP | ✅ | Daily feeds or better | ✅ (also via ICE) | ❓ quote | All three states | ❓ license terms |
| Barchart getFuelPrices | ❓ | ❓ | ❓ | ❓ | ✅ | ❓ subscription | ZIP/county/state queries | License-dependent fields |
| HERE Fuel Prices | ✅ (where entitled) | ❌ | ❓ | ❓ | ✅ | ❓ entitlement | ❓ US | Entitlement needed |
| TomTom Fuel Prices | ✅ | ❌ | ❓ | Every 10 min | ✅ | ❓ sales | ❓ US | Automotive use only |
| OpenStreetMap | ❌ (locations, brands) | ❌ | — | Continuous edits | ✅ Overpass | Free | Good; completeness varies | ODbL attribution |
| Gasfinder reports | ✅ crowdsourced | Computable | ✅ ours to keep | Real time | ✅ already live | Supabase plan | Wherever users report | Our own rules |

---

## 4. Three possible architectures

All three share the same core:
- **Storage:** Postgres with the PostGIS extension, on the Supabase project already in use.
- **Ingestion:** one adapter per source, run on a schedule. Each adapter turns its source's data into a common format.
- **Station records:** one canonical record per station, with duplicates merged.
- **Price history:** every price stored as a separate, timestamped observation, never overwritten.
- **Output:** a query and export layer that the website and a future mobile app call.
- **Credentials:** kept in environment secrets (Supabase secrets, GitHub Actions secrets).

### A. Open data plus community reports
- **Station registry:** OpenStreetMap, cross-checked against the CT, NJ and NY tank registries, duplicates merged.
- **Prices:** Gasfinder's crowdsourced reports, with cash/credit, confidence scores and freshness labels. Weekly official averages from EIA and NYSERDA for context and checks.
- **Scheduling:** Supabase scheduled jobs or GitHub Actions (nightly station refresh; weekly averages).
- **Cost:** about $0 on Supabase's free plan, or **$25 a month** for Supabase Pro, recommended for reliability.
- **Pros:** fully authorized; history is ours to keep and export; cheapest to run; the station-registry work is reused by B and C.
- **Cons:** station prices only exist where people report them, and the system starts with few reports. Coverage depends on how many people use the app.

### B. Licensed commercial feed
- **Prices:** a daily or more frequent station-price feed from OPIS (or Barchart, HERE or TomTom if they qualify), loaded into the same database.
- **Everything else:** the same as A. Community reports become a freshness and verification layer on top.
- **Cost:** ❓ quote only, likely enterprise pricing. Plus Supabase Pro, and probably extra storage. Daily prices for about 9,000 stations × 4 grades come to roughly 13 million rows a year, about 1–2 GB. The 9,000 station count is my estimate, not a verified figure.
- **Pros:** near-complete coverage, prices from card transactions, no waiting for users.
- **Cons:** cost. The license may limit public display, history storage or exports, and you're tied to one vendor. Every feature has to be checked against the contract.

### C. Google Places fuel prices on demand
- **How it works:** when someone looks at an area, the backend asks Google Places for nearby stations' `fuelOptions` and shows the prices live, keeping only Google's place IDs. Community reports and official averages are stored as in A.
- **Cost:** pay per call. $25 per 1,000 Place Details calls in the first tier, after 1,000 free a month. The Nearby Search price is unverified. Cost grows with traffic.
- **Pros:** OPIS-quality prices with no contract, and live within a day.
- **Cons:** **storing Google prices is forbidden**, so no history, trends, exports or tri-state "cheapest" rankings from Google data. Ranking across three states would mean constantly querying everything, which is expensive and still couldn't be kept. Display rules apply, and costs are unpredictable.

---

## 5. Recommendation

**Build architecture A now, designed so B can be added later.**

1. A is the only option that is authorized, nearly free and lets us keep history and exports with no legal risk. It also builds what B and C need anyway: the station registry, duplicate merging, the history schema, the query and export layer, and the data-quality rules.
2. Request quotes and sample data from OPIS (first choice; it's the source behind AAA and Google), plus Barchart and HERE, while Phase 1 is being built. Decide at the Phase 2 checkpoint: license a feed only if its terms allow public display and storing history, and the price fits.
3. Treat C as an optional extra for station detail pages if you want live prices before signing a license. Showing them live with attribution and not storing them stays within Google's rules.
4. Move to Supabase Pro ($25 a month) when the system goes into production. The free plan pauses projects after a week of low activity, and scheduled jobs and history need its reliability and space.

---

## 6. Expected limitations

- **No free station-level prices.** Until a license is signed, station prices exist only where users report them. Most stations will show "no recent price" at first, especially outside Fairfield County and New York City, and the system will show that honestly rather than estimate.
- **Official averages are coarse and weekly.** EIA has no CT or NJ state figure. Its NYC metro series spans the NY, NJ and CT counties around the city, and the PADD regions are multi-state. NYSERDA covers NY only. County-level averages for CT and NJ can only come from our own data or a license.
- **Cash versus credit.** NJ rules make the price on the pump the credit price, with any cash discount shown on a separate sign. CT also requires cash-discount signs at the pump. No verified source reports cash prices separately, so only our users' reports can capture them, and the posted price should be treated as the credit price.
- **Crowdsourced accuracy:** typos, old reports and possible abuse. These are handled with checks (reasonable price ranges, sanity checks against the area average, agreement between independent reports, age limits). They reduce bad data but can't eliminate it.
- **Station registry quality.** OpenStreetMap misses some stations and keeps some that have closed. The state tank registries include non-retail sites (fleets, towns, utilities). Merging the two catches most but not all problems; some manual fixes will remain.
- **Licensing uncertainty.** Commercial feed terms are unknown until quotes arrive. They may restrict public display, how long history can be kept, or exports.
- **Operations.** Scheduled jobs on GitHub Actions in a public repo stop after 60 days without commits, so scheduling should live in Supabase, or a check should alert when jobs stop. The public Overpass servers have no uptime guarantee, so the last good station list is kept as a fallback.

---

## 7. Data quality rules (proposed; adjustable)

| Label | Rule |
|---|---|
| **Verified** | Licensed feed price under 24 h old, **or** at least 2 independent reports within 3 h agreeing within 5¢ |
| **Recent** | One report under 24 h old that passes the sanity checks |
| **Stale** | 24–72 h old. Shown greyed out and not used for "cheapest" rankings |
| **Expired** | Over 72 h old. Hidden from current views, kept in history |
| **Suspect** | Outside $1.50–$10.00 a gallon, or more than 25% from the current area average. Kept but not shown until confirmed |

Every observation stores its source, observed time, collected time, payment type (cash, credit or unknown), grade, price, confidence and the original record, so prices can always be traced back.

---

## 8. Phased roadmap

**Phase 0: decisions (this week)**
- Approve the architecture and the data-quality rules.
- You: register a free EIA key, and contact OPIS (and optionally Barchart and HERE) for quotes and trial data. I can draft the request emails.

**Phase 1: foundation (about 1–2 weeks of work)**
- PostGIS schema: stations, links to each source, price observations, area averages, ingestion runs.
- Geography tables for all CT, NY and NJ counties, towns and ZIP codes (U.S. Census boundaries) for search by ZIP, town, county or state.
- Station registry import: OpenStreetMap for all three states, cross-checked against the CT, NY and NJ tank registries, duplicates merged by distance, brand, name and address.
- Ingestion framework: retries with backoff, per-source rate limits, response caching, run logs, alerts on failure.
- Weekly EIA and NYSERDA averages with full history.
- JSON and CSV export of stations, prices and averages.

**Phase 2: prices and features (about 1–2 weeks)**
- Move Gasfinder's reports onto the new station records. Add cash/credit, confidence scores and the freshness labels from section 7.
- Queries:
  - cheapest within a radius
  - search by ZIP, town, county or state
  - filter by fuel type and brand
  - compare towns or states
  - regional averages, both our own and official
  - price history per station and per area
  - cheapest across the tri-state area
- Update the Gasfinder app to use them, starting with Fairfield County and New York City.
- **Checkpoint:** review the commercial quotes and decide on Phase 3.

**Phase 3: licensed feed (only if approved)**
- Adapter for the chosen vendor; compliance flags controlling where its data may be shown, stored and exported; backfill history if the license allows.

**Phase 4: analytics and hardening**
- Trend charts, price-drop alerts, data-quality dashboard, uptime checks.
- A documented public API for a future website or mobile app.

---

## 9. Sources

- AAA: [about the data and OPIS](https://gasprices.aaa.com/about/), [state averages](https://gasprices.aaa.com/state-gas-price-averages/)
- GasBuddy / PDI: [PDI acquires GasBuddy](https://www.cspdailynews.com:443/technologyservices/pdi-acquires-gasbuddy), [Chicago Booth Kilts Center research data](https://www.chicagobooth.edu/research/kilts/research-data/gasbuddy), [GasBuddy help center (terms references)](https://help.gasbuddy.com/hc/en-us/articles/25320109343767)
- EIA: [Gasoline and Diesel Fuel Update](https://www.eia.gov/petroleum/gasdiesel/), [NYC counties](https://www.eia.gov/petroleum/gasdiesel/gas_nyc_counties.php), [city geographies](https://www.eia.gov/petroleum/gasdiesel/gas_geographies.php), [methodology](https://www.eia.gov/petroleum/gasdiesel/gas_methodology.php), [definitions](https://www.eia.gov/dnav/pet/TblDefs/pet_pri_gnd_tbldef2.asp), [API FAQ (rate limits)](https://www.eia.gov/opendata/faqs.php), [API terms](https://www.eia.gov/opendata/terms-of-service.php)
- New York: [NYSERDA weekly gasoline prices](https://www.nyserda.ny.gov/Energy-Prices/Motor-Gasoline/Weekly-Average-Motor-Gasoline-Prices), [data.ny.gov weekly by region (catalog)](https://catalog.data.gov/dataset/gasoline-retail-prices-weekly-average-by-region-beginning-january-2017), [Bulk Storage Facilities (catalog)](https://catalog.data.gov/dataset/bulk-storage-facilities-in-new-york-state)
- Connecticut: [DEEP energy price and supply information](https://portal.ct.gov/deep/energy/energy-price-and-supply-information), [UST facility and tank details (catalog)](https://catalog.data.gov/dataset/underground-storage-tanks-usts-facility-and-tank-details), [UST active facilities (catalog)](https://catalog.data.gov/dataset/underground-storage-tanks-usts-active-facilities), [cash-discount sign regulation § 16a-15a-2](https://d1tvxue8o4w0fl.cloudfront.net/regulation/connecticut-administrative-code/title-16a-planning-and-energy-policy/posting-of-signs-at-gasoline-service-stations/section-16a-15a-2-posting-of-cash-payment-and-credit-card-prices)
- New Jersey: [NJDEP USTs (catalog)](https://geo.btaa.org/catalog/aafebce1ecb3468c923d75511c7aefea), [N.J.A.C. 18:19-2.7 cash/credit pricing](https://regulations.justia.com/states/new-jersey/title-18/chapter-19/subchapter-2/section-18-19-2-7), [Treasury contract fuel summary](https://www.nj.gov/cgi-bin/treas/purchase/fuelsummary.pl)
- Google: [Places API overview](https://developers.google.com/maps/documentation/places/web-service/op-overview), [Place data fields](https://developers.google.com/maps/documentation/places/web-service/data-fields), [FuelOptions (.NET reference)](https://googleapis.dev/dotnet/Google.Maps.Places.V1/latest/api/Google.Maps.Places.V1.FuelOptions.html), [FuelPrice](https://googleapis.dev/dotnet/Google.Maps.Places.V1/latest/api/Google.Maps.Places.V1.FuelOptions.Types.FuelPrice.html), [pricing](https://developers.google.com/maps/billing-and-pricing/pricing), [Places policies](https://developers.google.com/maps/documentation/places/web-service/policies), [service terms](https://cloud.google.com/maps-platform/terms/maps-service-terms), [how Google Maps gets gas prices (SlashGear)](https://www.slashgear.com/2256008/how-google-maps-knows-gas-prices-accuracy/)
- Commercial: [OPIS retail fuel prices](https://www.opis.com/product/pricing/retail-fuel-prices/), [OPIS custom retail prices and margins](https://www.opis.com/product/pricing/retail/customized-retail-fuel-prices-margins/), [OPIS via ICE](https://developer.ice.com/fixed-income-data-services/catalog/opis-oil-price-information-service), [Barchart getFuelPrices](https://www.barchart.com/ondemand/api/getFuelPrices), [HERE Fuel Prices API](https://docs.here.com/fuel-prices/docs), [HERE entitlement note](https://docs.here.com/here-kb/docs/fuel-prices-feature-not-available-in-here-sdk-how-to-enable), [TomTom Fuel Prices API](https://developer.tomtom.com/fuel-prices-api/documentation/product-information/introduction), [TomTom FAQ](https://developer.tomtom.com/fuel-prices-api/documentation/product-information/faq)
- Open data and infrastructure: [Overpass API](https://wiki.openstreetmap.org/wiki/Overpass_API), [Supabase pricing](https://supabase.com/pricing), [Supabase free-project pausing](https://supabase.com/kb/faqs/platform/free-project-pausing), [GitHub: scheduled workflows disabled after 60 days](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows)

import {
  haversineKm, compass, estimateDrive, formatDistance, formatMinutes,
  convertPrice, tripCost, timeAgo, KM_PER_MI,
} from './geo.js';
import {
  GRADES, SORTS, loadSettings, saveSettings, loadReports, saveReport, clearReport, localeUnits,
} from './store.js';
import { fetchStations, searchPlace, reversePlace } from './stations.js';
import { fetchPrices, mergeStations, applyReports, applyShared, applyEstimates, coverageFor, SOURCE_LABEL } from './prices.js';
import { fetchShared, shareReport, sharedEnabled, eiaProxy, fetchEstimateInputs, fetchStationHistory } from './shared.js';
import { DEMO_PLACE, demoStations, DEMO_AVERAGES } from './demo.js';
import { fetchAverages, areasFor, averagesFromInputs, areaValueFn, stationEstimates, stationPatterns, points as areaPoints } from './averages.js';
import { trendGeometry, trendSummary } from './trend.js';
import { alertsEnabled, pushSupport, savedAlert, saveAlert, removeAlert, checkAlert } from './alerts.js';
import { estimatesReady, patternsReady, READY } from './estimate.js';
import { parsePrice, checkPrices } from './entry.js';
import { GOOGLE } from './config.js';
import { loadGoogleMaps, leafletView, googleView } from './mapview.js';

{
  const $ = (s) => document.querySelector(s);
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const EURO = ['at', 'be', 'cy', 'de', 'ee', 'es', 'fi', 'fr', 'gr', 'hr', 'ie', 'it', 'lt', 'lu', 'lv', 'mt', 'nl', 'pt', 'si', 'sk'];
  const CURRENCY = { us: 'USD', ca: 'CAD', gb: 'GBP', au: 'AUD', nz: 'NZD', mx: 'MXN', ch: 'CHF', se: 'SEK', no: 'NOK', dk: 'DKK', pl: 'PLN', cz: 'CZK', in: 'INR', jp: 'JPY', za: 'ZAR', br: 'BRL' };

  const state = {
    settings: loadSettings(),
    reports: loadReports(),
    place: null, // { lat, lon, label, country }
    stations: [], // merged raw stations
    rows: [], // derived + sorted for display
    demo: false,
    loading: false,
    selected: null,
    providers: [],
    averages: {}, // area averages, $/gal, by grade (brought up to today when the database has them)
    inputs: null, // area series, models and accuracy checks from the database (estimate_inputs)
    sharedOn: false, // shared reports loaded for this place
  };
  const sharing = () => sharedEnabled() && !state.demo && state.settings.share !== false;

  // ---------- units & formatting ----------
  const units = () => {
    const u = state.settings.units;
    if (u !== 'auto') return u;
    if (state.place?.country) return state.place.country === 'us' ? 'us' : 'metric';
    return localeUnits();
  };
  const volUnit = () => (units() === 'us' ? 'gal' : 'L');
  const currencyFor = (country) =>
    CURRENCY[country] || (EURO.includes(country) ? 'EUR' : units() === 'us' ? 'USD' : 'EUR');

  const fmtCache = {};
  const nf = (currency, digits) =>
    (fmtCache[currency + digits] ??= new Intl.NumberFormat(undefined, {
      style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits,
    }));
  const money = (v, currency, digits = 2) => nf(currency, digits).format(v);

  /** Split a unit price into parts for the price-sign look: $ 3.19 9 */
  function priceParts(v, currency) {
    const parts = nf(currency, 3).formatToParts(v);
    const sym = parts.find((p) => p.type === 'currency')?.value || '';
    const symFirst = parts.findIndex((p) => p.type === 'currency') < parts.findIndex((p) => p.type === 'integer');
    const num = parts.filter((p) => !['currency', 'literal'].includes(p.type)).map((p) => p.value).join('');
    return { sym, symFirst, main: num.slice(0, -1), tenth: num.slice(-1) };
  }

  /**
   * The area average for the current grade, in the display unit. today: it was
   * brought up to today from the last weekly survey (with a likely range).
   */
  function areaAvg() {
    const a = state.averages[state.settings.grade];
    if (!a) return null;
    const c = (v) => (v == null ? null : convertPrice(v, 'gal', volUnit()));
    const week = new Date(`${a.period}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const src = state.demo ? 'sample' : a.code?.startsWith('NY-') ? 'EIA and NYSERDA' : 'EIA';
    return {
      ...a, value: c(a.value), weekly: c(a.weekly ?? a.value), low: c(a.low), high: c(a.high),
      currency: 'USD', week, src, today: a.low != null && a.high != null,
    };
  }

  /** "estimated for today from EIA's survey of Dec 14" or "EIA, week of Dec 14". */
  const avgWhen = (aa) => (aa.today ? `estimated for today from ${aa.src} surveys up to ${aa.week}` : `${aa.src}, week of ${aa.week}`);

  /** How much the area average moved since time t, in $/gal; null when unknown. */
  function areaMoveSince(t, grade = state.settings.grade) {
    const code = state.averages[grade]?.code;
    if (!state.inputs || !code || !state.inputs.series?.[code]) return null;
    const f = areaValueFn(state.inputs, grade);
    const then = f(code, t);
    const now = f(code, Date.now());
    return then == null || now == null ? null : now - then;
  }

  /** "Estimate: 6¢ below the area average, from 4 reported Mobil stations and 3 reported stations nearby · likely …" */
  function patternText(r) {
    const e = r.est;
    const why = [];
    if (e.brandStations) why.push(`${e.brandStations} reported ${r.s.brand || r.s.name} station${e.brandStations > 1 ? 's' : ''}`);
    if (e.near) why.push(`${e.near} reported station${e.near > 1 ? 's' : ''} nearby`);
    const off = e.offset;
    const amt = volUnit() === 'gal' ? `${Math.round(Math.abs(off) * 100)}¢` : money(Math.abs(convertPrice(off, 'gal', volUnit())), 'USD', 2);
    const rel = Math.abs(off) < 0.005 ? 'about the area average' : `${amt} ${off < 0 ? 'below' : 'above'} the area average`;
    return `Estimate: ${rel}${why.length ? `, from ${why.join(' and ')}` : ''} · likely ${range(e.low, e.high, e.currency)}`;
  }

  /** "$3.41–$3.57" */
  const range = (lo, hi, currency) => `${money(lo, currency, 2)}–${money(hi, currency, 2)}`;

  /** "12¢ below" / "5¢ above" / "at"; d = price - average. */
  function diffText(d, currency) {
    const abs = Math.abs(d);
    if (abs < 0.005) return 'right at';
    const amt = currency === 'USD' && volUnit() === 'gal' ? `${Math.round(abs * 100)}¢` : money(abs, currency, 2);
    return `${amt} ${d < 0 ? 'below' : 'above'}`;
  }

  /**
   * A station nobody has reported: today's area average plus its brand's and
   * neighbourhood's usual gap, with the range that covered 80% of the checks.
   */
  function patternEstimate(s, grade) {
    const a = state.averages[grade];
    const q = state.inputs?.pattern?.q80;
    if (!s.pattern || !a || q == null || !patternsReady(state.inputs.pattern)) return null;
    if (!s.pattern.brandStations && !s.pattern.near) return null; // nothing to go on but the average itself
    const value = a.value + s.pattern.offset;
    return { kind: 'pattern', value, low: value - q, high: value + q, ...s.pattern };
  }

  // ---------- derived rows ----------
  function derive() {
    const { grade, sort } = state.settings;
    const here = state.place;
    const vu = volUnit();
    const fill = units() === 'us' ? state.settings.fillUs : state.settings.fillMetric;
    const kmPerUnit = units() === 'us' ? state.settings.mpg * KM_PER_MI : 100 / state.settings.l100;

    let rows = applyReports(state.stations, state.reports)
      .filter((s) => !(grade === 'diesel' && s.diesel === false))
      .map((s) => {
        const km = haversineKm(here, s);
        const drive = estimateDrive(km);
        const p = s.prices[grade];
        const price = p ? convertPrice(p.value, p.unit, vu) : null;
        // An estimate only where there is no price; it is never used as one.
        const e = price == null ? s.est?.[grade] || patternEstimate(s, grade) : null;
        const c = (v) => (v == null ? null : convertPrice(v, 'gal', vu));
        const est = e ? { ...e, value: c(e.value), low: c(e.low), high: c(e.high), currency: 'USD' } : null;
        const cost = price != null || est ? tripCost({ price: price ?? est.value, fill, roadKm: drive.roadKm, kmPerUnit }) : null;
        return { s, km, drive, dir: compass(here, s), p, price, est, currency: p?.currency || est?.currency, cost };
      })
      .filter((r) => r.km <= state.settings.radiusKm * 1.05);

    const priced = rows.filter((r) => r.price != null);
    const estimated = rows.filter((r) => r.est);
    const unpriced = rows.filter((r) => r.price == null && !r.est).sort((a, b) => a.km - b.km);
    const by = {
      price: (a, b) => (a.price ?? a.est.value) - (b.price ?? b.est.value) || a.km - b.km,
      distance: (a, b) => a.km - b.km,
      value: (a, b) => a.cost.total - b.cost.total,
    }[sort];
    // Real prices first, then estimates, then stations with neither.
    rows = sort === 'distance' ? [...rows].sort(by) : [...priced.sort(by), ...estimated.sort(by), ...unpriced];

    const cheapest = priced.length ? priced.reduce((m, r) => (r.price < m.price ? r : m)) : null;
    const avg = priced.length ? priced.reduce((t, r) => t + r.price, 0) / priced.length : null;
    const bestValue = priced.length ? priced.reduce((m, r) => (r.cost.total < m.cost.total ? r : m)) : null;
    const nearest = rows.length ? rows.reduce((m, r) => (r.km < m.km ? r : m)) : null;
    state.rows = rows;
    state.stats = { cheapest, avg, bestValue, nearest, priced: priced.length, estimated: estimated.length, fill };
  }

  // ---------- rendering ----------
  function renderControls() {
    const seg = (items, cur, name) =>
      items
        .map(
          (i) =>
            `<button type="button" role="radio" data-${name}="${i.id}" aria-checked="${i.id === cur}">${esc(i.label)}</button>`,
        )
        .join('');
    $('#grades').innerHTML = seg(GRADES, state.settings.grade, 'grade');
    $('#sorts').innerHTML = seg(SORTS, state.settings.sort, 'sort');

    const opts = units() === 'us' ? [2, 5, 10, 15, 25].map((m) => [m * KM_PER_MI, `${m} mi`]) : [3, 5, 10, 15, 25, 40].map((k) => [k, `${k} km`]);
    const cur = opts.reduce((m, o) => (Math.abs(o[0] - state.settings.radiusKm) < Math.abs(m[0] - state.settings.radiusKm) ? o : m));
    state.settings.radiusKm = cur[0]; // snap to an option, so the label matches the filter
    $('#radius').innerHTML = opts
      .map(([km, label]) => `<option value="${km}" ${km === cur[0] ? 'selected' : ''}>Within ${label}</option>`)
      .join('');
  }

  function priceSign(r, size = '') {
    if (r.price == null && r.est) return estSign(r.est, size);
    if (r.price == null) return `<div class="sign empty ${size}"><span class="na">No price</span></div>`;
    const { sym, symFirst, main, tenth } = priceParts(r.price, r.currency);
    return `<div class="sign ${size}" aria-label="${esc(money(r.price, r.currency, 3))} per ${volUnit() === 'gal' ? 'gallon' : 'litre'}">
      ${symFirst ? `<span class="cur">${esc(sym)}</span>` : ''}<span class="num">${esc(main)}</span><sup>${esc(tenth)}</sup>${symFirst ? '' : `<span class="cur after">${esc(sym)}</span>`}
      <span class="per">/${volUnit()}</span></div>`;
  }

  // ---------- quick reporting prompts ----------
  const KEY_TRIP = 'gf.trip.v1'; // the station you last asked directions to
  const nudgeOff = new Set(); // prompts closed this session

  /** The station you are at: located by GPS within 150 m of it. */
  function atStation() {
    const pl = state.place;
    if (!pl?.gps || state.demo || !(pl.gps.accuracy <= 150) || !state.rows.length) return null;
    const near = state.rows.reduce((m, r) => (r.km < m.km ? r : m));
    return near.km <= 0.15 ? near : null;
  }

  function lastTrip() {
    try {
      const t = JSON.parse(localStorage.getItem(KEY_TRIP));
      return t && Date.now() - t.at < 3 * 3600e3 ? t : null;
    } catch {
      return null;
    }
  }

  /** "At Mobil? Add the prices you see", or after directions, "Got gas at Mobil?". */
  function nudge() {
    if (state.demo || !state.rows.length) return null;
    const here = atStation();
    if (here && !nudgeOff.has(here.s.id)) return { r: here, text: (n) => `At <b>${n}</b>? Add the prices you see` };
    const trip = lastTrip();
    if (!trip || Date.now() - trip.at < 3 * 60e3) return null; // not back yet
    const r = state.rows.find((x) => x.s.id === trip.id);
    return r && !nudgeOff.has(r.s.id) ? { r, text: (n) => `Got gas at <b>${n}</b>? Add the prices you saw` } : null;
  }

  function nudgeHtml() {
    const n = nudge();
    if (!n) return '';
    return `<div class="nudge"><button type="button" class="go" data-report="${esc(n.r.s.id)}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-edit"/></svg><span>${n.text(esc(n.r.s.name))}</span></button>
      <button type="button" class="x" data-nudge-off="${esc(n.r.s.id)}" aria-label="Not now">×</button></div>`;
  }

  /** An estimate: dashed, rounded to the cent, marked ≈ and "est.". */
  function estSign(e, size = '') {
    const parts = nf(e.currency, 2).formatToParts(e.value);
    const sym = parts.find((p) => p.type === 'currency')?.value || '';
    const num = parts.filter((p) => !['currency', 'literal'].includes(p.type)).map((p) => p.value).join('');
    const symFirst = parts.findIndex((p) => p.type === 'currency') < parts.findIndex((p) => p.type === 'integer');
    const vu = volUnit() === 'gal' ? 'gallon' : 'litre';
    const label = `Estimate, not a reported price: about ${money(e.value, e.currency, 2)} per ${vu}${e.low != null ? `, likely ${money(e.low, e.currency, 2)} to ${money(e.high, e.currency, 2)}` : ''}`;
    return `<div class="sign est ${size}" aria-label="${esc(label)}"><span class="approx">≈</span>${symFirst ? `<span class="cur">${esc(sym)}</span>` : ''}<span class="num">${esc(num)}</span>${symFirst ? '' : `<span class="cur after">${esc(sym)}</span>`}<span class="per">est./${volUnit()}</span></div>`;
  }

  /** Distance line; from a shared link it is measured from the shared station, not the viewer. */
  function distText(r) {
    const d = formatDistance(r.km, units());
    if (state.place.anchor) return r.km < 0.06 ? 'The shared station' : `${d} ${r.dir} of the shared station`;
    return `${d} ${r.dir} · ≈ ${formatMinutes(r.drive.minutes)} drive`;
  }

  function renderSummary() {
    $('#summary').innerHTML = state.place && !state.loading ? nudgeHtml() + summaryHtml() : '';
  }

  function summaryHtml() {
    const { cheapest, avg, bestValue, priced, fill } = state.stats;
    const u = units();
    const gradeLabel = GRADES.find((g) => g.id === state.settings.grade).label.toLowerCase();
    const radius = $('#radius').selectedOptions[0]?.textContent.replace('Within ', '') || formatDistance(state.settings.radiusKm, u);
    if (!state.rows.length) {
      return `<div class="hero quiet"><p class="lead">No stations within ${esc(radius)} of ${esc(state.place.label)}.</p><p>Try a wider radius.</p></div>`;
    }
    const aa = areaAvg();
    if (!cheapest) {
      const est = state.stats.estimated;
      return `<div class="hero quiet">
        ${aa ? `<span class="kicker">${esc(aa.area)} average ${esc(gradeLabel)}, ${aa.today ? 'estimated for today' : `week of ${esc(aa.week)}`}</span>
          <span class="hero-main">${priceSign({ price: aa.value, currency: aa.currency }, 'big avg')}
          <span class="hero-txt"><strong>≈ ${esc(money(aa.value * fill, aa.currency, 2))}</strong><span>for a ${fill} ${volUnit()} fill-up at the average price</span></span></span>
          <p class="avg-note">${esc(avgDetail(aa))}</p>` : ''}
        <p class="lead">${state.rows.length} stations within ${esc(radius)}, ${est ? `no current prices; ${est} with an estimate (≈)` : 'no station prices yet'}.</p>
        <p>${esc(noPriceHint())}</p></div>`;
    }
    const save = avg - cheapest.price;
    const vu = volUnit();
    return `<button type="button" class="hero" data-select="${esc(cheapest.s.id)}">
      <span class="kicker">Cheapest ${esc(gradeLabel)} within ${esc(radius)}</span>
      <span class="hero-main">${priceSign(cheapest, 'big')}
        <span class="hero-txt"><strong>${esc(cheapest.s.name)}</strong>
        <span>${esc(distText(cheapest))}</span></span></span>
      <span class="facts">
        ${aa ? `<span><b>${esc(diffText(cheapest.price - aa.value, cheapest.currency))}</b> the ${esc(aa.area)} average of ${esc(money(aa.value, aa.currency, 3))}/${vu} (${esc(avgWhen(aa))})${cheapest.price < aa.value ? ` · ≈ <b>${esc(money((aa.value - cheapest.price) * fill, cheapest.currency, 2))}</b> saved on ${fill} ${vu}` : ''}</span>` : ''}
        ${priced > 2 && save > 0.0005 ? `<span><b>${esc(money(save, cheapest.currency, 2))}/${vu}</b> under the ${priced}-station average · ≈ <b>${esc(money(save * fill, cheapest.currency, 2))}</b> saved on ${fill} ${vu}</span>` : ''}
        ${bestValue && bestValue !== cheapest ? `<span>Best value after driving costs: <b>${esc(bestValue.s.name)}</b>, ${esc(formatDistance(bestValue.km, u))}</span>` : ''}
      </span></button>`;
  }

  /** Where the area average comes from and how sure it is. */
  function avgDetail(aa) {
    const moved = Math.abs(aa.value - aa.weekly) >= 0.0005;
    const base = aa.today
      ? `Likely ${range(aa.low, aa.high, aa.currency)} today: ${aa.src} surveys up to ${aa.week} (${money(aa.weekly, aa.currency, 3)} that week), ${moved ? 'moved with how prices were changing' : 'with room for how much prices here usually move in a few days'}.`
      : `${aa.src === 'sample' ? 'Sample' : aa.src} weekly survey, week of ${aa.week}.`;
    return `${base} Single stations are often well above or below the average.`;
  }

  function noPriceHint() {
    return priceHint() + estimateHint();
  }

  /** Whether station estimates are on here, and if not, why. */
  function estimateHint() {
    if (state.demo || state.place?.country !== 'us' || !state.inputs) return '';
    if (state.stats?.estimated)
      return state.rows.some((r) => r.est?.kind === 'pattern')
        ? ' Prices marked ≈ are estimates: from a station’s older shared reports, or from what its brand and nearby stations usually charge against the area average. They are never ranked as the cheapest.'
        : ' Prices marked ≈ are estimates from older shared reports, moved with the area average since. They are never ranked as the cheapest.';
    const n = state.inputs.stats?.n || 0;
    if (estimatesReady(state.inputs.stats)) return '';
    return n < READY.minChecked
      ? ` Station estimates start once Gasfinder has checked them against ${READY.minChecked} later shared prices (${n} so far).`
      : ' Station estimates are off: checked against later shared prices, they are not yet close enough.';
  }

  function priceHint() {
    const c = state.place?.country;
    const cov = coverageFor(c, state.settings);
    if (cov === 'needs-key') return 'Add a free Tankerkönig API key in Settings for live German prices, or tap a station to enter the price you see.';
    if (cov === 'live') return 'The live feed has no price for this grade here. Tap a station to add one.';
    if (state.providers.includes('Google Maps'))
      return 'Google Maps has no price for this grade at these stations right now, and nobody has shared one in the last 7 days. Tap “Add price” on a station to share the price you see.';
    if (state.sharedOn)
      return 'Nobody has shared a price here in the last 7 days. Tap “Add price” on a station to share the price you see with everyone using Gasfinder.';
    if (c === 'us' && !state.settings.eiaKey && !Object.keys(state.averages).length)
      return 'US stations don’t publish prices openly. Tap “Add price” on a station to save the price you see; it then ranks here. For your area’s weekly average price, add a free EIA API key in Settings.';
    if (c === 'us') return 'US stations don’t publish prices openly. Tap “Add price” on a station to save the price you see; it then ranks here.';
    return 'There is no free live price feed for this area. Tap “Add price” on a station to save the price you see; it then ranks here.';
  }

  // ---------- trend ----------
  /** The area average for the current grade over the last 6 months, to today's estimate. */
  function renderTrend() {
    const el = $('#trend');
    const grade = state.settings.grade;
    const a = state.averages[grade];
    const vu = volUnit();
    const c = (v) => (v == null ? null : convertPrice(v, 'gal', vu));
    const since = Date.now() - 183 * 86400000;
    const pts = a && state.inputs ? areaPoints(state.inputs, a.code, grade).filter(([t]) => t >= since).map(([t, v]) => [t, c(v)]) : [];
    if (!state.place || state.loading || state.demo || pts.length < 4) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    const today = a.low != null ? { t: Date.now(), value: c(a.value), low: c(a.low), high: c(a.high) } : null;
    const sum = trendSummary(pts, today);
    const gradeLabel = GRADES.find((g) => g.id === grade).label.toLowerCase();
    const cents = (d) => (vu === 'gal' ? `${Math.round(Math.abs(d) * 100)}¢` : money(Math.abs(d), 'USD', 2));
    const day = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const dir =
      Math.abs(sum.change) < 0.005
        ? `<b>About flat</b> over ${sum.weeks} weeks`
        : `<b>${sum.change < 0 ? 'Down' : 'Up'} ${cents(sum.change)}</b> in ${sum.weeks} weeks`;
    el.hidden = false;
    const w = Math.max(280, el.clientWidth - 28);
    const h = 150;
    const g = trendGeometry(pts, today, { w, h });
    const last = g.pts[g.pts.length - 1];
    const end = g.end || { ...last, v: last.v };
    const svg = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
      ${g.ticks.map((tk) => `<line class="grid" x1="${g.pad.l}" x2="${w - g.pad.r}" y1="${tk.y}" y2="${tk.y}"/><text class="tick" x="${g.pad.l - 6}" y="${tk.y + 4}" text-anchor="end">${esc(money(tk.v, 'USD', 2))}</text>`).join('')}
      ${g.months.map((m) => `<text class="tick" x="${m.x}" y="${h - 4}" text-anchor="middle">${esc(new Date(m.t).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }))}</text>`).join('')}
      <path class="wash" d="${g.area}"/>
      <path class="line" d="${g.line}"/>
      ${g.end ? `<path class="est" d="M${last.x},${last.y}L${g.end.x},${g.end.y}"/>${g.end.yLow != null ? `<line class="whisker" x1="${g.end.x}" x2="${g.end.x}" y1="${g.end.yLow}" y2="${g.end.yHigh}"/>` : ''}` : ''}
      <line class="cross" x1="0" x2="0" y1="${g.pad.t}" y2="${g.base}" visibility="hidden"/>
      <circle class="dot" cx="${end.x}" cy="${end.y}" r="4.5"/>
      <text class="endlab" x="${end.x + 8}" y="${end.y + 1}">${esc(money(end.v, 'USD', 2))}</text>
      <text class="endsub" x="${end.x + 8}" y="${end.y + 15}">${g.end ? 'today, est.' : esc(day(end.t))}</text>
    </svg>`;
    const rows = [...pts].reverse().map(([t, v]) => `<tr><td>Week of ${esc(day(t))}</td><td>${esc(money(v, 'USD', 3))}</td></tr>`);
    if (today) rows.unshift(`<tr><td>Today (estimate, likely ${esc(range(today.low, today.high, 'USD'))})</td><td>${esc(money(today.value, 'USD', 3))}</td></tr>`);
    el.innerHTML = `<h3 id="trend-title">${esc(a.area)} average ${esc(gradeLabel)}, last 6 months</h3>
      <p class="dir">${dir} · 6-month high ${esc(money(sum.high, 'USD', 2))}, low ${esc(money(sum.low, 'USD', 2))}</p>
      <div class="plot" tabindex="0" role="img" aria-label="${esc(`Line chart of the ${a.area} average ${gradeLabel} price by week. Use the left and right arrow keys to read each week.`)}">${svg}<div class="tip" hidden aria-live="polite"></div></div>
      ${alertLine()}
      <details><summary>Show as a table</summary><table><thead><tr><th>Week</th><th>Average /${vu}</th></tr></thead><tbody>${rows.join('')}</tbody></table></details>`;

    // Hover and keys: a crosshair snaps to the nearest week (or today's estimate).
    const marks = [...g.pts.map((p) => ({ ...p, label: `Week of ${day(p.t)}` })), ...(g.end ? [{ ...g.end, label: `Today, estimated · likely ${range(today.low, today.high, 'USD')}` }] : [])];
    const plot = el.querySelector('.plot');
    const tip = el.querySelector('.tip');
    const cross = el.querySelector('.cross');
    const scale = () => plot.querySelector('svg').getBoundingClientRect().width / w;
    let idx = -1;
    const show = (i) => {
      idx = Math.max(0, Math.min(marks.length - 1, i));
      const m = marks[idx];
      cross.setAttribute('x1', m.x);
      cross.setAttribute('x2', m.x);
      cross.setAttribute('visibility', 'visible');
      tip.replaceChildren();
      const strong = document.createElement('strong');
      strong.textContent = money(m.v, 'USD', 3);
      tip.append(strong, document.createTextNode(m.label));
      tip.hidden = false;
      // Inside the plot, beside the crosshair, on the side with more room.
      const px = m.x * scale();
      const left = px > plot.clientWidth / 2 ? px - 10 - tip.offsetWidth : px + 10;
      tip.style.left = `${Math.min(Math.max(0, left), plot.clientWidth - tip.offsetWidth)}px`;
    };
    const hide = () => {
      idx = -1;
      cross.setAttribute('visibility', 'hidden');
      tip.hidden = true;
    };
    plot.addEventListener('pointermove', (e) => {
      const x = (e.clientX - plot.getBoundingClientRect().left) / scale();
      show(marks.reduce((bi, m, i) => (Math.abs(m.x - x) < Math.abs(marks[bi].x - x) ? i : bi), 0));
    });
    plot.addEventListener('pointerleave', hide);
    plot.addEventListener('blur', hide);
    plot.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        show(idx < 0 ? marks.length - 1 : idx + (e.key === 'ArrowRight' ? 1 : -1));
      } else if (e.key === 'Escape') hide();
    });
  }

  // ---------- price alerts ----------
  const GRADE_NAME = (id) => GRADES.find((g) => g.id === id).label;

  function alertLine() {
    if (!alertsEnabled()) return '';
    const al = savedAlert();
    if (al)
      return `<p class="trend-alert"><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-bell"/></svg><span>Alert on: ${esc(GRADE_NAME(al.grade).toLowerCase())} at ${esc(money(al.threshold, al.currency, 2))}/${esc(al.unit)} or less near ${esc(al.place || 'your spot')}. <button type="button" class="btn link inline" data-alert>Change</button></span></p>`;
    return `<p class="trend-alert"><button type="button" class="btn small" data-alert><svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-bell"/></svg>Price alert</button><span class="fine">Get a notification when gas here drops to your price.</span></p>`;
  }

  /** What the alert dialog would save, from the current place and grade. */
  function alertDraft() {
    const grade = state.settings.grade;
    const a = state.averages[grade];
    const vu = volUnit();
    const radiusKm = Math.min(40, state.settings.radiusKm);
    return {
      grade,
      unit: vu,
      currency: 'USD',
      radiusKm,
      lat: state.place.lat,
      lon: state.place.lon,
      place: state.place.label || '',
      area: a?.code || null,
      areaName: a?.area,
      weekly: a ? convertPrice(a.weekly ?? a.value, 'gal', vu) : null,
    };
  }

  function openAlert() {
    const d = alertDraft();
    const al = savedAlert();
    const radius = formatDistance(d.radiusKm, units());
    const where = d.place || 'this spot';
    $('#alert-lead').textContent =
      `${GRADE_NAME(d.grade)} within ${radius} of ${where}.` + (al && al.place !== d.place ? ` Your alert is for ${al.place || 'another spot'} now; saving moves it here.` : '');
    $('#alert-label').textContent = `Alert me at or below ($/${d.unit})`;
    $('#alert-how').textContent =
      `You’ll get a notification when someone shares a price at or below this within ${radius}` +
      (d.area ? `, or when a new weekly ${d.areaName} average comes out at or below it (latest week: ${money(d.weekly, 'USD', 2)})` : '') +
      '. At most one every 12 hours. Shared prices come from other Gasfinder users.';
    const cant = {
      home: 'On iPhone and iPad, alerts work from the Home Screen app: tap Share, then “Add to Home Screen”, open Gasfinder from there and set the alert.',
      denied: 'Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.',
      none: 'This browser can’t show notifications from websites.',
    }[pushSupport()];
    $('#alert-body').hidden = !!cant;
    $('#alert-cant').hidden = !cant;
    $('#alert-cant').textContent = cant || '';
    $('#alert-save').hidden = !!cant;
    $('#alert-save').textContent = al ? 'Save alert' : 'Turn on alert';
    $('#alert-off').hidden = !al;
    $('#alert-error').textContent = '';
    // Suggest a little under the latest weekly average, in 5¢ steps.
    const suggest = d.weekly ? Math.floor((d.weekly - (d.unit === 'gal' ? 0.1 : 0.03)) * (d.unit === 'gal' ? 20 : 100)) / (d.unit === 'gal' ? 20 : 100) : null;
    $('#alert-price').value = al && al.grade === d.grade && al.unit === d.unit ? al.threshold.toFixed(2) : suggest ? suggest.toFixed(2) : '';
    $('#alert').showModal();
  }

  $('#alert-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = alertDraft();
    const parsed = parsePrice($('#alert-price').value, d.currency);
    const err = $('#alert-error');
    if (!parsed) return (err.textContent = `Enter a price per ${d.unit === 'gal' ? 'gallon' : 'litre'}, like ${d.unit === 'gal' ? '3.29' : '0.89'}.`);
    const btn = $('#alert-save');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    err.textContent = '';
    try {
      const res = await saveAlert({ ...d, threshold: parsed.value });
      $('#alert').close();
      toast(
        res.pushed === false
          ? 'Alert saved, but the test notification didn’t go through. Check that notifications are allowed for this site.'
          : 'Price alert on. A notification saying so should appear.',
      );
      renderTrend();
    } catch (e2) {
      err.textContent = e2.message || 'Couldn’t save the alert. Try again.';
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });

  $('#alert-off').addEventListener('click', async () => {
    try {
      await removeAlert();
      $('#alert').close();
      toast('Price alert off.');
      renderTrend();
    } catch (e) {
      $('#alert-error').textContent = e.message || 'Couldn’t turn the alert off. Try again.';
    }
  });

  function renderStatus(msg, kind = '') {
    const el = $('#status');
    el.className = `status ${kind}`;
    if (msg != null) return (el.textContent = msg);
    if (!state.place) return (el.textContent = '');
    if (state.demo) return (el.innerHTML = '<b>Sample data.</b> Stations and prices are made up, to show how the app works.');
    if (state.place.anchor)
      return (el.innerHTML = `Showing stations around a shared station. <button type="button" class="btn link inline" id="measure">Use my location</button> to see how far they are from you.`);
    const kinds = [...state.providers, state.sharedOn ? 'shared reports' : 'your reports'];
    let src = `Prices: ${kinds.join(', ')}`;
    const avgs = Object.values(state.averages);
    if (avgs.length) src += ` · Averages: U.S. EIA${avgs.some((a) => a.code?.startsWith('NY-')) ? ', NYSERDA' : ''}`;
    el.textContent = `${state.rows.length} stations near ${state.place.label} · ${src} · Stations © OpenStreetMap`;
  }

  function renderList() {
    const u = units();
    const cheapestId = state.stats?.cheapest?.s.id;
    const aa = areaAvg();
    $('#list').innerHTML = state.rows
      .map((r, i) => {
        const { s, p, est } = r;
        // A report a few days old: how much the area average has moved since.
        const move =
          p && ['shared', 'you'].includes(p.source) && p.unit === 'gal' && p.currency === 'USD' && volUnit() === 'gal' && Date.now() - p.at > 2 * 86400000
            ? areaMoveSince(p.at)
            : null;
        const src = p
          ? `${SOURCE_LABEL[p.source] || p.source}${p.at ? ` · ${timeAgo(p.at)}` : ''}${p.count > 1 ? ` · ${p.count} reports today` : ''}${
              move != null && Math.abs(move) >= 0.01 ? ` · area average ${move < 0 ? 'down' : 'up'} ${Math.round(Math.abs(move) * 100)}¢ since` : ''}`
          : est?.kind === 'pattern'
            ? patternText(r)
            : est
              ? `Estimate from ${est.n} shared report${est.n > 1 ? 's' : ''}, newest ${timeAgo(est.newest)}, moved with the area average${est.low != null ? ` · likely ${range(est.low, est.high, est.currency)}` : ''}`
              : '';
        const dest = `${s.lat.toFixed(6)},${s.lon.toFixed(6)}`;
        const tags = [
          s.id === cheapestId ? '<span class="tag hot">Cheapest</span>' : '',
          est ? '<span class="tag est">Estimate</span>' : '',
          s.open === false ? '<span class="tag">Closed now</span>' : '',
          s.hours === '24/7' ? '<span class="tag">24 h</span>' : '',
        ].join('');
        return `<li class="card ${s.id === state.selected ? 'sel' : ''}" data-id="${esc(s.id)}">
          <button type="button" class="card-main" data-select="${esc(s.id)}">
            <span class="rank">${r.price != null || est || state.settings.sort === 'distance' ? i + 1 : ''}</span>
            ${priceSign(r)}
            <span class="info">
              <span class="name">${esc(s.name)}${tags}</span>
              ${s.address ? `<span class="addr">${esc(s.address)}</span>` : ''}
              <span class="dist">${state.place.anchor ? esc(distText(r)) : `<b>${esc(formatDistance(r.km, u))}</b> ${esc(r.dir)} · ≈ ${esc(formatMinutes(r.drive.minutes))} drive`}</span>
              ${src ? `<span class="src">${esc(src)}${aa && r.price != null ? ` · <span class="${r.price < aa.value - 0.004 ? 'below' : 'above'}">${esc(diffText(r.price - aa.value, r.currency))} avg</span>` : ''}</span>` : ''}
            </span>
          </button>
          <div class="card-actions">
            <a class="btn small" data-trip="${esc(s.id)}" href="https://www.google.com/maps/dir/?api=1&destination=${dest}" target="_blank" rel="noopener">
              <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-route"/></svg>Directions</a>
            <button type="button" class="btn small" data-report="${esc(s.id)}">
              <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-edit"/></svg>${p ? 'Update price' : 'Add price'}</button>
            <button type="button" class="btn small" data-share="${esc(s.id)}" aria-label="Share ${esc(s.name)}">
              <svg viewBox="0 0 24 24" aria-hidden="true"><use href="#i-share"/></svg>Share</button>
          </div>
        </li>`;
      })
      .join('');
  }

  function renderSkeleton() {
    $('#list').innerHTML = Array.from({ length: 5 }, () => '<li class="card skel" aria-hidden="true"><span></span><span></span></li>').join('');
  }

  function render() {
    document.body.classList.toggle('has-place', !!state.place);
    renderControls();
    if (state.place && !state.loading) derive();
    renderSummary();
    renderTrend();
    if (!state.loading) {
      renderList();
      renderStatus();
      renderMap();
    }
  }

  // ---------- map ----------
  // Google Maps when this copy has a browser key (needed for Google's prices),
  // otherwise Leaflet with OpenStreetMap tiles. See js/mapview.js.
  let view = null;
  const noGoogle = () => sessionStorage.getItem('gf.noGoogleMap') === '1';
  const mapReady = loadGoogleMaps(noGoogle() ? '' : GOOGLE.mapsKey).then((ok) => {
    view = ok && !noGoogle() ? googleView($('#map')) : window.L ? leafletView($('#map')) : null;
    if (state.place && !state.loading) {
      renderMap();
      fitMap();
    }
    return view;
  });

  // Google calls this when it refuses the key (wrong site, API not enabled…).
  // Fall back to OpenStreetMap, and reload without Google's prices.
  window.gm_authFailure = () => {
    sessionStorage.setItem('gf.noGoogleMap', '1');
    if (view?.kind !== 'google') return;
    view.destroy();
    view = window.L ? leafletView($('#map')) : null;
    toast('Google Maps refused this site’s key, so Google prices are off.');
    if (state.place && !state.demo) load(state.place);
    else if (state.place) {
      renderMap();
      fitMap();
    }
  };

  function renderMap() {
    if (!view || !state.place) return;
    const cheapestId = state.stats?.cheapest?.s.id;
    const pins = state.rows.map((r) => {
      const cls = ['pin', r.price == null && !r.est ? 'none' : '', r.est ? 'est' : '', r.s.id === cheapestId ? 'hot' : '', r.s.id === state.selected ? 'sel' : ''].join(' ');
      const label =
        r.price != null ? esc(money(r.price, r.currency, r.price < 10 ? 2 : 0)) : r.est ? `≈${esc(money(r.est.value, r.est.currency, 2))}` : '·';
      return {
        id: r.s.id, lat: r.s.lat, lon: r.s.lon, title: r.s.name,
        html: `<span class="${cls}">${label}</span>`,
        z: r.s.id === state.selected ? 2000 : r.s.id === cheapestId ? 500 : r.est ? -50 : r.price == null ? -100 : 0,
      };
    });
    view.draw({
      center: state.place,
      me: !state.place.anchor,
      radiusM: state.settings.radiusKm * 1000,
      pins,
      onPick: (id) => select(id, { scroll: true }),
    });
    $('#recenter').hidden = false;
  }

  function fitMap() {
    if (!view || !state.place) return;
    view.fit([[state.place.lat, state.place.lon], ...state.rows.slice(0, 12).map((r) => [r.s.lat, r.s.lon])]);
  }

  function select(id, { scroll = false, fly = true } = {}) {
    state.selected = id;
    document.querySelectorAll('.card').forEach((c) => c.classList.toggle('sel', c.dataset.id === id));
    document.querySelectorAll('.pin.sel').forEach((p) => p.classList.remove('sel'));
    view?.select(id, fly);
    if (scroll) document.querySelector(`.card[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // ---------- loading ----------
  /**
   * US area averages: from the app's database when it has them (brought up to
   * today, with what station estimates need), else EIA's plain weekly numbers.
   */
  async function loadAverages(place, avgFrom) {
    const areas = areasFor(place);
    if (sharedEnabled()) {
      try {
        const inputs = await fetchEstimateInputs(areas, 196); // about 6 months, for the trend chart
        const averages = averagesFromInputs(inputs || {}, areas);
        if (Object.keys(averages).length) return { averages, inputs };
      } catch {
        /* fall back to the weekly numbers */
      }
    }
    if (!avgFrom) return { averages: {}, inputs: null };
    try {
      return { averages: await fetchAverages(place, avgFrom), inputs: null };
    } catch (e) {
      toast(`Area averages unavailable: ${e.message}`);
      return { averages: {}, inputs: null };
    }
  }

  /**
   * Station estimates around a place, once checks against later reports show
   * they are close enough: from a station's own older reports (phase 2), and
   * the shared report history that brand and neighbourhood patterns use (phase 3).
   */
  async function loadEstimates(place, inputs) {
    const own = !!inputs && estimatesReady(inputs.stats);
    const patterns = !!inputs && patternsReady(inputs.pattern);
    if (!own && !patterns) return { list: [], history: null };
    // A little wider than the search, so stations at the edge have neighbours.
    const history = await fetchStationHistory(place, state.settings.radiusKm + 8);
    // Reports compared with an area this place doesn't use need that area's series too.
    const missing = [...new Set(history.map((r) => r.area))].filter((a) => a && !inputs.series?.[a]);
    if (missing.length) {
      const more = await fetchEstimateInputs(missing).catch(() => null);
      if (more) {
        inputs.series = { ...inputs.series, ...more.series };
        inputs.models = { ...inputs.models, ...more.models };
      }
    }
    return { list: own ? stationEstimates(history, inputs) : [], history: patterns ? history : null };
  }

  async function load(place, { demo = false } = {}) {
    state.demo = demo;
    state.place = place;
    state.loading = true;
    state.selected = null;
    $('#welcome').hidden = true;
    renderSkeleton();
    renderStatus('Finding gas stations…');
    render();
    view?.resize();
    view?.view(place.lat, place.lon, 13);

    try {
      state.averages = {};
      state.inputs = null;
      if (demo) {
        state.stations = demoStations(place, state.settings.radiusKm);
        state.providers = [];
        state.averages = DEMO_AVERAGES();
      } else {
        const needsPlace = !place.country;
        const [osm, rev] = await Promise.all([
          fetchStations(place, state.settings.radiusKm),
          needsPlace ? reversePlace(place) : null,
        ]);
        if (rev) {
          const { label, country, region, county, towns } = rev;
          Object.assign(place, { label: place.label || label, country, region, county, towns });
        }
        renderStatus('Checking prices…');
        await mapReady; // Google's prices are only fetched for a Google map
        const avgFrom = state.settings.eiaKey ? { apiKey: state.settings.eiaKey } : eiaProxy() && { proxy: eiaProxy() };
        const avgP = place.country === 'us' ? loadAverages(place, avgFrom) : Promise.resolve({ averages: {}, inputs: null });
        const estP = avgP
          .then(({ inputs }) => loadEstimates(place, inputs))
          .catch((e) => {
            toast(`Estimates unavailable: ${e.message}`);
            return { list: [], history: null };
          });
        const [pr, avg, shared, ests] = await Promise.all([
          fetchPrices(place, state.settings.radiusKm, place.country, state.settings, { googleMap: view?.kind === 'google' }),
          avgP,
          sharedEnabled()
            ? fetchShared(place, state.settings.radiusKm).catch((e) => {
                toast(`Shared prices unavailable: ${e.message}`);
                return null;
              })
            : null,
          estP,
        ]);
        state.averages = avg.averages;
        state.inputs = avg.inputs;
        state.sharedOn = !!shared;
        const merged = applyEstimates(applyShared(mergeStations(osm, pr.stations), shared || []), ests.list);
        state.stations = ests.history ? stationPatterns(merged, ests.history, avg.inputs) : merged;
        state.providers = pr.providers;
        if (pr.errors.length) toast(`Price feed unavailable: ${pr.errors[0]}`);
        else if (pr.notes.length) toast(pr.notes[0]);
      }
      state.loading = false;
      render();
      fitMap();
      if (state.addHere && !demo) {
        state.addHere = false;
        const here = atStation();
        if (here) openReport(here.s.id);
        else toast('No station within 150 m of you. Tap “Add price” on the one you’re at.');
      }
    } catch (e) {
      state.loading = false;
      state.stations = [];
      render();
      renderStatus(e.message || 'Something went wrong loading stations.', 'err');
    }
  }

  function locate(_, { precise = false } = {}) {
    if (!navigator.geolocation) return renderStatus('This browser cannot share location. Type a city or ZIP instead.', 'err');
    $('#welcome').hidden = true;
    document.body.classList.add('has-place');
    renderSkeleton();
    renderStatus('Getting your location…');
    navigator.geolocation.getCurrentPosition(
      (pos) => load({ lat: pos.coords.latitude, lon: pos.coords.longitude, label: '', country: '', gps: { accuracy: pos.coords.accuracy } }),
      (err) => {
        state.addHere = false;
        const msg =
          err.code === err.PERMISSION_DENIED
            ? 'Location is blocked for this site. Allow it in your browser, or type a city or ZIP above.'
            : 'Couldn’t get your location. Type a city or ZIP above instead.';
        $('#list').innerHTML = '';
        if (!state.place) {
          document.body.classList.remove('has-place');
          $('#welcome').hidden = false;
        }
        renderStatus(msg, 'err');
        $('#q').focus();
      },
      precise ? { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 } : { enableHighAccuracy: false, timeout: 15000, maximumAge: 5 * 60 * 1000 },
    );
  }

  // ---------- dialogs ----------
  // Every grade on one form: type what the sign shows, leave the rest blank.
  let reportTarget = null;
  let reportWarned = false; // possible typos were pointed out; saving again goes through
  function openReport(id) {
    const r = state.rows.find((x) => x.s.id === id);
    if (!r) return;
    reportTarget = r;
    reportWarned = false;
    const currency = r.p?.currency || (state.demo ? 'USD' : currencyFor(state.place.country));
    const vu = volUnit();
    const sym = priceParts(1, currency).sym;
    const grades = GRADES.filter((g) => !(g.id === 'diesel' && r.s.diesel === false));
    $('#report-station').textContent = `${r.s.name}${r.s.address ? ' · ' + r.s.address : ''}`;
    const auto = parsePrice('3499', currency)?.auto;
    $('#report-tip').textContent = `Type what the sign shows${auto ? `: 3499 for ${money(3.499, currency, 3)}` : ''}. Leave a grade blank if you didn’t see it.`;
    $('#report-rows').innerHTML = grades
      .map((g) => {
        // A shared price or your own can be confirmed with one tap. Google's prices
        // are never copied into a report, and estimates aren't prices.
        const p = r.s.prices[g.id];
        const last = p && ['shared', 'you'].includes(p.source) && p.currency === currency ? convertPrice(p.value, p.unit, vu) : null;
        return `<div class="prow" data-row="${g.id}">
          <label for="rp-${g.id}">${esc(g.label)}</label>
          <div class="money"><span>${esc(sym)}</span><input id="rp-${g.id}" name="${g.id}" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" aria-describedby="rh-${g.id}"><span>/${vu}</span></div>
          <p class="phint" id="rh-${g.id}">${last != null ? `<button type="button" class="chip" data-same="${last.toFixed(3)}">Still ${esc(money(last, currency, 3))}? (${esc(timeAgo(p.at))})</button>` : ''}</p>
        </div>`;
      })
      .join('');
    $('#report-error').textContent = '';
    $('#report-save').textContent = 'Save';
    $('#report-clear').hidden = !Object.keys(state.reports[id] || {}).length;
    $('#report').dataset.currency = currency;
    $('#report-note').textContent = sharing()
      ? 'Shared with everyone using Gasfinder, with the station and the time. Nothing about you is shared. The newest report is shown, so to fix a mistake, save the right price.'
      : 'Saved on this device and shown as “Your report”, with the time you entered it.';
    $('#report').showModal();
    $(`#rp-${grades.some((g) => g.id === state.settings.grade) ? state.settings.grade : grades[0].id}`).focus();
  }

  /** Under a grade's box: what was understood ("= $3.499"), a warning, or the one-tap confirm. */
  function reportHint(grade, { warn = '' } = {}) {
    const row = document.querySelector(`[data-row="${grade}"]`);
    if (!row) return;
    const input = row.querySelector('input');
    const hint = row.querySelector('.phint');
    const chip = hint.querySelector('.chip');
    const currency = $('#report').dataset.currency;
    const parsed = parsePrice(input.value, currency);
    row.classList.toggle('warn', !!warn);
    hint.querySelector('.said')?.remove();
    if (chip) chip.hidden = !!input.value.trim();
    let text = warn;
    if (!text && input.value.trim()) text = parsed ? (parsed.auto || /,/.test(input.value) ? `= ${money(parsed.value, currency, 3)}` : '') : 'Not a price';
    if (text) hint.insertAdjacentHTML('beforeend', `<span class="said">${esc(text)}</span>`);
  }

  /** Words for a possible typo found by checkPrices. */
  function warnText(grade, w, currency) {
    const label = GRADES.find((g) => g.id === grade).label;
    if (w.kind === 'avg') return `Check this: the area average is ${money(w.avg, currency, 3)}`;
    if (w.kind === 'order') return `Check this: ${label.toLowerCase()} is usually more than regular`;
    return 'Check this: that’s outside the usual US range';
  }

    function openSettings() {
    const f = $('#settings-form');
    const u = units();
    f.units.value = state.settings.units;
    f.fill.value = u === 'us' ? state.settings.fillUs : state.settings.fillMetric;
    f.eff.value = u === 'us' ? state.settings.mpg : state.settings.l100;
    f.tankerkoenigKey.value = state.settings.tankerkoenigKey;
    f.eiaKey.value = state.settings.eiaKey;
    f.share.checked = state.settings.share !== false;
    $('#share-field').hidden = !sharedEnabled();
    f.querySelector('[data-vol]').textContent = u === 'us' ? 'gal' : 'L';
    f.querySelector('[data-eff]').textContent = u === 'us' ? 'mpg' : 'L/100 km';
    $('#settings').showModal();
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
  }

  // ---------- events ----------
  const update = (patch, reload = false) => {
    Object.assign(state.settings, patch);
    saveSettings(state.settings);
    if (reload && state.place) load(state.place, { demo: state.demo });
    else render();
  };

  document.addEventListener('click', (e) => {
    const trip = e.target.closest('a[data-trip]');
    if (trip) {
      // Asking directions usually means filling up there: offer to add the price on the way back.
      try {
        localStorage.setItem(KEY_TRIP, JSON.stringify({ id: trip.dataset.trip, at: Date.now() }));
      } catch {
        /* ignore */
      }
      return;
    }
    const t = e.target.closest('[data-grade],[data-sort],[data-select],[data-report],[data-share],[data-close],[data-nudge-off],[data-alert],#measure');
    if (!t) return;
    if (t.dataset.nudgeOff) {
      nudgeOff.add(t.dataset.nudgeOff);
      if (lastTrip()?.id === t.dataset.nudgeOff) localStorage.removeItem(KEY_TRIP);
      return renderSummary();
    }
    if (t.dataset.grade) update({ grade: t.dataset.grade });
    else if (t.dataset.sort) update({ sort: t.dataset.sort });
    else if (t.dataset.select) select(t.dataset.select);
    else if (t.dataset.report) openReport(t.dataset.report);
    else if (t.dataset.share) shareStation(t.dataset.share);
    else if (t.id === 'measure') locate();
    else if (t.hasAttribute('data-alert')) openAlert();
    else if (t.hasAttribute('data-close')) t.closest('dialog').close();
  });

  // ---------- sharing ----------
  const APP_URL = location.origin + location.pathname;

  /** Native share sheet where there is one, else copy the link. */
  async function share({ title, text, url }) {
    if (navigator.share) {
      try {
        return await navigator.share({ title, text, url });
      } catch (e) {
        if (e.name === 'AbortError') return; // closed the sheet
      }
    }
    try {
      await navigator.clipboard.writeText(text ? `${text}\n${url}` : url);
      toast('Link copied. Paste it to your friends.');
    } catch {
      toast(url);
    }
  }

  /** A link that opens the app around a station, with it selected. */
  function stationLink(s) {
    const q = new URLSearchParams({ lat: s.lat.toFixed(5), lon: s.lon.toFixed(5), grade: state.settings.grade });
    return `${APP_URL}?${q}`;
  }

  function shareStation(id) {
    const r = state.rows.find((x) => x.s.id === id);
    if (!r) return;
    const grade = GRADES.find((g) => g.id === state.settings.grade).label;
    const where = r.s.address ? ` (${r.s.address})` : '';
    // Google's prices stay in the app: the link opens it, where they show.
    const text =
      r.price != null && r.p?.source !== 'google'
        ? `${grade} gas is ${money(r.price, r.currency, 3)}/${volUnit()} at ${r.s.name}${where}.`
        : `Gas station: ${r.s.name}${where}.`;
    share({ title: `${r.s.name} on Gasfinder`, text, url: stationLink(r.s) });
  }

  $('#share-app').addEventListener('click', () =>
    share({ title: 'Gasfinder', text: 'Find the cheapest gas near you, and add the prices you see.', url: APP_URL }),
  );

  // Arrow keys move between options in the segmented controls.
  document.addEventListener('keydown', (e) => {
    const b = e.target.closest('.seg [role=radio]');
    if (!b || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const sib = e.key === 'ArrowRight' ? b.nextElementSibling : b.previousElementSibling;
    if (sib) {
      sib.click();
      const sel = sib.dataset.grade ? `[data-grade="${sib.dataset.grade}"]` : `[data-sort="${sib.dataset.sort}"]`;
      document.querySelector(sel)?.focus();
    }
  });

  $('#radius').addEventListener('change', (e) => update({ radiusKm: +e.target.value }, true));
  $('#locate').addEventListener('click', locate);
  $('#start').addEventListener('click', locate);
  $('#demo').addEventListener('click', () => load({ ...DEMO_PLACE }, { demo: true }));
  $('#recenter').addEventListener('click', fitMap);
  $('#open-settings').addEventListener('click', openSettings);

  $('#search').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('#q').value.trim();
    if (!q) return locate();
    $('#q').blur();
    renderStatus(`Looking up “${q}”…`);
    try {
      load(await searchPlace(q));
    } catch (err) {
      renderStatus(err.message, 'err');
    }
  });

  $('#report-rows').addEventListener('input', (e) => {
    reportWarned = false;
    $('#report-save').textContent = 'Save';
    $('#report-error').textContent = '';
    reportHint(e.target.name);
  });
  $('#report-rows').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-same]');
    if (!chip) return;
    const input = chip.closest('.prow').querySelector('input');
    input.value = chip.dataset.same;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });

  $('#report-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!reportTarget) return;
    const currency = $('#report').dataset.currency;
    const vu = volUnit();
    const entries = {};
    let bad = null;
    for (const input of $('#report-rows').querySelectorAll('input')) {
      if (!input.value.trim()) continue;
      const parsed = parsePrice(input.value, currency);
      if (parsed) entries[input.name] = parsed.value;
      else bad ||= input;
      reportHint(input.name);
    }
    if (bad) return bad.focus();
    if (!Object.keys(entries).length) {
      $('#report-error').textContent = 'Type at least one price.';
      return $('#report-rows input').focus();
    }
    if (!reportWarned) {
      const avg = {};
      if (currency === 'USD') for (const g of Object.keys(entries)) if (state.averages[g]) avg[g] = convertPrice(state.averages[g].value, 'gal', vu);
      const warns = Object.entries(checkPrices(entries, { avg, currency, unit: vu }));
      if (warns.length) {
        for (const [g, w] of warns) reportHint(g, { warn: warnText(g, w, currency) });
        reportWarned = true;
        $('#report-save').textContent = 'Save anyway';
        return $(`#rp-${warns[0][0]}`).focus();
      }
    }
    const target = reportTarget;
    const at = Date.now();
    for (const [g, value] of Object.entries(entries)) state.reports = saveReport(target.s.id, g, { value, unit: vu, currency, at });
    if (lastTrip()?.id === target.s.id) localStorage.removeItem(KEY_TRIP);
    nudgeOff.add(target.s.id);
    $('#report').close();
    render();
    select(target.s.id, { scroll: true, fly: false });
    const n = Object.keys(entries).length;
    const what = n === 1 ? 'Price' : `${n} prices`;
    if (!sharing()) return toast(`${what} saved`);
    toast(`${what} saved. Sharing…`);
    // One request per grade, so one refused price doesn't hold up the others.
    Promise.allSettled(
      Object.entries(entries).map(([g, value]) =>
        shareReport({
          station: target.s, grade: g, value, unit: vu, currency,
          // The area average this report sits under, so later estimates can move it with that average.
          area: currency === 'USD' && vu === 'gal' ? state.averages[g]?.code : undefined,
        }),
      ),
    ).then((rs) => {
      const failed = rs.find((x) => x.status === 'rejected');
      if (failed) toast(`Saved on this device; not shared: ${failed.reason.message}`);
      else if (rs.some((x) => x.value === 'queued')) toast('Saved. It will be shared when the connection is back.');
      else toast(`${n === 1 ? 'Price' : 'Prices'} shared. Thanks!`);
    });
  });
  $('#report-clear').addEventListener('click', () => {
    for (const g of Object.keys(state.reports[reportTarget.s.id] || {})) state.reports = clearReport(reportTarget.s.id, g);
    $('#report').close();
    render();
    toast('Your prices for this station were removed from this device');
  });

  $('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const u = f.units.value === 'auto' ? units() : f.units.value;
    const num = (v, d) => (Number.isFinite(+v) && +v > 0 ? +v : d);
    const patch = { units: f.units.value, tankerkoenigKey: f.tankerkoenigKey.value.trim(), eiaKey: f.eiaKey.value.trim(), share: f.share.checked };
    if (u === 'us') Object.assign(patch, { fillUs: num(f.fill.value, 12), mpg: num(f.eff.value, 28) });
    else Object.assign(patch, { fillMetric: num(f.fill.value, 45), l100: num(f.eff.value, 8.5) });
    const keyChanged = patch.tankerkoenigKey !== state.settings.tankerkoenigKey || patch.eiaKey !== state.settings.eiaKey;
    $('#settings').close();
    update(patch, keyChanged);
  });

  // ---------- start ----------
  render();
  const params = new URLSearchParams(location.search);
  const linkLat = parseFloat(params.get('lat'));
  const linkLon = parseFloat(params.get('lon'));
  if (params.has('add')) {
    // "Add a price" shortcut on the home-screen icon.
    history.replaceState(null, '', location.pathname);
    state.addHere = true;
    locate(null, { precise: true });
  } else if (location.hash === '#demo') load({ ...DEMO_PLACE }, { demo: true });
  else if (Math.abs(linkLat) <= 90 && Math.abs(linkLon) <= 180) {
    // Opened from a shared station link: show that area and pick the station.
    if (GRADES.some((g) => g.id === params.get('grade'))) state.settings.grade = params.get('grade');
    const at = { lat: linkLat, lon: linkLon };
    load({ ...at, label: '', country: '', anchor: true }).then(() => {
      const hit = state.rows.find((r) => haversineKm(r.s, at) < 0.06);
      if (hit) select(hit.s.id, { scroll: true });
    });
  } else
    navigator.permissions
      ?.query({ name: 'geolocation' })
      .then((p) => p.state === 'granted' && locate())
      .catch(() => {});

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.place && !state.loading) renderSummary();
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  // A saved price alert: check it is still on (and renew it now and then).
  if (savedAlert())
    checkAlert()
      .catch(() => {})
      .finally(() => state.place && !state.loading && renderTrend());
}

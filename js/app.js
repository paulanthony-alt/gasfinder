import {
  haversineKm, compass, estimateDrive, formatDistance, formatMinutes,
  convertPrice, tripCost, timeAgo, KM_PER_MI,
} from './geo.js';
import {
  GRADES, SORTS, loadSettings, saveSettings, loadReports, saveReport, clearReport, localeUnits,
} from './store.js';
import { fetchStations, searchPlace, reversePlace } from './stations.js';
import { fetchPrices, mergeStations, applyReports, applyShared, coverageFor, SOURCE_LABEL } from './prices.js';
import { fetchShared, shareReport, sharedEnabled, eiaProxy } from './shared.js';
import { DEMO_PLACE, demoStations, DEMO_AVERAGES } from './demo.js';
import { fetchAverages } from './averages.js';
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
    averages: {}, // EIA weekly area averages, $/gal, by grade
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

  /** The EIA area average for the current grade, in the display unit. */
  function areaAvg() {
    const a = state.averages[state.settings.grade];
    if (!a) return null;
    const week = new Date(`${a.period}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return { ...a, value: convertPrice(a.value, 'gal', volUnit()), currency: 'USD', week };
  }

  /** "12¢ below" / "5¢ above" / "at"; d = price - average. */
  function diffText(d, currency) {
    const abs = Math.abs(d);
    if (abs < 0.005) return 'right at';
    const amt = currency === 'USD' && volUnit() === 'gal' ? `${Math.round(abs * 100)}¢` : money(abs, currency, 2);
    return `${amt} ${d < 0 ? 'below' : 'above'}`;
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
        const cost = price != null ? tripCost({ price, fill, roadKm: drive.roadKm, kmPerUnit }) : null;
        return { s, km, drive, dir: compass(here, s), p, price, currency: p?.currency, cost };
      })
      .filter((r) => r.km <= state.settings.radiusKm * 1.05);

    const priced = rows.filter((r) => r.price != null);
    const unpriced = rows.filter((r) => r.price == null).sort((a, b) => a.km - b.km);
    const by = {
      price: (a, b) => a.price - b.price || a.km - b.km,
      distance: (a, b) => a.km - b.km,
      value: (a, b) => a.cost.total - b.cost.total,
    }[sort];
    rows = sort === 'distance' ? [...rows].sort(by) : [...priced.sort(by), ...unpriced];

    const cheapest = priced.length ? priced.reduce((m, r) => (r.price < m.price ? r : m)) : null;
    const avg = priced.length ? priced.reduce((t, r) => t + r.price, 0) / priced.length : null;
    const bestValue = priced.length ? priced.reduce((m, r) => (r.cost.total < m.cost.total ? r : m)) : null;
    const nearest = rows.length ? rows.reduce((m, r) => (r.km < m.km ? r : m)) : null;
    state.rows = rows;
    state.stats = { cheapest, avg, bestValue, nearest, priced: priced.length, fill };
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
    if (r.price == null) return `<div class="sign empty ${size}"><span class="na">No price</span></div>`;
    const { sym, symFirst, main, tenth } = priceParts(r.price, r.currency);
    return `<div class="sign ${size}" aria-label="${esc(money(r.price, r.currency, 3))} per ${volUnit() === 'gal' ? 'gallon' : 'litre'}">
      ${symFirst ? `<span class="cur">${esc(sym)}</span>` : ''}<span class="num">${esc(main)}</span><sup>${esc(tenth)}</sup>${symFirst ? '' : `<span class="cur after">${esc(sym)}</span>`}
      <span class="per">/${volUnit()}</span></div>`;
  }

  /** Distance line; from a shared link it is measured from the shared station, not the viewer. */
  function distText(r) {
    const d = formatDistance(r.km, units());
    if (state.place.anchor) return r.km < 0.06 ? 'The shared station' : `${d} ${r.dir} of the shared station`;
    return `${d} ${r.dir} · ≈ ${formatMinutes(r.drive.minutes)} drive`;
  }

  function renderSummary() {
    const el = $('#summary');
    if (!state.place || state.loading) return (el.innerHTML = '');
    const { cheapest, avg, bestValue, priced, fill } = state.stats;
    const u = units();
    const gradeLabel = GRADES.find((g) => g.id === state.settings.grade).label.toLowerCase();
    const radius = $('#radius').selectedOptions[0]?.textContent.replace('Within ', '') || formatDistance(state.settings.radiusKm, u);
    if (!state.rows.length) {
      el.innerHTML = `<div class="hero quiet"><p class="lead">No stations within ${esc(radius)} of ${esc(state.place.label)}.</p><p>Try a wider radius.</p></div>`;
      return;
    }
    const aa = areaAvg();
    if (!cheapest) {
      el.innerHTML = `<div class="hero quiet">
        ${aa ? `<span class="kicker">${esc(aa.area)} average ${esc(gradeLabel)}, week of ${esc(aa.week)}</span>
          <span class="hero-main">${priceSign({ price: aa.value, currency: aa.currency }, 'big avg')}
          <span class="hero-txt"><strong>≈ ${esc(money(aa.value * fill, aa.currency, 2))}</strong><span>for a ${fill} ${volUnit()} fill-up at the average price</span></span></span>` : ''}
        <p class="lead">${state.rows.length} stations within ${esc(radius)}, no station prices yet.</p>
        <p>${esc(noPriceHint())}</p></div>`;
      return;
    }
    const save = avg - cheapest.price;
    const vu = volUnit();
    el.innerHTML = `<button type="button" class="hero" data-select="${esc(cheapest.s.id)}">
      <span class="kicker">Cheapest ${esc(gradeLabel)} within ${esc(radius)}</span>
      <span class="hero-main">${priceSign(cheapest, 'big')}
        <span class="hero-txt"><strong>${esc(cheapest.s.name)}</strong>
        <span>${esc(distText(cheapest))}</span></span></span>
      <span class="facts">
        ${aa ? `<span><b>${esc(diffText(cheapest.price - aa.value, cheapest.currency))}</b> the ${esc(aa.area)} average of ${esc(money(aa.value, aa.currency, 3))}/${vu} (${state.demo ? 'sample' : 'EIA'}, week of ${esc(aa.week)})${cheapest.price < aa.value ? ` · ≈ <b>${esc(money((aa.value - cheapest.price) * fill, cheapest.currency, 2))}</b> saved on ${fill} ${vu}` : ''}</span>` : ''}
        ${priced > 2 && save > 0.0005 ? `<span><b>${esc(money(save, cheapest.currency, 2))}/${vu}</b> under the ${priced}-station average · ≈ <b>${esc(money(save * fill, cheapest.currency, 2))}</b> saved on ${fill} ${vu}</span>` : ''}
        ${bestValue && bestValue !== cheapest ? `<span>Best value after driving costs: <b>${esc(bestValue.s.name)}</b>, ${esc(formatDistance(bestValue.km, u))}</span>` : ''}
      </span></button>`;
  }

  function noPriceHint() {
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
    if (Object.keys(state.averages).length) src += ' · Averages: U.S. EIA';
    el.textContent = `${state.rows.length} stations near ${state.place.label} · ${src} · Stations © OpenStreetMap`;
  }

  function renderList() {
    const u = units();
    const cheapestId = state.stats?.cheapest?.s.id;
    const aa = areaAvg();
    $('#list').innerHTML = state.rows
      .map((r, i) => {
        const { s, p } = r;
        const src = p
          ? `${SOURCE_LABEL[p.source] || p.source}${p.at ? ` · ${timeAgo(p.at)}` : ''}${p.count > 1 ? ` · ${p.count} reports today` : ''}`
          : '';
        const dest = `${s.lat.toFixed(6)},${s.lon.toFixed(6)}`;
        const tags = [
          s.id === cheapestId ? '<span class="tag hot">Cheapest</span>' : '',
          s.open === false ? '<span class="tag">Closed now</span>' : '',
          s.hours === '24/7' ? '<span class="tag">24 h</span>' : '',
        ].join('');
        return `<li class="card ${s.id === state.selected ? 'sel' : ''}" data-id="${esc(s.id)}">
          <button type="button" class="card-main" data-select="${esc(s.id)}">
            <span class="rank">${r.price != null || state.settings.sort === 'distance' ? i + 1 : ''}</span>
            ${priceSign(r)}
            <span class="info">
              <span class="name">${esc(s.name)}${tags}</span>
              ${s.address ? `<span class="addr">${esc(s.address)}</span>` : ''}
              <span class="dist">${state.place.anchor ? esc(distText(r)) : `<b>${esc(formatDistance(r.km, u))}</b> ${esc(r.dir)} · ≈ ${esc(formatMinutes(r.drive.minutes))} drive`}</span>
              ${src ? `<span class="src">${esc(src)}${aa && r.price != null ? ` · <span class="${r.price < aa.value - 0.004 ? 'below' : 'above'}">${esc(diffText(r.price - aa.value, r.currency))} avg</span>` : ''}</span>` : ''}
            </span>
          </button>
          <div class="card-actions">
            <a class="btn small" href="https://www.google.com/maps/dir/?api=1&destination=${dest}" target="_blank" rel="noopener">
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
      const cls = ['pin', r.price == null ? 'none' : '', r.s.id === cheapestId ? 'hot' : '', r.s.id === state.selected ? 'sel' : ''].join(' ');
      const label = r.price == null ? '·' : esc(money(r.price, r.currency, r.price < 10 ? 2 : 0));
      return {
        id: r.s.id, lat: r.s.lat, lon: r.s.lon, title: r.s.name,
        html: `<span class="${cls}">${label}</span>`,
        z: r.s.id === state.selected ? 2000 : r.s.id === cheapestId ? 500 : r.price == null ? -100 : 0,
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
        if (rev) Object.assign(place, { label: place.label || rev.label, country: rev.country, region: rev.region });
        renderStatus('Checking prices…');
        await mapReady; // Google's prices are only fetched for a Google map
        const avgFrom = state.settings.eiaKey ? { apiKey: state.settings.eiaKey } : eiaProxy() && { proxy: eiaProxy() };
        const [pr, avg, shared] = await Promise.all([
          fetchPrices(place, state.settings.radiusKm, place.country, state.settings, { googleMap: view?.kind === 'google' }),
          place.country === 'us' && avgFrom
            ? fetchAverages(place, place.region, avgFrom).catch((e) => {
                toast(`Area averages unavailable: ${e.message}`);
                return {};
              })
            : {},
          sharedEnabled()
            ? fetchShared(place, state.settings.radiusKm).catch((e) => {
                toast(`Shared prices unavailable: ${e.message}`);
                return null;
              })
            : null,
        ]);
        state.averages = avg;
        state.sharedOn = !!shared;
        state.stations = applyShared(mergeStations(osm, pr.stations), shared || []);
        state.providers = pr.providers;
        if (pr.errors.length) toast(`Price feed unavailable: ${pr.errors[0]}`);
        else if (pr.notes.length) toast(pr.notes[0]);
      }
      state.loading = false;
      render();
      fitMap();
    } catch (e) {
      state.loading = false;
      state.stations = [];
      render();
      renderStatus(e.message || 'Something went wrong loading stations.', 'err');
    }
  }

  function locate() {
    if (!navigator.geolocation) return renderStatus('This browser cannot share location. Type a city or ZIP instead.', 'err');
    $('#welcome').hidden = true;
    document.body.classList.add('has-place');
    renderSkeleton();
    renderStatus('Getting your location…');
    navigator.geolocation.getCurrentPosition(
      (pos) => load({ lat: pos.coords.latitude, lon: pos.coords.longitude, label: '', country: '' }),
      (err) => {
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
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 5 * 60 * 1000 },
    );
  }

  // ---------- dialogs ----------
  let reportTarget = null;
  function openReport(id) {
    const r = state.rows.find((x) => x.s.id === id);
    if (!r) return;
    reportTarget = r;
    const grade = GRADES.find((g) => g.id === state.settings.grade);
    const currency = r.currency || (state.demo ? 'USD' : currencyFor(state.place.country));
    $('#report-station').textContent = `${r.s.name}${r.s.address ? ' · ' + r.s.address : ''}`;
    $('#report-grade-label').textContent = `${grade.label} price`;
    $('#report-currency').textContent = priceParts(1, currency).sym;
    $('#report-unit').textContent = `/${volUnit()}`;
    // Google's prices are shown, never copied into a report.
    $('#report-value').value = r.price != null && r.p?.source !== 'google' ? r.price.toFixed(3) : '';
    $('#report-clear').hidden = !state.reports[id]?.[state.settings.grade];
    $('#report').dataset.currency = currency;
    $('#report-note').textContent = sharing()
      ? 'Shared with everyone using Gasfinder, with the station and the time. Nothing about you is shared. The newest report is shown, so to fix a mistake, save the right price.'
      : 'Saved on this device and shown as “Your report”, with the time you entered it.';
    $('#report').showModal();
    $('#report-value').select();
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
    const t = e.target.closest('[data-grade],[data-sort],[data-select],[data-report],[data-share],[data-close],#measure');
    if (!t) return;
    if (t.dataset.grade) update({ grade: t.dataset.grade });
    else if (t.dataset.sort) update({ sort: t.dataset.sort });
    else if (t.dataset.select) select(t.dataset.select);
    else if (t.dataset.report) openReport(t.dataset.report);
    else if (t.dataset.share) shareStation(t.dataset.share);
    else if (t.id === 'measure') locate();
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

  $('#report-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const value = parseFloat($('#report-value').value);
    if (!reportTarget || !(value > 0)) return;
    state.reports = saveReport(reportTarget.s.id, state.settings.grade, {
      value, unit: volUnit(), currency: $('#report').dataset.currency, at: Date.now(),
    });
    $('#report').close();
    render();
    const target = reportTarget;
    select(target.s.id, { scroll: true, fly: false });
    if (!sharing()) return toast('Price saved');
    toast('Price saved. Sharing…');
    shareReport({ station: target.s, grade: state.settings.grade, value, unit: volUnit(), currency: $('#report').dataset.currency })
      .then((r) => toast(r === 'queued' ? 'Saved. It will be shared when the connection is back.' : 'Price shared. Thanks!'))
      .catch((err) => toast(`Saved on this device only: ${err.message}`));
  });
  $('#report-clear').addEventListener('click', () => {
    state.reports = clearReport(reportTarget.s.id, state.settings.grade);
    $('#report').close();
    render();
    toast('Your price was removed');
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
  if (location.hash === '#demo') load({ ...DEMO_PLACE }, { demo: true });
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

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

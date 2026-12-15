// Settings and user-reported prices, kept in localStorage.
// Storage can be missing (private mode) or throw: everything degrades to defaults.

const KEY_SETTINGS = 'gf.settings.v1';
const KEY_REPORTS = 'gf.reports.v1';

const read = (k, fallback) => {
  try {
    const v = JSON.parse(localStorage.getItem(k));
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* ignore */
  }
};

export const GRADES = [
  { id: 'regular', label: 'Regular' },
  { id: 'midgrade', label: 'Mid' },
  { id: 'premium', label: 'Premium' },
  { id: 'diesel', label: 'Diesel' },
];

export const SORTS = [
  { id: 'price', label: 'Cheapest' },
  { id: 'distance', label: 'Nearest' },
  { id: 'value', label: 'Best value' },
];

/** Guess US units from the browser locale; everyone else gets metric. */
export function localeUnits(lang = navigator.language || 'en-US') {
  return /-(US|LR|MM)$/i.test(lang) ? 'us' : 'metric';
}

export const DEFAULTS = {
  grade: 'regular',
  sort: 'price',
  radiusKm: 8,
  units: 'auto', // 'auto' | 'us' | 'metric'
  fillUs: 12, // gallons
  fillMetric: 45, // litres
  mpg: 28,
  l100: 8.5,
  tankerkoenigKey: '',
  eiaKey: '',
  share: true, // share my reports, when shared prices are set up
};

export function loadSettings() {
  return { ...DEFAULTS, ...read(KEY_SETTINGS, {}) };
}

export function saveSettings(s) {
  write(KEY_SETTINGS, s);
}

/** reports: { [stationId]: { [grade]: { value, unit, currency, at } } } */
export function loadReports() {
  return read(KEY_REPORTS, {});
}

export function saveReport(stationId, grade, report) {
  const all = loadReports();
  all[stationId] = { ...(all[stationId] || {}), [grade]: report };
  write(KEY_REPORTS, all);
  return all;
}

export function clearReport(stationId, grade) {
  const all = loadReports();
  if (all[stationId]) {
    delete all[stationId][grade];
    if (!Object.keys(all[stationId]).length) delete all[stationId];
  }
  write(KEY_REPORTS, all);
  return all;
}

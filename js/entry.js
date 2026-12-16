// Entering prices quickly, and catching typos before they are shared.

// Currencies whose fuel prices are a few units (3.499 $/gal, 1.859 €/L), so
// "3499" can only mean 3.499.
const AUTO_DECIMAL = ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'CHF'];

/**
 * What someone typed, as a price: { value, auto } or null if it isn't one.
 * Typed without a point, 3 or 4 digits get one after the first digit, as on
 * the sign: "3499" → 3.499, "349" → 3.49 (auto: true). A decimal comma works.
 */
export function parsePrice(raw, currency) {
  let t = String(raw ?? '')
    .trim()
    .replace(/[\s$€£¢]/g, '')
    .replace(',', '.');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  let auto = false;
  if (!t.includes('.') && t.length >= 3 && t.length <= 4 && AUTO_DECIMAL.includes(currency)) {
    t = `${t[0]}.${t.slice(1)}`;
    auto = true;
  }
  const value = Math.round(parseFloat(t) * 1000) / 1000;
  return value > 0 && value < 1000 ? { value, auto } : null;
}

/**
 * Prices that look like typos, so the app can ask once before saving.
 * entries: { grade: value }; avg: { grade: area average in the same currency and unit }.
 * Returns { grade: { kind: 'avg', avg } | { kind: 'range' } | { kind: 'order' } }.
 */
export function checkPrices(entries, { avg = {}, currency, unit } = {}) {
  const out = {};
  for (const [grade, v] of Object.entries(entries)) {
    const a = avg[grade];
    if (a > 0 && Math.abs(v - a) > 0.3 * a) out[grade] = { kind: 'avg', avg: a };
    else if (!a && currency === 'USD' && unit === 'gal' && (v < 1.5 || v > 9)) out[grade] = { kind: 'range' };
  }
  // Mid and premium cost more than regular; a lower one usually means the rows got mixed up.
  const reg = entries.regular;
  if (reg != null)
    for (const g of ['midgrade', 'premium']) if (entries[g] != null && entries[g] < reg && !out[g]) out[g] = { kind: 'order' };
  return out;
}

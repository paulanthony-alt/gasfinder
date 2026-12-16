// Turn Google Places API (New) results into Gasfinder stations.
// Only stations that have at least one price are returned: the station list
// itself comes from OpenStreetMap, Google adds the prices.

const GRADE = { REGULAR_UNLEADED: 'regular', MIDGRADE: 'midgrade', PREMIUM: 'premium', DIESEL: 'diesel' };

/** Google's Money ({ currencyCode, units, nanos }) as a number, or null. */
export function moneyValue(m) {
  if (!m) return null;
  const v = Number(m.units || 0) + Number(m.nanos || 0) / 1e9;
  return Number.isFinite(v) && v > 0 ? Math.round(v * 1000) / 1000 : null;
}

export function toStations(places) {
  const out = [];
  for (const p of places || []) {
    const lat = p.location?.latitude;
    const lon = p.location?.longitude;
    if (!p.id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const prices = {};
    for (const f of p.fuelOptions?.fuelPrices || []) {
      const grade = GRADE[f.type];
      const value = moneyValue(f.price);
      if (!grade || value == null || f.price.currencyCode !== 'USD') continue;
      const at = Date.parse(f.updateTime);
      prices[grade] = { value, unit: 'gal', currency: 'USD', source: 'google', at: Number.isFinite(at) ? at : null };
    }
    if (!Object.keys(prices).length) continue;
    out.push({
      id: `g:${p.id}`,
      name: p.displayName?.text || 'Gas station',
      address: String(p.formattedAddress || '').replace(/,\s*USA$/, ''),
      lat,
      lon,
      prices,
    });
  }
  return out;
}

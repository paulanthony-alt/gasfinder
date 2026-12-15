// Sample data so the app can be tried anywhere, without location or network.
// Every price here is made up and is labelled "Sample" in the interface.

export const DEMO_PLACE = { lat: 39.9612, lon: -82.9988, label: 'Sample area', country: 'us' };

const NAMES = [
  'Corner Fuel', 'Northside Gas', 'Riverside Fuel Stop', 'Main St. Gas & Go', 'Lakeview Fuel',
  'Express Pump', 'Hilltop Gas', 'Park Avenue Fuel', 'Valley Fuel Mart', 'Crossroads Gas',
  'Oak Street Station', 'Midtown Fuel', 'Westgate Gas', 'Eastside Pump & Go', 'Station 9',
  'Harbor Fuel', 'Maple Gas', 'Sunset Fuel Center',
];
const STREETS = ['Main St', 'Broad St', 'High St', 'Oak Ave', 'Park Rd', 'Lake Dr', 'Cleveland Ave', 'Livingston Ave'];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

export function demoStations({ lat, lon }, radiusKm) {
  const r = rng(42);
  const now = Date.now();
  return NAMES.map((name, i) => {
    const dist = radiusKm * (0.08 + 0.92 * Math.sqrt(r()));
    const ang = r() * 2 * Math.PI;
    const dLat = (dist / 111.32) * Math.cos(ang);
    const dLon = (dist / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.sin(ang);
    const base = 2.89 + r() * 0.6;
    const at = now - Math.round(r() * 30) * 3600 * 1000;
    const p = (v) => ({ value: +(v + 0.009).toFixed(3), unit: 'gal', currency: 'USD', source: 'demo', at });
    const prices = { regular: p(base), midgrade: p(base + 0.4 + r() * 0.1), premium: p(base + 0.75 + r() * 0.2) };
    const diesel = r() > 0.3;
    if (diesel) prices.diesel = p(base + 0.55 + r() * 0.3);
    return {
      id: `demo:${i}`,
      name,
      brand: '',
      lat: lat + dLat,
      lon: lon + dLon,
      address: `${100 + Math.floor(r() * 3800)} ${STREETS[i % STREETS.length]}`,
      hours: r() > 0.5 ? '24/7' : '',
      diesel,
      prices,
    };
  });
}

/** Sample area averages, shaped like the EIA ones. */
export const DEMO_AVERAGES = () => {
  const d = new Date(Date.now() - 2 * 86400 * 1000);
  const period = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const a = (value) => ({ value, area: 'Sample area', period });
  return { regular: a(3.149), midgrade: a(3.599), premium: a(3.949), diesel: a(3.719) };
};

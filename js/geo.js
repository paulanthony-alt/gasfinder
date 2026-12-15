// Distance, drive-time and unit helpers. Pure functions, no DOM.

export const KM_PER_MI = 1.609344;
export const L_PER_GAL = 3.785411784;

// Roads are rarely straight: on a typical street grid the driving distance
// is about 1.2–1.4x the straight-line distance.
export const ROAD_FACTOR = 1.3;

const rad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in km between {lat, lon} points. */
export function haversineKm(a, b) {
  const R = 6371.0088;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass direction (N, NE, …) from a to b. */
export function compass(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
}

/**
 * Approximate drive from a straight-line distance: road distance and minutes.
 * Short hops are city streets, longer ones get on faster roads.
 */
export function estimateDrive(straightKm) {
  const roadKm = straightKm * ROAD_FACTOR;
  const kmh = roadKm < 3 ? 28 : roadKm < 12 ? 40 : 60;
  return { roadKm, minutes: Math.max(1, Math.round((roadKm / kmh) * 60)) };
}

export function formatDistance(km, units) {
  if (units === 'us') {
    const mi = km / KM_PER_MI;
    if (mi < 0.1) return `${Math.round(mi * 5280)} ft`;
    return `${mi < 10 ? mi.toFixed(1) : Math.round(mi)} mi`;
  }
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

export function formatMinutes(min) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Convert a price per `from` volume unit to per `to` unit ('L' or 'gal'). */
export function convertPrice(value, from, to) {
  if (from === to) return value;
  return from === 'L' ? value * L_PER_GAL : value / L_PER_GAL;
}

/**
 * Total cost of filling up at a station, counting the fuel burned to get there
 * and back. `efficiency` is km per volume unit.
 */
export function tripCost({ price, fill, roadKm, kmPerUnit }) {
  const tripFuel = (2 * roadKm) / kmPerUnit;
  return { total: price * (fill + tripFuel), tripFuel, tripCost: price * tripFuel };
}

export function timeAgo(ts, now = Date.now()) {
  if (!ts) return '';
  const s = Math.max(0, (now - ts) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 1.5) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

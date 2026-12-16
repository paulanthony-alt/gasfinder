// Which published average applies to a place, most local first.
//
// Used by the app and by the sync-averages edge function. Keep this file and
// supabase/functions/_shared/areas.js identical: a test checks.
//
// Sources, all free:
//   EIA weekly retail prices: 10 metro areas, 9 states, 7 regions (PADDs), US.
//     Metro areas are defined by county: eia.gov/petroleum/gasdiesel/gas_nyc_counties.php
//   NYSERDA (data.ny.gov nqur-w4p7): weekly regular-gas averages for 16 New York
//     regions. They come out about two weeks late, so the app uses each
//     region's usual gap from the state average (steady week to week) on top
//     of EIA's newer New York State figure. Those areas are coded 'NY-<region>'.

export const PRODUCTS = { regular: 'EPMR', midgrade: 'EPMM', premium: 'EPMP', diesel: 'EPD2D' };

/** States with their own EIA series. */
export const STATES = ['CA', 'CO', 'FL', 'MA', 'MN', 'NY', 'OH', 'TX', 'WA'];

/** EIA metro areas: code, name, centre (used only when a place's county is unknown), counties as 'ST:County'. */
export const CITIES = [
  ['Y05LA', 'Los Angeles', 34.05, -118.24, ['CA:Los Angeles', 'CA:Orange', 'CA:Ventura']], // also parts of San Bernardino and Riverside
  ['Y05SF', 'San Francisco', 37.77, -122.42, ['CA:Alameda', 'CA:Contra Costa', 'CA:Marin', 'CA:San Francisco', 'CA:San Mateo']],
  ['Y35NY', 'New York City metro', 40.71, -74.01, [
    'NJ:Bergen', 'NY:Bronx', 'NJ:Essex', 'CT:Fairfield', 'NJ:Hudson', 'NJ:Hunterdon', 'NY:Kings', 'NJ:Middlesex',
    'NJ:Monmouth', 'NJ:Morris', 'NY:Nassau', 'NY:New York', 'NJ:Ocean', 'NY:Orange', 'NJ:Passaic', 'NY:Putnam',
    'NY:Queens', 'NY:Richmond', 'NY:Rockland', 'NJ:Somerset', 'NY:Suffolk', 'NJ:Sussex', 'NJ:Union', 'NY:Westchester',
  ]], // Fairfield County without Shelton, plus Bridgewater and New Milford in Litchfield County: see ctInNycMetro
  ['Y44HO', 'Houston', 29.76, -95.37, ['TX:Brazoria', 'TX:Chambers', 'TX:Fort Bend', 'TX:Galveston', 'TX:Harris', 'TX:Liberty', 'TX:Montgomery', 'TX:Waller']],
  ['Y48SE', 'Seattle', 47.61, -122.33, ['WA:King', 'WA:Pierce', 'WA:Snohomish']],
  ['YBOS', 'Boston', 42.36, -71.06, ['MA:Essex', 'MA:Middlesex', 'MA:Norfolk', 'MA:Plymouth', 'NH:Rockingham', 'NH:Strafford', 'MA:Suffolk']],
  ['YCLE', 'Cleveland', 41.5, -81.69, ['OH:Cuyahoga', 'OH:Geauga', 'OH:Lake', 'OH:Lorain', 'OH:Medina']],
  ['YDEN', 'Denver', 39.74, -104.99, ['CO:Adams', 'CO:Arapahoe', 'CO:Broomfield', 'CO:Clear Creek', 'CO:Denver', 'CO:Douglas', 'CO:Elbert', 'CO:Gilpin', 'CO:Jefferson', 'CO:Park']],
  ['YMIA', 'Miami', 25.76, -80.19, ['FL:Broward', 'FL:Miami-Dade', 'FL:Palm Beach']],
  ['YORD', 'Chicago', 41.88, -87.63, ['IL:Cook', 'IL:DuPage', 'IL:Kane', 'IL:Lake', 'IN:Lake', 'IL:McHenry', 'IN:Porter', 'IL:Will']], // also parts of Grundy and Kendall
];

/** EIA regions (PADDs) by state. */
export const PADD = {
  R1X: ['New England', 'CT ME MA NH RI VT'],
  R1Y: ['Central Atlantic', 'DE DC MD NJ NY PA'],
  R1Z: ['Lower Atlantic', 'FL GA NC SC VA WV'],
  R20: ['Midwest', 'IL IN IA KS KY MI MN MO NE ND SD OH OK TN WI'],
  R30: ['Gulf Coast', 'AL AR LA MS NM TX'],
  R40: ['Rocky Mountain', 'CO ID MT UT WY'],
  R50: ['West Coast', 'AK AZ CA HI NV OR WA'],
};

/** NYSERDA regions: dataset column prefix → name, New York counties. */
export const NY_REGIONS = {
  albany: ['Albany area', ['Albany', 'Rensselaer', 'Saratoga', 'Schenectady']],
  batavia: ['Batavia area', ['Genesee']],
  binghamton: ['Binghamton area', ['Broome']],
  buffalo: ['Buffalo area', ['Erie', 'Niagara']],
  dutchess: ['Dutchess–Putnam', ['Dutchess', 'Putnam']],
  elmira: ['Elmira area', ['Chemung']],
  glens_falls: ['Glens Falls area', ['Warren', 'Washington']],
  ithaca: ['Ithaca area', ['Tompkins']],
  kingston: ['Kingston area', ['Ulster']],
  nassau: ['Long Island', ['Nassau', 'Suffolk']],
  new_york_city: ['New York City', ['Bronx', 'Kings', 'New York', 'Queens', 'Richmond']],
  rochester: ['Rochester area', ['Monroe']],
  syracuse: ['Syracuse area', ['Onondaga']],
  utica: ['Utica area', ['Oneida']],
  watertown: ['Watertown area', ['Jefferson']],
  white_plains: ['Westchester', ['Westchester']],
};

/** Every EIA area code the app can use. */
export const EIA_AREAS = [...CITIES.map((c) => c[0]), ...STATES.map((s) => `S${s}`), ...Object.keys(PADD), 'NUS'];

const STATE_NAMES = { CA: 'California', CO: 'Colorado', FL: 'Florida', MA: 'Massachusetts', MN: 'Minnesota', NY: 'New York State', OH: 'Ohio', TX: 'Texas', WA: 'Washington' };

/** A readable name for an area code. */
export function areaName(code) {
  if (code === 'NUS') return 'US';
  if (code.startsWith('NY-')) return NY_REGIONS[code.slice(3)]?.[0] || code;
  if (PADD[code]) return PADD[code][0];
  const city = CITIES.find((c) => c[0] === code);
  if (city) return city[1];
  if (/^S[A-Z]{2}$/.test(code)) return STATE_NAMES[code.slice(1)] || code.slice(1);
  return code;
}

/** 'Fairfield County' → 'Fairfield', 'City and County of Denver' → 'Denver'. */
export function normCounty(name) {
  return String(name || '')
    .replace(/^(City and County|City|County) of\s+/i, '')
    .replace(/\s+(County|Parish|Borough)$/i, '')
    .replace(/^Du\s?Page$/i, 'DuPage')
    .trim();
}

// Connecticut: EIA's NYC metro has Fairfield County except Shelton, plus
// Bridgewater and New Milford. Since 2022 Connecticut's county equivalents are
// planning regions, and maps may name either, so towns decide when known.
const CT_NYC_TOWNS = [
  'Bethel', 'Bridgeport', 'Bridgewater', 'Brookfield', 'Danbury', 'Darien', 'Easton', 'Fairfield', 'Greenwich',
  'Monroe', 'New Canaan', 'New Fairfield', 'New Milford', 'Newtown', 'Norwalk', 'Redding', 'Ridgefield', 'Sherman',
  'Stamford', 'Stratford', 'Trumbull', 'Weston', 'Westport', 'Wilton',
];
const CT_NYC_REGIONS = ['Western Connecticut Planning Region', 'Greater Bridgeport Planning Region'];

function ctInNycMetro(county, towns) {
  if (towns.includes('Shelton')) return false;
  if (towns.some((t) => CT_NYC_TOWNS.includes(t))) return true;
  if (CT_NYC_REGIONS.includes(county)) return true;
  return county === 'Fairfield';
}

function km(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/**
 * Area codes for a place, most local first, ending with the US.
 * place: { lat, lon, region: 'NY', county: 'Nassau County', towns: ['Hempstead'] }
 */
export function areasFor(place) {
  const st = place.region || '';
  const county = normCounty(place.county);
  const towns = (place.towns || []).filter(Boolean);
  const out = [];
  if (st === 'NY' && county) {
    const key = Object.keys(NY_REGIONS).find((k) => NY_REGIONS[k][1].includes(county));
    if (key) out.push(`NY-${key}`);
  }
  let city = null;
  if (st === 'CT') city = ctInNycMetro(county, towns) ? 'Y35NY' : null;
  else if (county && st) city = CITIES.find((c) => c[4].includes(`${st}:${county}`))?.[0] || null;
  else city = CITIES.find((c) => km(place, { lat: c[2], lon: c[3] }) < 40)?.[0] || null;
  if (city) out.push(city);
  if (STATES.includes(st)) out.push(`S${st}`);
  const padd = Object.keys(PADD).find((k) => PADD[k][1].split(' ').includes(st));
  if (padd) out.push(padd);
  out.push('NUS');
  return out;
}

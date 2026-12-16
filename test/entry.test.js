import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePrice, checkPrices } from '../js/entry.js';

test('typing a price: digits as on the sign, a point or a comma', () => {
  assert.deepEqual(parsePrice('3499', 'USD'), { value: 3.499, auto: true });
  assert.deepEqual(parsePrice('349', 'USD'), { value: 3.49, auto: true });
  assert.deepEqual(parsePrice('3.499', 'USD'), { value: 3.499, auto: false });
  assert.deepEqual(parsePrice(' $3.49 ', 'USD'), { value: 3.49, auto: false });
  assert.deepEqual(parsePrice('1,859', 'EUR'), { value: 1.859, auto: false });
  assert.deepEqual(parsePrice('1859', 'EUR'), { value: 1.859, auto: true });
  assert.deepEqual(parsePrice('3.', 'USD'), { value: 3, auto: false });
  assert.deepEqual(parsePrice('4', 'USD'), { value: 4, auto: false }); // short: taken as is, the check flags it
  // Currencies with bigger numbers are never shifted.
  assert.deepEqual(parsePrice('245', 'MXN'), { value: 245, auto: false });
  assert.equal(parsePrice('2459', 'MXN'), null); // over the database's limit
  assert.deepEqual(parsePrice('175', 'JPY'), { value: 175, auto: false });
  for (const bad of ['', 'abc', '3.4.9', '-3', '0', '3,49,9', '12345678'])
    assert.equal(parsePrice(bad, 'USD'), null, bad);
});

test('likely typos: far from the area average, outside the US range, grades mixed up', () => {
  const avg = { regular: 3.43, premium: 4.4 };
  assert.deepEqual(checkPrices({ regular: 3.299, premium: 4.199 }, { avg, currency: 'USD', unit: 'gal' }), {});
  assert.deepEqual(checkPrices({ regular: 34.99 }, { avg, currency: 'USD', unit: 'gal' }), { regular: { kind: 'avg', avg: 3.43 } });
  assert.deepEqual(checkPrices({ regular: 4.4 }, { avg, currency: 'USD', unit: 'gal' }), {}); // 97¢ above: within 30%
  assert.deepEqual(checkPrices({ diesel: 0.499 }, { avg, currency: 'USD', unit: 'gal' }), { diesel: { kind: 'range' } });
  assert.deepEqual(checkPrices({ regular: 3.499, midgrade: 3.299, premium: 4.299 }, { avg, currency: 'USD', unit: 'gal' }), { midgrade: { kind: 'order' } });
  assert.deepEqual(checkPrices({ regular: 1.859 }, { currency: 'EUR', unit: 'L' }), {}); // no average, not the US
});

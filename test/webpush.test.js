import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, vapidAuth, endpointOk, keysOk, b64uDecode, b64uEncode } from '../supabase/functions/_shared/webpush.js';
import { decrypt, browserKeys } from './push-helpers.js';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

// RFC 8291 section 5: the worked example.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

test('encrypt reproduces the RFC 8291 example byte for byte', async () => {
  const out = await encrypt(RFC.plaintext, { p256dh: RFC.uaPublic, auth: RFC.auth }, { salt: RFC.salt, asPublic: RFC.asPublic, asPrivate: RFC.asPrivate });
  assert.equal(b64uEncode(out), RFC.body);
});

test('the RFC example decrypts with the browser key', async () => {
  const uaPublic = b64uDecode(RFC.uaPublic);
  const jwk = { kty: 'EC', crv: 'P-256', x: b64uEncode(uaPublic.slice(1, 33)), y: b64uEncode(uaPublic.slice(33)), d: RFC.uaPrivate };
  const uaPrivateKey = await subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  assert.equal(await decrypt(b64uDecode(RFC.body), { uaPublic, uaPrivateKey, auth: b64uDecode(RFC.auth) }), RFC.plaintext);
});

test('fresh keys and salt each time, and the browser can read it', async () => {
  const k = await browserKeys();
  const a = await encrypt('{"title":"Regular $3.19"}', k.keys);
  const b = await encrypt('{"title":"Regular $3.19"}', k.keys);
  assert.notEqual(b64uEncode(a), b64uEncode(b));
  assert.equal(await decrypt(a, k), '{"title":"Regular $3.19"}');
  await assert.rejects(encrypt('x'.repeat(3001), k.keys), /too long/);
});

test('VAPID header: an ES256 token for the push service origin that verifies', async () => {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = b64uEncode(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
  const privateKey = (await subtle.exportKey('jwk', pair.privateKey)).d;
  const h = await vapidAuth('https://fcm.googleapis.com/fcm/send/abc:def', { publicKey, privateKey, subject: 'https://example.org/' }, 1_700_000_000_000);
  const [, token, k] = h.match(/^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/);
  assert.equal(k, publicKey);
  const [head, claims, sig] = token.split('.');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64uDecode(head))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(b64uDecode(claims))), { aud: 'https://fcm.googleapis.com', exp: 1_700_043_200, sub: 'https://example.org/' });
  assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, b64uDecode(sig), enc.encode(`${head}.${claims}`)));
});

test('only the browsers’ push services are allowed as endpoints', () => {
  for (const ok of [
    'https://fcm.googleapis.com/fcm/send/dXk:APA91b',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAA',
    'https://web.push.apple.com/QGuQyavXutnMWLiY',
    'https://wns2-bl2p.notify.windows.com/w/?token=BQYAAA',
  ])
    assert.ok(endpointOk(ok), ok);
  for (const bad of [
    'http://fcm.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com:8443/fcm/send/x',
    'https://user@fcm.googleapis.com/fcm/send/x',
    'https://evil.example/fcm.googleapis.com',
    'https://fcm.googleapis.com.evil.example/x',
    'https://push.apple.com.evil.example/x',
    'https://notify.windows.com/x',
    'https://169.254.169.254/latest',
    `https://fcm.googleapis.com/${'x'.repeat(1000)}`,
    null,
    42,
  ])
    assert.equal(endpointOk(bad), false, String(bad));
});

test('subscription keys are checked', async () => {
  const { keys } = await browserKeys();
  assert.ok(keysOk(keys));
  assert.equal(keysOk({ ...keys, auth: b64uEncode(new Uint8Array(8)) }), false);
  assert.equal(keysOk({ ...keys, p256dh: b64uEncode(new Uint8Array(65)) }), false); // not a point (no 0x04)
  assert.equal(keysOk({ ...keys, p256dh: 'not base64url!' }), false);
  assert.equal(keysOk(null), false);
});

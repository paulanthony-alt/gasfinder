// Web Push from the server with nothing but WebCrypto, so it runs the same in
// Supabase (Deno) and in the Node unit tests:
//   * message encryption: RFC 8291 (aes128gcm content coding, RFC 8188)
//   * sign-in to the push service: VAPID, RFC 8292 (an ES256 JSON Web Token)
// No third-party push service and no account: browsers' own push services
// (Google FCM, Mozilla, Apple, Microsoft) deliver Web Push for free.

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

export function b64uEncode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64uDecode(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('not base64url');
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) out.set(p, (i += p.length) - p.length);
  return out;
};

async function hmac(key, data) {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, data));
}

/** A P-256 key as JWK, from its 65-byte public point and (optionally) its 32-byte private value. */
function jwk(publicRaw, privateB64u) {
  if (publicRaw.length !== 65 || publicRaw[0] !== 4) throw new Error('bad P-256 public key');
  return {
    kty: 'EC',
    crv: 'P-256',
    x: b64uEncode(publicRaw.slice(1, 33)),
    y: b64uEncode(publicRaw.slice(33, 65)),
    ...(privateB64u ? { d: privateB64u } : {}),
    ext: true,
  };
}

/** A browser's push subscription keys are well formed: p256dh a P-256 point, auth 16 bytes. */
export function keysOk(keys) {
  try {
    const p = b64uDecode(keys?.p256dh);
    return p.length === 65 && p[0] === 4 && b64uDecode(keys?.auth).length === 16;
  } catch {
    return false;
  }
}

// The push services of the browsers that support Web Push. The server only
// ever sends to these hosts, so a saved "subscription" can't point it elsewhere.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge on Android, Samsung Internet, Opera, Brave
  /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, // Firefox
  /^([a-z0-9-]+\.)*push\.apple\.com$/, // Safari, and Home Screen apps on iPhone and iPad
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge on Windows
];

export function endpointOk(url) {
  if (typeof url !== 'string' || url.length > 1000) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && PUSH_HOSTS.some((r) => r.test(u.hostname));
  } catch {
    return false;
  }
}

/**
 * Encrypts a message for one subscription (RFC 8291 section 3, one record).
 * `fixed` is for the RFC's test vector only: { salt, asPublic, asPrivate } (base64url).
 */
export async function encrypt(plaintext, { p256dh, auth }, fixed) {
  const uaPublic = b64uDecode(p256dh);
  const authSecret = b64uDecode(auth);
  const data = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext;
  if (data.length > 3000) throw new Error('message too long');

  let asPublic, asPrivateKey;
  if (fixed) {
    asPublic = b64uDecode(fixed.asPublic);
    asPrivateKey = await subtle.importKey('jwk', jwk(asPublic, fixed.asPrivate), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  } else {
    const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asPublic = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
    asPrivateKey = pair.privateKey;
  }
  const salt = fixed ? b64uDecode(fixed.salt) : globalThis.crypto.getRandomValues(new Uint8Array(16));

  const uaKey = await subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivateKey, 256));

  // HKDF steps, written out: extract with auth_secret, expand to the IKM;
  // then extract with the salt and expand to the content key and nonce.
  const prkKey = await hmac(authSecret, ecdhSecret);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, Uint8Array.of(1)));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), Uint8Array.of(1)))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), Uint8Array.of(1)))).slice(0, 12);

  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const padded = concat(data, Uint8Array.of(2)); // 0x02: the last (and only) record
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, padded));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, Uint8Array.of(asPublic.length), asPublic, ciphertext);
}

/** The Authorization header that signs a request in to the endpoint's push service. */
export async function vapidAuth(endpoint, { publicKey, privateKey, subject }, now = Date.now()) {
  const pub = b64uDecode(publicKey);
  const key = await subtle.importKey('jwk', jwk(pub, privateKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => b64uEncode(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  // WebCrypto's ECDSA signature is already r || s, the form a JWT uses.
  const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${b64uEncode(sig)}, k=${publicKey}`;
}

/**
 * Sends one message. Returns the push service's HTTP status: 201 means
 * accepted; 404 and 410 mean the subscription is gone and should be deleted.
 */
export async function sendPush(subscription, message, vapid, { fetchImpl = fetch, ttl = 86400, topic, urgency = 'normal', now } = {}) {
  if (!endpointOk(subscription.endpoint)) throw new Error('push endpoint not allowed');
  const body = await encrypt(JSON.stringify(message), subscription.keys);
  const res = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuth(subscription.endpoint, vapid, now),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: urgency,
      ...(topic ? { Topic: topic } : {}),
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  await res.body?.cancel?.();
  return res.status;
}

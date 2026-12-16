// Makes the key pair for price alerts (Web Push "VAPID" keys). Run once:
//   node scripts/vapid-keys.mjs
// Put the public key in js/config.js (PUSH.publicKey) and both keys in
// Supabase as Edge Function secrets VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.
// Keep the private key out of the code and out of chat.
const b64u = (b) => Buffer.from(b).toString('base64url');
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
console.log(`VAPID_PUBLIC_KEY=${b64u(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))}`);
console.log(`VAPID_PRIVATE_KEY=${(await crypto.subtle.exportKey('jwk', pair.privateKey)).d}`);

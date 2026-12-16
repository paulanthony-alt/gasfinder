// Price-drop alerts by Web Push: the browser side. The alerts edge function
// (supabase/functions/alerts) keeps the alert and sends the messages; sw.js
// shows them. One alert per browser.

import { PUSH } from './config.js';
import { sharedEnabled, deviceId, callFunction } from './shared.js';

const KEY = 'gf.alert.v1';
const RENEW_MS = 30 * 86400000; // the server forgets alerts not saved for 180 days

export const alertsEnabled = () => sharedEnabled() && !!PUSH.publicKey;

/**
 * Whether this browser can get alerts: 'ok'; 'home' (iPhone and iPad: only
 * from the Home Screen app); 'denied' (blocked in site settings); or 'none'.
 */
export function pushSupport() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (ios && !standalone) return 'home';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'none';
  if (Notification.permission === 'denied') return 'denied';
  return 'ok';
}

export function savedAlert() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || null;
  } catch {
    return null;
  }
}

function keep(a) {
  try {
    if (a) localStorage.setItem(KEY, JSON.stringify(a));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: the server still has it */
  }
}

const keyBytes = () => {
  const s = atob(PUSH.publicKey.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const sameKey = (buf) => {
  if (!buf) return true;
  const a = new Uint8Array(buf);
  const b = keyBytes();
  return a.length === b.length && a.every((x, i) => x === b[i]);
};

async function pushManager() {
  await navigator.serviceWorker.register('sw.js');
  return (await navigator.serviceWorker.ready).pushManager;
}

/** This browser's push subscription for the app; with create, asks for permission and makes one. */
async function subscription(create) {
  const pm = await pushManager();
  let sub = await pm.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey)) {
    await sub.unsubscribe(); // made with an older key
    sub = null;
  }
  if (!sub && create) {
    if (Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted')
        throw new Error(
          p === 'denied'
            ? 'Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.'
            : 'Notifications weren’t allowed, so the alert is off.',
        );
    }
    sub = await pm.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes() });
  }
  return sub;
}

const fields = (a) => ({
  lat: a.lat,
  lon: a.lon,
  place: a.place,
  radiusKm: a.radiusKm,
  grade: a.grade,
  threshold: a.threshold,
  unit: a.unit,
  currency: a.currency,
  area: a.area,
});

/** Turns the alert on, or changes it. Returns the server's answer ({ alert, pushed, areaNow }). */
export async function saveAlert(opts, { quiet = false } = {}) {
  const sub = await subscription(true);
  const res = await callFunction('alerts', { action: 'save', quiet, subscription: sub.toJSON(), device: deviceId(), ...fields(opts) });
  keep({ ...res.alert, endpoint: sub.endpoint });
  return res;
}

/** Turns the alert off: deletes it on the server and stops this browser's push address. */
export async function removeAlert() {
  const sub = await subscription(false).catch(() => null);
  const endpoint = sub?.endpoint || savedAlert()?.endpoint;
  if (endpoint) await callFunction('alerts', { action: 'delete', endpoint });
  keep(null);
  await sub?.unsubscribe().catch(() => {});
}

/**
 * On start: whether the alert is still on. Moves it to a new push address if
 * the browser changed it, and renews it quietly once a month.
 */
export async function checkAlert() {
  const a = savedAlert();
  if (!a || !alertsEnabled() || pushSupport() !== 'ok') return a;
  const sub = await subscription(false);
  if (!sub) {
    callFunction('alerts', { action: 'delete', endpoint: a.endpoint }).catch(() => {});
    keep(null);
    return null;
  }
  if (sub.endpoint !== a.endpoint) {
    callFunction('alerts', { action: 'delete', endpoint: a.endpoint }).catch(() => {});
    return (await saveAlert(a, { quiet: true })).alert;
  }
  const res = await callFunction('alerts', { action: 'get', endpoint: sub.endpoint });
  if (res.status !== 'on') {
    keep(null);
    return null;
  }
  if (Date.now() - Date.parse(res.alert.savedAt) > RENEW_MS) return (await saveAlert(res.alert, { quiet: true })).alert;
  keep({ ...res.alert, endpoint: sub.endpoint });
  return savedAlert();
}

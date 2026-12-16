// Offline shell: cache the app's own files so it opens without a connection.
// Station and price lookups always go to the network.
const CACHE = 'gasfinder-v7';
const SHELL = ['./', 'index.html', 'css/styles.css', 'js/app.js', 'js/geo.js', 'js/store.js', 'js/stations.js', 'js/prices.js', 'js/demo.js', 'js/averages.js', 'js/areas.js', 'js/estimate.js', 'js/entry.js', 'js/shared.js', 'js/config.js', 'js/mapview.js', 'icons/icon.svg', 'manifest.webmanifest'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) =>
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())),
);
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Network first, so updates show up; cache as the fallback.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});

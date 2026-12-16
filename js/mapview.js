// The map, behind one small interface, drawn either with Google Maps or with
// Leaflet and OpenStreetMap tiles.
//
// Google Maps is used when this copy of the app has a Google Maps browser key
// (js/config.js, filled in at deploy time). It is needed for Google's prices:
// Google only lets its place data be shown on a Google map. Without a key, or
// if Google refuses the key, the app uses Leaflet and shows no Google prices.

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Load the Maps JavaScript API. Resolves true when it is ready, false on failure. */
export function loadGoogleMaps(key, timeoutMs = 10000) {
  if (!key) return Promise.resolve(false);
  if (window.google?.maps?.Map) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok) => {
      clearTimeout(t);
      resolve(ok);
    };
    const t = setTimeout(() => done(false), timeoutMs);
    window.__gfMapsReady = () => done(!!window.google?.maps?.Map);
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__gfMapsReady`;
    s.async = true;
    s.onerror = () => done(false);
    document.head.append(s);
  });
}

/**
 * Every view has:
 *   draw({ center, me, radiusM, pins: [{ id, lat, lon, html, title, z }], onPick })
 *   select(id, fly)   highlight a pin, optionally move to it
 *   fit(points)       points: [[lat, lon], ...]
 *   view(lat, lon, zoom)
 *   resize()
 *   destroy()
 */
export function leafletView(el) {
  const map = L.map(el, { zoomControl: false, attributionControl: true }).setView([39.5, -98.35], 4);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  let layers = [];
  let pins = new Map();
  return {
    kind: 'leaflet',
    draw({ center, me, radiusM, pins: list, onPick }) {
      layers.forEach((l) => l.remove());
      layers = [];
      pins = new Map();
      if (me)
        layers.push(
          L.marker([center.lat, center.lon], {
            icon: L.divIcon({ className: 'me', html: '<span></span>', iconSize: [22, 22] }),
            keyboard: false, interactive: false, zIndexOffset: 1000,
          }).addTo(map),
        );
      layers.push(L.circle([center.lat, center.lon], { radius: radiusM, className: 'radius-ring', interactive: false }).addTo(map));
      for (const p of list) {
        const m = L.marker([p.lat, p.lon], {
          icon: L.divIcon({ className: '', html: p.html, iconSize: null }),
          title: p.title,
          riseOnHover: true,
          zIndexOffset: p.z,
        }).addTo(map);
        m.on('click', () => onPick(p.id));
        layers.push(m);
        pins.set(p.id, m);
      }
    },
    select(id, fly) {
      const m = pins.get(id);
      if (!m) return;
      m.getElement()?.querySelector('.pin')?.classList.add('sel');
      m.setZIndexOffset(2000);
      if (fly) map.flyTo(m.getLatLng(), Math.max(map.getZoom(), 14), { duration: reduceMotion() ? 0 : 0.6 });
    },
    fit(points) {
      map.invalidateSize();
      if (points.length > 1) map.fitBounds(points, { padding: [36, 36], maxZoom: 15 });
      else map.setView(points[0], 13);
    },
    view(lat, lon, zoom) {
      map.setView([lat, lon], zoom);
    },
    resize() {
      map.invalidateSize();
    },
    destroy() {
      map.remove();
    },
  };
}

export function googleView(el) {
  const g = google.maps;
  const map = new g.Map(el, {
    center: { lat: 39.5, lng: -98.35 },
    zoom: 4,
    disableDefaultUI: true,
    zoomControl: true,
    zoomControlOptions: { position: g.ControlPosition.RIGHT_BOTTOM },
    clickableIcons: false,
    gestureHandling: 'greedy',
  });

  // HTML markers (the app's price pins), drawn in an overlay so no Map ID or
  // extra Google product is needed.
  class HtmlMarker extends g.OverlayView {
    constructor({ lat, lon, html, title, z, className = '' }, onClick) {
      super();
      this.pos = new g.LatLng(lat, lon);
      const d = (this.div = document.createElement('div'));
      d.className = `gm-html ${className}`.trim();
      d.innerHTML = html;
      if (title) d.title = title;
      this.setZ(z);
      if (onClick) {
        g.OverlayView.preventMapHitsAndGesturesFrom(d);
        d.addEventListener('click', onClick);
      }
    }
    setZ(z) {
      this.div.style.zIndex = String(1000 + z);
    }
    onAdd() {
      this.getPanes().overlayMouseTarget.append(this.div);
    }
    draw() {
      const p = this.getProjection()?.fromLatLngToDivPixel(this.pos);
      if (p) Object.assign(this.div.style, { left: `${p.x}px`, top: `${p.y}px` });
    }
    onRemove() {
      this.div.remove();
    }
  }

  let layers = [];
  let pins = new Map();
  return {
    kind: 'google',
    draw({ center, me, radiusM, pins: list, onPick }) {
      layers.forEach((l) => l.setMap(null));
      layers = [];
      pins = new Map();
      const c = { lat: center.lat, lng: center.lon };
      layers.push(
        new g.Circle({
          map, center: c, radius: radiusM, clickable: false,
          strokeColor: '#1b6ef3', strokeOpacity: 0.8, strokeWeight: 1.5, fillColor: '#1b6ef3', fillOpacity: 0.04,
        }),
      );
      if (me) {
        const m = new HtmlMarker({ ...center, html: '<span></span>', z: 1000, className: 'me' });
        m.setMap(map);
        layers.push(m);
      }
      for (const p of list) {
        const m = new HtmlMarker(p, () => onPick(p.id));
        m.setMap(map);
        layers.push(m);
        pins.set(p.id, m);
      }
    },
    select(id, fly) {
      const m = pins.get(id);
      if (!m) return;
      m.div.querySelector('.pin')?.classList.add('sel');
      m.setZ(2000);
      if (fly) {
        if (map.getZoom() < 14) map.setZoom(14);
        map.panTo(m.pos);
      }
    },
    fit(points) {
      if (points.length < 2) return this.view(points[0][0], points[0][1], 13);
      const b = new g.LatLngBounds();
      for (const [lat, lng] of points) b.extend({ lat, lng });
      map.fitBounds(b, 36);
      g.event.addListenerOnce(map, 'idle', () => map.getZoom() > 15 && map.setZoom(15));
    },
    view(lat, lon, zoom) {
      map.setCenter({ lat, lng: lon });
      map.setZoom(zoom);
    },
    resize() {},
    destroy() {
      layers.forEach((l) => l.setMap(null));
      el.replaceChildren();
      el.removeAttribute('style');
    },
  };
}

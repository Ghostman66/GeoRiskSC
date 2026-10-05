/**
 * GeoRisk SC — Service Worker
 * --------------------------------------------------------------------------
 * Static shell: cache-first.
 * Core application files: network-first to avoid stale releases.
 */

const STATIC_CACHE = 'georisk-sc-v59-portada-compacta';

const STATIC_ASSETS = [
  './',
  './index.html',
  './index.html?v=59',
  './css/styles.css',
  './css/styles.css?v=59',
  './js/app.js',
  './js/app.js?v=59',
  './js/cache.js',
  './js/cache.js?v=59',
  './data/cemex-sites.json',
  './data/robbery-states.json',
  './assets/home-approved-v7.png',
];

const NETWORK_FIRST_PATHS = [
  '/index.html',
  '/css/styles.css',
  '/js/app.js',
  '/js/home-layout.js',
  '/js/cache.js',
  '/js/peajes.js',
  '/data/capufe-tarifas.json',
  '/data/capufe-status.json',
  '/data/viapass-tarifas.json',
  '/data/toll-reference-points.json',
  '/data/clientes_georisk_formateado.json',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then(cache => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key !== STATIC_CACHE)
          .map(key => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

function isNetworkFirst(url) {
  return NETWORK_FIRST_PATHS.some(path => url.pathname.endsWith(path));
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    const cache = await caches.open(STATIC_CACHE);
    await cache.put(request, response.clone());
    return response;
  } catch {
    return caches.match(request);
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  const cache = await caches.open(STATIC_CACHE);
  await cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    isNetworkFirst(url)
      ? networkFirst(event.request)
      : cacheFirst(event.request),
  );
});

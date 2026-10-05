/**
 * GeoRisk SC — Query cache
 * --------------------------------------------------------------------------
 * Adds a transparent IndexedDB cache around selected public HTTP services.
 * The wrapper preserves the native fetch API and only caches successful
 * GET/POST responses for endpoints with an explicit TTL policy.
 */

(() => {
  const nativeFetch = window.fetch.bind(window);

  const DB_NAME = 'georisk-query-cache-v1';
  const STORE_NAME = 'responses';
  const DAY_MS = 86_400_000;
  const MAX_BODY_SIZE = 1_500_000;
  const MAX_ENTRIES = 250;
  let databasePromise = null;
  let writesSinceCleanup = 0;

  function getTtl(url) {
    const value = String(url);

    if (value.includes('nominatim.openstreetmap.org')) return 30 * DAY_MS;
    if (value.includes('router.project-osrm.org')) return 7 * DAY_MS;
    if (value.includes('gaia.inegi.org.mx/wscatgeo')) return 30 * DAY_MS;
    if (value.includes('gaia.inegi.org.mx/sakbe')) return 7 * DAY_MS;
    if (value.includes('overpass-api.de') || value.includes('overpass.kumi.systems')) return DAY_MS;

    return 0;
  }

  function hash(value) {
    let result = 2166136261;

    for (let index = 0; index < value.length; index += 1) {
      result ^= value.charCodeAt(index);
      result = Math.imul(result, 16777619);
    }

    return (result >>> 0).toString(36);
  }

  function sanitizeBody(body) {
    const value = body instanceof URLSearchParams
      ? body.toString()
      : (typeof body === 'string' ? body : '');

    return value.replace(/(^|&)key=[^&]*/g, '$1key=__TOKEN__');
  }

  function buildCacheKey(input, init = {}) {
    const url = typeof input === 'string' ? input : input.url;
    const method = String(
      init.method || (typeof input !== 'string' && input.method) || 'GET',
    ).toUpperCase();

    return `${method}|${url}|${hash(sanitizeBody(init.body))}`;
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);

      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { databasePromise = null; reject(request.error); };
    });
    return databasePromise;
  }

  async function readEntry(key) {
    try {
      const database = await openDatabase();

      return await new Promise((resolve, reject) => {
        const request = database
          .transaction(STORE_NAME, 'readonly')
          .objectStore(STORE_NAME)
          .get(key);

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } catch {
      return null;
    }
  }

  async function writeEntry(entry) {
    try {
      const database = await openDatabase();

      await new Promise((resolve, reject) => {
        const request = database
          .transaction(STORE_NAME, 'readwrite')
          .objectStore(STORE_NAME)
          .put(entry);

        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });

      // La limpieza completa es costosa; ejecútala sólo cada 12 escrituras.
      writesSinceCleanup += 1;
      if (writesSinceCleanup < 12) return;
      writesSinceCleanup = 0;

      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        const entries = request.result || [];
        const now = Date.now();

        entries
          .filter(item => item.expires <= now)
          .forEach(item => store.delete(item.key));

        entries
          .filter(item => item.expires > now)
          .sort((a, b) => a.created - b.created)
          .slice(0, Math.max(0, entries.length - MAX_ENTRIES))
          .forEach(item => store.delete(item.key));
      };
    } catch {
      // Cache failures must never block the application.
    }
  }

  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const ttl = getTtl(url);

    if (!ttl) return nativeFetch(input, init);

    const method = String(
      init.method || (typeof input !== 'string' && input.method) || 'GET',
    ).toUpperCase();

    if (!['GET', 'POST'].includes(method)) return nativeFetch(input, init);

    const cacheKey = buildCacheKey(input, init);
    const now = Date.now();
    const cached = await readEntry(cacheKey);

    if (cached && cached.expires > now) {
      return new Response(cached.body, {
        status: cached.status,
        statusText: cached.statusText,
        headers: cached.headers,
      });
    }

    const response = await nativeFetch(input, init);
    if (!response.ok) return response;

    try {
      const clone = response.clone();
      const body = await clone.text();

      if (body.length <= MAX_BODY_SIZE) {
        const headers = {};
        clone.headers.forEach((value, key) => {
          headers[key] = value;
        });

        void writeEntry({
          key: cacheKey,
          body,
          status: clone.status,
          statusText: clone.statusText,
          headers,
          created: now,
          expires: now + ttl,
        });
      }
    } catch {
      // A non-cacheable response should still be returned normally.
    }

    return response;
  };

  window.GeoRiskCache = {
    clear() {
      indexedDB.deleteDatabase(DB_NAME);
    },
    version: '1.2',
  };
})();

const VERSION = "browser-ide-v1.3.0";
const APP_CACHE = `${VERSION}-app`;
const EXTERNAL_CACHE = "browser-ide-external";
const RUNTIME_CACHE = "browser-ide-runtime";
const EXTERNAL_HOSTS = new Set(["cdn.jsdelivr.net", "esm.sh", "cdn.esm.sh", "pypi.org", "files.pythonhosted.org"]);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.add("./precache-manifest.json");
    const manifestResponse = await fetch("./precache-manifest.json", { cache: "no-store" });
    if (!manifestResponse.ok) throw new Error("Could not load the application precache manifest.");
    const manifest = await manifestResponse.json();
    if (!Array.isArray(manifest.precache) || !Array.isArray(manifest.runtime)) {
      throw new Error("The application precache manifest has an invalid shape.");
    }
    await cache.addAll(manifest.precache);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all([
      ...keys.filter((key) => key.startsWith("browser-ide-") && key.endsWith("-runtime") && key !== RUNTIME_CACHE).map((key) => migrateCache(key, RUNTIME_CACHE)),
      ...keys.filter((key) => key.startsWith("browser-ide-") && key.endsWith("-external") && key !== EXTERNAL_CACHE).map((key) => migrateCache(key, EXTERNAL_CACHE))
    ]);
    await Promise.all(keys
      .filter((key) => key.startsWith("browser-ide-") && ![APP_CACHE, EXTERNAL_CACHE, RUNTIME_CACHE].includes(key))
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function migrateCache(previousName, nextName) {
  const previous = await caches.open(previousName);
  const requests = await previous.keys();
  if (!requests.length) return;
  const next = await caches.open(nextName);
  for (const request of requests) {
    if (await next.match(request)) continue;
    const response = await previous.match(request);
    if (response) await next.put(request, response);
  }
}

self.addEventListener("message", (event) => {
  if (event.data?.type !== "clear-dependency-cache") return;
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(EXTERNAL_CACHE);
      const requests = await cache.keys();
      await caches.delete(EXTERNAL_CACHE);
      event.ports?.[0]?.postMessage({ ok: true, removed: requests.length });
    } catch (error) {
      event.ports?.[0]?.postMessage({ ok: false, error: error?.message || String(error) });
    }
  })());
});

async function networkFirst(request, cacheName) {
  let cache;
  try { cache = await caches.open(cacheName); }
  catch { cache = null; }
  let response;
  try {
    response = await fetch(request);
  } catch {
    if (!cache) return Response.error();
    const cached = await cache.match(request, { ignoreSearch: true });
    return cached || (cacheName === APP_CACHE ? await cache.match("./index.html") : Response.error());
  }
  if (cache && (response.ok || response.type === "opaque")) {
    try { await cache.put(request, response.clone()); }
    catch { /* A quota or cache write failure must not discard a valid online response. */ }
  }
  return response;
}

async function cacheFirst(request, cacheName) {
  let cache;
  try { cache = await caches.open(cacheName); }
  catch { cache = null; }
  const cached = cache ? await cache.match(request, { ignoreSearch: true }) : null;
  if (cached) return cached;
  let response;
  try {
    response = await fetch(request);
  } catch {
    return Response.error();
  }
  if (cache && (response.ok || response.type === "opaque")) {
    try { await cache.put(request, response.clone()); }
    catch { /* Keep network access usable when optional caching runs out of space. */ }
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin) {
    const cacheName = event.request.mode === "navigate" || url.pathname.endsWith("/index.html") ? APP_CACHE : RUNTIME_CACHE;
    event.respondWith(cacheName === APP_CACHE ? networkFirst(event.request, cacheName) : cacheFirst(event.request, cacheName));
  } else if (EXTERNAL_HOSTS.has(url.hostname)) event.respondWith(networkFirst(event.request, EXTERNAL_CACHE));
});

const VERSION = "browser-ide-v1.1.0";
const APP_CACHE = `${VERSION}-app`;
const EXTERNAL_CACHE = `${VERSION}-external`;
const RUNTIME_CACHE = `${VERSION}-runtime`;
const EXTERNAL_HOSTS = new Set(["cdn.jsdelivr.net", "esm.sh"]);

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
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys
      .filter((key) => key.startsWith("browser-ide-") && ![APP_CACHE, EXTERNAL_CACHE, RUNTIME_CACHE].includes(key))
      .map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok || response.type === "opaque") await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    return cached || (cacheName === APP_CACHE ? await cache.match("./index.html") : Response.error());
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok || response.type === "opaque") await cache.put(request, response.clone());
    return response;
  } catch {
    return Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin) {
    const cacheName = event.request.mode === "navigate" || url.pathname.endsWith("/index.html") ? APP_CACHE : RUNTIME_CACHE;
    event.respondWith(cacheName === APP_CACHE ? networkFirst(event.request, cacheName) : cacheFirst(event.request, cacheName));
  } else if (EXTERNAL_HOSTS.has(url.hostname)) event.respondWith(networkFirst(event.request, EXTERNAL_CACHE));
});

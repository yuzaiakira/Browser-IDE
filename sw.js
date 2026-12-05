const VERSION = "browser-ide-v0.4.0";
const APP_CACHE = `${VERSION}-app`;
const EXTERNAL_CACHE = `${VERSION}-external`;
const APP_SHELL = ["./", "./index.html", "./styles.css", "./src/main.js", "./manifest.webmanifest", "./icon.svg"];
const EXTERNAL_HOSTS = new Set(["esm.sh", "cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"]);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => ![APP_CACHE, EXTERNAL_CACHE].includes(key)).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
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

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin) event.respondWith(networkFirst(event.request, APP_CACHE));
  else if (EXTERNAL_HOSTS.has(url.hostname)) event.respondWith(networkFirst(event.request, EXTERNAL_CACHE));
});

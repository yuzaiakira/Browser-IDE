import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

function makeServiceWorker({ offline = false } = {}) {
  const eventHandlers = new Map();
  const cacheData = new Map();
  const appBase = "https://ide.example/Browser-IDE/";
  let offlineMode = offline;
  let cacheWriteError = false;
  let cacheOpenError = false;
  const requestUrl = (request) => new URL(typeof request === "string" ? request : request.url, `${appBase}sw.js`).href;
  const cacheStorage = {
    async open(name) {
      if (cacheOpenError) throw new Error("cache unavailable");
      if (!cacheData.has(name)) cacheData.set(name, new Map());
      const entries = cacheData.get(name);
      return {
        async add(input) { const response = await network(new Request(requestUrl(input))); await this.put(input, response); },
        async addAll(inputs) { await Promise.all(inputs.map((input) => this.add(input))); },
        async put(input, response) {
          if (cacheWriteError) throw new Error("quota exceeded");
          entries.set(requestUrl(input), response.clone());
        },
        async match(input, options = {}) {
          const url = requestUrl(input);
          if (entries.has(url)) return entries.get(url).clone();
          if (options.ignoreSearch) {
            const pathname = new URL(url).pathname;
            const found = [...entries].find(([key]) => new URL(key).pathname === pathname);
            return found?.[1].clone();
          }
          return undefined;
        },
        async keys() { return [...entries.keys()].map((url) => new Request(url)); }
      };
    },
    async keys() { return [...cacheData.keys()]; },
    async delete(name) { return cacheData.delete(name); }
  };
  async function network(request) {
    if (offlineMode) throw new Error("offline");
    const url = new URL(requestUrl(request));
    if (url.pathname.endsWith("/precache-manifest.json")) return Response.json({ precache: ["./index.html"], runtime: ["./assets/app.js"] });
    if (url.pathname.endsWith("/index.html")) return new Response("<h1>Browser IDE</h1>", { status: 200 });
    if (url.hostname === "esm.sh") return new Response("export const value = 42", { status: 200 });
    return new Response("asset", { status: 200 });
  }
  const scope = {
    location: new URL(`${appBase}sw.js`),
    clients: { claim: async () => { scope.claimed = true; } },
    skipWaiting: async () => { scope.skippedWaiting = true; },
    addEventListener(name, callback) { eventHandlers.set(name, callback); }
  };
  runInNewContext(source, { self: scope, caches: cacheStorage, fetch: network, URL, Request, Response, Promise, Set });
  return {
    scope,
    cacheData,
    setOffline(value) { offlineMode = value; },
    setCacheWriteError(value) { cacheWriteError = value; },
    setCacheOpenError(value) { cacheOpenError = value; },
    async dispatch(name, event = {}) {
      const pending = [];
      event.waitUntil = (promise) => pending.push(promise);
      event.respondWith = (promise) => { event.response = Promise.resolve(promise); };
      eventHandlers.get(name)(event);
      await Promise.all(pending);
      return event.response ? await event.response : undefined;
    }
  };
}

test("service worker installs the shell, activates, and removes stale app-owned caches", async () => {
  const worker = makeServiceWorker();
  worker.cacheData.set("browser-ide-v1.2.0-app", new Map());
  worker.cacheData.set("browser-ide-v1.2.0-runtime", new Map());
  await worker.dispatch("install");
  assert.equal(worker.scope.skippedWaiting, true);
  assert.ok(worker.cacheData.get("browser-ide-v1.3.0-app").has("https://ide.example/Browser-IDE/index.html"));
  await worker.dispatch("activate");
  assert.equal(worker.scope.claimed, true);
  assert.deepEqual([...worker.cacheData.keys()].sort(), ["browser-ide-v1.3.0-app"]);
});

test("failed service worker installation leaves the previous app cache intact", async () => {
  const worker = makeServiceWorker({ offline: true });
  const previous = new Map([["https://ide.example/Browser-IDE/index.html", new Response("previous app")]]);
  worker.cacheData.set("browser-ide-v1.2.0-app", previous);
  await assert.rejects(worker.dispatch("install"), /offline/);
  assert.equal(await (await worker.cacheData.get("browser-ide-v1.2.0-app").get("https://ide.example/Browser-IDE/index.html")).text(), "previous app");
  assert.equal(worker.scope.skippedWaiting, undefined);
});

test("worker updates migrate cached runtime and dependency responses before deleting old caches", async () => {
  const worker = makeServiceWorker();
  worker.cacheData.set("browser-ide-v1.2.0-runtime", new Map([
    ["https://ide.example/Browser-IDE/pyodide/runtime.wasm", new Response("cached Python runtime")]
  ]));
  worker.cacheData.set("browser-ide-v1.2.0-external", new Map([
    ["https://esm.sh/dayjs@1.11.13", new Response("cached dependency")]
  ]));
  await worker.dispatch("activate");
  assert.equal(await (await worker.cacheData.get("browser-ide-runtime").get("https://ide.example/Browser-IDE/pyodide/runtime.wasm")).text(), "cached Python runtime");
  assert.equal(await (await worker.cacheData.get("browser-ide-external").get("https://esm.sh/dayjs@1.11.13")).text(), "cached dependency");
  assert.equal(worker.cacheData.has("browser-ide-v1.2.0-runtime"), false);
  assert.equal(worker.cacheData.has("browser-ide-v1.2.0-external"), false);
});

test("offline navigations use the cached application shell after a successful install", async () => {
  const worker = makeServiceWorker();
  await worker.dispatch("install");
  worker.setOffline(true);
  const response = await worker.dispatch("fetch", {
    request: { method: "GET", mode: "navigate", url: "https://ide.example/Browser-IDE/workspace/" }
  });
  assert.equal(await response.text(), "<h1>Browser IDE</h1>");
});

test("external dependency responses are cached for later offline use", async () => {
  const worker = makeServiceWorker();
  await worker.dispatch("fetch", { request: { method: "GET", url: "https://esm.sh/react@18.3.1" } });
  const offlineWorker = makeServiceWorker({ offline: true });
  offlineWorker.cacheData.set("browser-ide-external", worker.cacheData.get("browser-ide-external"));
  const response = await offlineWorker.dispatch("fetch", { request: { method: "GET", url: "https://esm.sh/react@18.3.1" } });
  assert.match(await response.text(), /value = 42/);
});

test("successful online responses remain available when optional cache writes fail", async () => {
  const worker = makeServiceWorker();
  worker.setCacheWriteError(true);
  const response = await worker.dispatch("fetch", { request: { method: "GET", url: "https://esm.sh/dayjs@1.11.13" } });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /value = 42/);
  assert.equal(worker.cacheData.get("browser-ide-external")?.size || 0, 0);
});

test("successful online responses remain available when cache opening fails", async () => {
  const worker = makeServiceWorker();
  worker.setCacheOpenError(true);
  const response = await worker.dispatch("fetch", { request: { method: "GET", url: "https://esm.sh/dayjs@1.11.13" } });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /value = 42/);
});

test("service worker clears only the IDE dependency cache and reports removed responses", async () => {
  const worker = makeServiceWorker();
  await worker.dispatch("fetch", { request: { method: "GET", url: "https://esm.sh/lodash@4.17.21" } });
  await worker.dispatch("fetch", { request: { method: "GET", url: "https://ide.example/Browser-IDE/assets/app.js" } });
  let response;
  await worker.dispatch("message", {
    data: { type: "clear-dependency-cache" },
    ports: [{ postMessage(value) { response = value; } }]
  });
  assert.equal(response.ok, true);
  assert.equal(response.removed, 1);
  assert.equal(worker.cacheData.has("browser-ide-external"), false);
  assert.ok(worker.cacheData.has("browser-ide-runtime"));
});

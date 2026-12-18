import assert from "node:assert/strict";
import test from "node:test";
import { createPwaController } from "../src/ui/pwa-controller.js";

class Element {
  constructor() { this.textContent = ""; this.hidden = false; this.disabled = false; this.attributes = {}; this.listeners = new Map(); }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  setAttribute(name, value) { this.attributes[name] = value; }
  click() { return this.listeners.get("click")?.(); }
}

function eventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, callback) { listeners.set(type, callback); },
    removeEventListener(type, callback) { if (listeners.get(type) === callback) listeners.delete(type); },
    emit(type, event = {}) { listeners.get(type)?.(event); }
  };
}

function harness({ cacheEntries = {}, installed = false, confirmClear = true } = {}) {
  const elements = new Map(["#pwa-install", "#pwa-install-status", "#pwa-update-reload", "#pwa-update-status", "#pwa-storage-status"].map((selector) => [selector, new Element()]));
  const caches = new Map(Object.entries(cacheEntries).map(([name, count]) => [name, { keys: async () => Array.from({ length: count }, (_, index) => ({ index })) }]));
  const deleted = [];
  const windowObject = eventTarget();
  windowObject.matchMedia = () => ({ matches: installed });
  windowObject.location = { reloads: 0, reload() { this.reloads += 1; } };
  const navigatorObject = { storage: { estimate: async () => ({ usage: 1536, quota: 8192 }) }, serviceWorker: { controller: {}, ...eventTarget() } };
  const cachesObject = {
    keys: async () => [...caches.keys()],
    open: async (name) => {
      if (!caches.has(name)) caches.set(name, { keys: async () => [] });
      return caches.get(name);
    },
    delete: async (name) => { deleted.push(name); return caches.delete(name); }
  };
  const controller = createPwaController({
    $: (selector) => elements.get(selector),
    windowObject, navigatorObject, cachesObject, confirmClear: () => confirmClear
  });
  return { controller, elements, windowObject, navigatorObject, caches, deleted };
}

test("PWA install guidance uses a browser prompt only when one is actually available", async () => {
  const { controller, elements, windowObject } = harness();
  assert.match(elements.get("#pwa-install-status").textContent, /browser.*menu/i);
  assert.equal(await controller.install(), false, "unsupported browsers get real browser-menu guidance without a fake install result");
  assert.match(elements.get("#pwa-install-status").textContent, /not offered an install prompt/);

  let prevented = false;
  let prompted = 0;
  windowObject.emit("beforeinstallprompt", {
    preventDefault() { prevented = true; },
    async prompt() { prompted += 1; },
    userChoice: Promise.resolve({ outcome: "accepted" })
  });
  assert.equal(prevented, true);
  assert.equal(elements.get("#pwa-install").disabled, false);
  assert.equal(await controller.install(), true);
  assert.equal(prompted, 1);
  assert.equal(controller.isInstalled(), true);
  assert.equal(elements.get("#pwa-install").disabled, true);
});

test("PWA storage inventory reports app-owned caches and optional cleanup preserves the app shell", async () => {
  const { controller, elements, caches, deleted } = harness({ cacheEntries: {
    "browser-ide-v1-app": 6,
    "browser-ide-runtime": 3,
    "browser-ide-external": 2,
    "unrelated-cache": 7
  } });
  assert.deepEqual(await controller.inspectStorage(), { app: 6, runtime: 3, packages: 2, usage: 1536, quota: 8192 });
  assert.match(elements.get("#pwa-storage-status").textContent, /app shell 6, runtime 3, packages 2 · origin storage 1.5 KB/);
  assert.equal(await controller.clearOptionalCaches(), true);
  assert.deepEqual(deleted.sort(), ["browser-ide-external", "browser-ide-runtime"]);
  assert.equal(caches.has("browser-ide-v1-app"), true, "app shell stays cached");
  assert.equal(caches.has("unrelated-cache"), true, "cleanup never touches unrelated origin caches");
  assert.match(elements.get("#pwa-storage-status").textContent, /projects, and settings were preserved/);
});

test("PWA update button appears after a new worker is installed and reloads only on user action", () => {
  const { controller, elements, windowObject } = harness();
  let registrationListener;
  let workerListener;
  const installing = {
    state: "installing",
    addEventListener(type, callback) { if (type === "statechange") workerListener = callback; }
  };
  const registration = {
    installing,
    addEventListener(type, callback) { if (type === "updatefound") registrationListener = callback; }
  };
  controller.observeServiceWorker(registration);
  registrationListener();
  installing.state = "installed";
  workerListener();
  assert.equal(elements.get("#pwa-update-reload").hidden, false);
  assert.match(elements.get("#pwa-update-status").textContent, /ready.*Reload/i);
  assert.equal(windowObject.location.reloads, 0, "installing an update does not interrupt the current editing session");
  elements.get("#pwa-update-reload").click();
  assert.equal(windowObject.location.reloads, 1);
});

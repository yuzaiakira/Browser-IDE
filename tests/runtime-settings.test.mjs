import assert from "node:assert/strict";
import test from "node:test";
import { loadRuntimeSettings, saveRuntimeSettings } from "../src/settings/runtime-settings.js";

function makeStorage(entries = []) {
  const values = new Map(entries);
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); }
  };
}

test("runtime settings load stored values and use safe defaults", () => {
  const storage = makeStorage([["browser-ide-runtime-language", "python"]]);
  assert.deepEqual(loadRuntimeSettings(storage, "https://example.test/run"), {
    runtimeEndpoint: "https://example.test/run",
    runtimeCatalogEndpoint: "",
    runtimeLanguage: "python",
    runtimeVersion: "*"
  });
  assert.equal(loadRuntimeSettings({ getItem() { throw new Error("denied"); } }, "fallback").runtimeEndpoint, "fallback");
});

test("runtime settings report persistence success and storage errors", () => {
  const settings = { runtimeEndpoint: "https://example.test/run", runtimeCatalogEndpoint: "https://example.test/runtimes", runtimeLanguage: "python", runtimeVersion: "3.12" };
  const storage = makeStorage();
  assert.deepEqual(saveRuntimeSettings(storage, settings), { saved: true });
  assert.equal(storage.getItem("browser-ide-runtime-version"), "3.12");
  assert.equal(storage.getItem("browser-ide-runtime-catalog-endpoint"), "https://example.test/runtimes");
  const failure = saveRuntimeSettings({ setItem() { throw new Error("quota exceeded"); } }, settings);
  assert.equal(failure.saved, false);
  assert.match(failure.error.message, /quota exceeded/);
});

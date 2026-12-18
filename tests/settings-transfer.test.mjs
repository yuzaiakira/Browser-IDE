import assert from "node:assert/strict";
import test from "node:test";
import { createSettingsBundle, parseSettingsBundle, persistSettingsBundle, SETTINGS_BUNDLE_SCHEMA, SETTINGS_BUNDLE_VERSION } from "../src/settings/settings-transfer.js";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    snapshot() { return Object.fromEntries(values); }
  };
}

test("settings backup exports schema-validated editor, shortcut, preview, and portable layout preferences", () => {
  const storage = memoryStorage({
    "browser-ide-runtime-endpoint": "https://executor.example/private?token=should-not-export",
    "browser-ide-runtime-catalog-endpoint": "https://executor.example/catalog?key=private"
  });
  const bundle = createSettingsBundle(storage, { sidebar: 310, right: 365, console: 240, sidebarCollapsed: true, rightCollapsed: false });
  assert.deepEqual(Object.keys(bundle), ["schema", "version", "editor", "shortcuts", "preview", "layout"]);
  assert.equal(bundle.schema, SETTINGS_BUNDLE_SCHEMA);
  assert.equal(bundle.version, SETTINGS_BUNDLE_VERSION);
  assert.deepEqual(bundle.layout, { sidebar: 310, right: 365, console: 240, sidebarCollapsed: true, rightCollapsed: false });
  assert.equal(JSON.stringify(bundle).includes("should-not-export"), false);
  assert.equal(JSON.stringify(bundle).includes("private"), false);
  assert.deepEqual(parseSettingsBundle(JSON.stringify(bundle)), bundle);
  const legacy = { ...bundle, version: 1 };
  delete legacy.layout;
  assert.equal(parseSettingsBundle(legacy).layout, null, "version 1 settings backups remain importable");
});

test("settings import rejects unsupported schema, unknown fields, invalid shortcuts and out-of-range viewports", () => {
  const valid = createSettingsBundle(memoryStorage());
  assert.throws(() => parseSettingsBundle({ ...valid, version: 3 }), /Unsupported settings format/);
  assert.throws(() => parseSettingsBundle({ ...valid, token: "secret" }), /unsupported fields/);
  assert.throws(() => parseSettingsBundle({ ...valid, shortcuts: { ...valid.shortcuts, save: "Mod+L" } }), /invalid keyboard shortcuts/);
  assert.throws(() => parseSettingsBundle({ ...valid, preview: { ...valid.preview, width: 9000 } }), /unsupported preview viewport/);
  assert.throws(() => parseSettingsBundle({ ...valid, layout: { ...valid.layout, sidebar: 20 } }), /invalid sidebar panel size/);
  assert.throws(() => parseSettingsBundle({ ...valid, layout: { ...valid.layout, rightCollapsed: "false" } }), /invalid rightCollapsed/);
  assert.throws(() => parseSettingsBundle("{"), /not valid JSON/);
  assert.throws(() => parseSettingsBundle("x".repeat(32_001)), /too large/);
});

test("settings import persists validated preferences together and rolls back a partial storage failure", () => {
  const storage = memoryStorage();
  const bundle = createSettingsBundle(storage);
  bundle.editor.fontSize = 18;
  bundle.shortcuts = { ...bundle.shortcuts, save: "Mod+Shift+K" };
  bundle.preview = { mode: "custom", width: 720, height: 900 };
  bundle.layout = { sidebar: 290, right: 360, console: 240, sidebarCollapsed: false, rightCollapsed: true };
  assert.deepEqual(persistSettingsBundle(storage, bundle), bundle);
  assert.equal(JSON.parse(storage.getItem("browser-ide-editor-settings")).fontSize, 18);
  assert.equal(JSON.parse(storage.getItem("browser-ide-keyboard-shortcuts")).save, "Mod+Shift+K");
  assert.deepEqual(JSON.parse(storage.getItem("browser-ide-preview-preferences")), bundle.preview);

  const before = storage.snapshot();
  const failOnce = memoryStorage(before);
  const originalSet = failOnce.setItem;
  let failed = false;
  failOnce.setItem = function setItem(key, value) {
    if (key === "browser-ide-keyboard-shortcuts" && !failed) { failed = true; throw new Error("quota exceeded"); }
    originalSet.call(this, key, value);
  };
  const next = { ...bundle, editor: { ...bundle.editor, fontSize: 20 } };
  assert.throws(() => persistSettingsBundle(failOnce, next), /browser storage failed: quota exceeded/);
  assert.deepEqual(failOnce.snapshot(), before);
});

import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_EDITOR_SETTINGS, loadEditorSettings, normalizeEditorSettings, saveEditorSettings } from "../src/settings/editor-settings.js";

function storage() {
  const values = new Map();
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); }
  };
}

test("editor preferences persist and reload with supported values", () => {
  const target = storage();
  const result = saveEditorSettings(target, { theme: "light", fontSize: 18, tabSize: 4, indentation: "tabs", wordWrap: true, lineNumbers: false, autosaveDelay: 1000 });
  assert.equal(result.saved, true);
  assert.deepEqual(loadEditorSettings(target), {
    ...DEFAULT_EDITOR_SETTINGS,
    theme: "light", fontSize: 18, tabSize: 4, indentation: "tabs", wordWrap: true, lineNumbers: false, autosaveDelay: 1000
  });
});

test("unsupported preferences use defaults and numeric values stay within supported bounds", () => {
  assert.deepEqual(normalizeEditorSettings({ theme: "neon", fontFamily: "url(https://attacker.test)", fontSize: 100, tabSize: 3, autosaveDelay: -1 }), {
    ...DEFAULT_EDITOR_SETTINGS, fontSize: 22, autosaveDelay: 300
  });
});

test("invalid persisted preferences are ignored and storage failures are reported", () => {
  const target = storage();
  target.setItem("browser-ide-editor-settings", "invalid json");
  assert.deepEqual(loadEditorSettings(target), { ...DEFAULT_EDITOR_SETTINGS });
  const failed = saveEditorSettings({ setItem() { throw new Error("quota exceeded"); } }, {});
  assert.equal(failed.saved, false);
  assert.match(failed.error.message, /quota exceeded/);
});

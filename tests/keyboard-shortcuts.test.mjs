import test from "node:test";
import assert from "node:assert/strict";
import { createKeyboardShortcutsController } from "../src/settings/keyboard-shortcuts-controller.js";
import {
  DEFAULT_KEYBOARD_SHORTCUTS, KEYBOARD_SHORTCUTS_KEY, loadKeyboardShortcuts,
  matchesKeyboardShortcut, normalizeShortcut, saveKeyboardShortcuts, validateKeyboardShortcuts
} from "../src/settings/keyboard-shortcuts.js";

function makeStorage(entries = []) {
  const values = new Map(entries);
  return {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); }
  };
}

test("keyboard shortcuts normalize portable Mod bindings and reject invalid or browser-reserved keys", () => {
  assert.equal(normalizeShortcut("shift+mod+s"), "Mod+Shift+S");
  assert.equal(normalizeShortcut("Mod+Enter"), "Mod+Enter");
  assert.equal(normalizeShortcut("Mod+Ctrl+S"), null);
  assert.equal(normalizeShortcut("S"), null);
  assert.equal(validateKeyboardShortcuts({ ...DEFAULT_KEYBOARD_SHORTCUTS, save: "Mod+R" }).valid, false);
  const duplicate = validateKeyboardShortcuts({ ...DEFAULT_KEYBOARD_SHORTCUTS, palette: "Mod+S" });
  assert.equal(duplicate.valid, false);
  assert.match(duplicate.error, /assigned to both/);
});

test("keyboard shortcuts persist and corrupted or conflicting stored records fall back safely", () => {
  const storage = makeStorage();
  const custom = { ...DEFAULT_KEYBOARD_SHORTCUTS, palette: "Mod+K" };
  assert.deepEqual(saveKeyboardShortcuts(storage, custom), { saved: true, shortcuts: custom });
  assert.deepEqual(loadKeyboardShortcuts(storage), custom);
  storage.setItem(KEYBOARD_SHORTCUTS_KEY, JSON.stringify({ ...custom, export: "Mod+K" }));
  assert.deepEqual(loadKeyboardShortcuts(storage), DEFAULT_KEYBOARD_SHORTCUTS);
  storage.setItem(KEYBOARD_SHORTCUTS_KEY, "broken JSON");
  assert.deepEqual(loadKeyboardShortcuts(storage), DEFAULT_KEYBOARD_SHORTCUTS);
});

test("Mod shortcuts match platform-specific modifier keys and exact extra modifiers", () => {
  assert.equal(matchesKeyboardShortcut({ key: "p", ctrlKey: true }, "Mod+P", "Linux x86_64"), true);
  assert.equal(matchesKeyboardShortcut({ key: "p", metaKey: true }, "Mod+P", "MacIntel"), true);
  assert.equal(matchesKeyboardShortcut({ key: "p", ctrlKey: true, shiftKey: true }, "Mod+P", "Linux x86_64"), false);
  assert.equal(matchesKeyboardShortcut({ key: "Enter", ctrlKey: true }, "Mod+Enter", "Linux x86_64"), true);
});

test("shortcut settings controller detects conflicts, persists valid changes, and restores defaults", () => {
  const fields = Object.fromEntries(Object.keys(DEFAULT_KEYBOARD_SHORTCUTS).map((action) => [action, {
    value: "", listeners: new Map(), addEventListener(name, callback) { this.listeners.set(name, callback); }
  }]));
  const status = { textContent: "", classes: new Set(), classList: {
    toggle(name, force) { force ? this.owner.classes.add(name) : this.owner.classes.delete(name); }
  } };
  status.classList.owner = status;
  const selectors = {
    save: "#shortcut-save", export: "#shortcut-export", search: "#shortcut-search",
    palette: "#shortcut-palette", run: "#shortcut-run", closeTab: "#shortcut-close-tab"
  };
  const nodes = new Map(Object.entries(selectors).map(([action, selector]) => [selector, fields[action]]));
  nodes.set("#shortcut-status", status);
  const state = { keyboardShortcuts: { ...DEFAULT_KEYBOARD_SHORTCUTS } };
  const storage = makeStorage();
  const controller = createKeyboardShortcutsController({ $, state, persist: (_target, value) => saveKeyboardShortcuts(storage, value) });
  function $(selector) { return nodes.get(selector); }
  controller.bind();
  controller.render();
  fields.palette.value = "Mod+S";
  fields.palette.listeners.get("input")();
  assert.match(status.textContent, /assigned to both/);
  assert.equal(controller.apply(), false);
  fields.palette.value = "Mod+K";
  assert.equal(controller.apply(), true);
  assert.deepEqual(loadKeyboardShortcuts(storage), { ...DEFAULT_KEYBOARD_SHORTCUTS, palette: "Mod+K" });
  assert.equal(controller.restoreDefaults(), true);
  assert.deepEqual(state.keyboardShortcuts, DEFAULT_KEYBOARD_SHORTCUTS);
});

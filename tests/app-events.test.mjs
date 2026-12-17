import test from "node:test";
import assert from "node:assert/strict";
import { registerApplicationEvents } from "../src/ui/app-events.js";
import { DEFAULT_KEYBOARD_SHORTCUTS } from "../src/settings/keyboard-shortcuts.js";

function makeEvents() {
  const nodes = new Map();
  const nodeFor = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: "", type: "text", hidden: true, listeners: new Map(),
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(name, callback) { this.listeners.set(name, callback); },
      contains() { return false; }
    });
    return nodes.get(selector);
  };
  const documentObject = {
    visibilityState: "visible",
    activeElement: { closest: () => null },
    listeners: new Map(),
    addEventListener(name, callback) { this.listeners.set(name, callback); }
  };
  const windowObject = {
    CSS: { escape: (value) => value },
    listeners: new Map(),
    addEventListener(name, callback) { this.listeners.set(name, callback); }
  };
  const calls = [];
  const state = { settings: { runtimeEndpoint: "local", runtimeLanguage: "auto", runtimeVersion: "*" }, keyboardShortcuts: { ...DEFAULT_KEYBOARD_SHORTCUTS }, commandSelection: 0, dirty: false, projectConflict: false, currentPath: null, project: null, draggedPath: null };
  registerApplicationEvents({
    $: nodeFor,
    $$: () => [],
    documentObject,
    windowObject,
    state,
    dialogManager: { handleKeydown: () => false },
    actions: { "format-file": () => calls.push("format"), "close-modal": () => calls.push("close") },
    runFileContextAction: () => {}, closeFileContextMenu: () => {}, setSidebarView: () => {}, moveEntry: () => {},
    importDirectoryFiles: () => {}, importZip: () => {}, renderSearchResults: () => {}, renderCommandList: () => {},
    openCommandPalette: () => calls.push("palette"), closeCommandPalette: () => {}, copyEntry: () => {}, cutEntry: () => {},
    pasteEntry: () => {}, exportProject: () => {}, saveWorkspace: () => {}, runActiveFile: () => {}, closeFile: () => {},
    switchRightTab: () => {}
  });
  return { nodes, documentObject, windowObject, calls, state };
}

test("application event routing dispatches toolbar actions and keyboard shortcuts", () => {
  const { documentObject, windowObject, calls } = makeEvents();
  const target = { closest(selector) { return selector === "[data-action]" ? { dataset: { action: "format-file" } } : null; } };
  documentObject.listeners.get("click")({ target });
  assert.deepEqual(calls, ["format"]);

  let prevented = false;
  windowObject.listeners.get("keydown")({ key: "p", ctrlKey: true, metaKey: false, shiftKey: false, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(calls, ["format", "palette"]);
});

test("application event routing prevents unloading a dirty or conflicted workspace", () => {
  const { state, windowObject } = makeEvents();
  state.dirty = true;
  let prevented = false;
  const event = { preventDefault() { prevented = true; } };
  windowObject.listeners.get("beforeunload")(event);
  assert.equal(prevented, true);
  assert.equal(event.returnValue, "");
});

test("application event routing applies the persisted configurable shortcut", () => {
  const { state, windowObject, calls } = makeEvents();
  state.keyboardShortcuts.palette = "Mod+K";
  windowObject.listeners.get("keydown")({ key: "k", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, preventDefault() { this.prevented = true; } });
  assert.deepEqual(calls, ["palette"]);
});

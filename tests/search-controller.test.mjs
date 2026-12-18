import test from "node:test";
import assert from "node:assert/strict";
import { createSearchController } from "../src/search/search-controller.js";
import { VirtualFileSystem } from "../src/workspace/virtual-file-system.js";

function makeElement() {
  return {
    value: "", checked: false, textContent: "", hidden: false, className: "", type: "",
    children: [], listeners: new Map(),
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
    addEventListener(type, handler) { this.listeners.set(type, handler); },
    click() { this.listeners.get("click")?.(); }
  };
}

function setup() {
  const fileSystem = new VirtualFileSystem([
    { path: "src/one.js", kind: "file", content: 'const first = "old";\nconst second = "old";' },
    { path: "src/two.js", kind: "file", content: 'export const third = "old";' }
  ]);
  const elements = new Map();
  const $ = (selector) => {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  };
  const state = { project: { id: "p1" }, fileSystem, currentPath: null, editorView: null };
  const calls = { status: [], console: [], dirty: 0, saved: 0, tree: 0, source: 0, opened: null };
  const controller = createSearchController({
    $, documentObject: { createElement: makeElement }, state,
    workspaceEntries: () => fileSystem.snapshot(), findEntry: (path) => fileSystem.get(path),
    openFile(path) {
      calls.opened = path;
      state.editorView = {
        state: { doc: { lines: 4, line: (number) => ({ from: number * 10 }) } },
        dispatch: (transaction) => { calls.selection = transaction.selection; },
        focus: () => { calls.focused = true; }
      };
    },
    syncEditorToFile() {}, syncProjectEntries() {}, renderTree: () => calls.tree++, renderSourceChanges: () => calls.source++,
    setDirty: (dirty) => { if (dirty) calls.dirty++; }, scheduleSave: () => calls.saved++,
    setStatus: (message, tone) => calls.status.push({ message, tone }),
    appendConsole: (message) => calls.console.push(message)
  });
  $("#search-query").value = "old";
  $("#search-replace").value = "new";
  return { controller, $, state, fileSystem, calls };
}

test("search controller renders accurate counts and navigates to the selected line", () => {
  const { controller, $, calls } = setup();
  controller.renderResults();
  assert.equal($("#search-summary").textContent, "3 matches in 2 files");
  const firstResult = $("#search-results").children[0];
  firstResult.click();
  assert.equal(calls.opened, "src/one.js");
  assert.equal(calls.selection.anchor, 10);
  assert.equal(calls.focused, true);
});

test("search controller applies workspace replacements and permits a safe undo", () => {
  const { controller, $, fileSystem, calls } = setup();
  controller.prepareReplacements();
  assert.equal($("#replace-preview").hidden, false);
  assert.match($("#replace-preview-count").textContent, /3 matches in 2 files/);
  controller.applyReplacements();
  assert.match(fileSystem.get("src/one.js").content, /new/);
  assert.match(fileSystem.get("src/two.js").content, /new/);
  assert.equal($("#undo-workspace-replace").hidden, false);
  assert.equal(calls.dirty, 1);
  controller.undoReplacements();
  assert.match(fileSystem.get("src/one.js").content, /old/);
  assert.match(fileSystem.get("src/two.js").content, /old/);
  assert.equal($("#undo-workspace-replace").hidden, true);
  assert.equal(calls.dirty, 2);
  assert.equal(calls.saved, 2);
});

test("search controller cancels stale replacement previews without overwriting newer edits", () => {
  const { controller, $, fileSystem, calls } = setup();
  controller.prepareReplacements();
  fileSystem.updateFile("src/one.js", "external edit");
  controller.applyReplacements();
  assert.equal(fileSystem.get("src/one.js").content, "external edit");
  assert.equal($("#replace-preview").hidden, true);
  assert.equal(calls.status.at(-1).tone, "error");
});

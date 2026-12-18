import assert from "node:assert/strict";
import test from "node:test";
import { createEditorLifecycleController } from "../src/editor/editor-lifecycle-controller.js";

function node() {
  return {
    children: [], attributes: {}, handlers: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = [...items]; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, callback) { this.handlers[name] = callback; }
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("editor lifecycle opens files, renders accessible tabs, and discards stale async editor instances", async () => {
  const elements = new Map(["#tabs", "#editor", "#empty-editor", "#cursor-position", "#current-language", "#file-encoding"].map((selector) => [selector, node()]));
  const files = new Map([
    ["src/first.ts", { path: "src/first.ts", kind: "file", content: "const first = 1;" }],
    ["src/second.js", { path: "src/second.js", kind: "file", content: "const second = 2;" }]
  ]);
  const state = { project: { workspaceState: {} }, editorPreferences: {}, openFiles: [], currentPath: null, editorGeneration: 0, fileSystem: { updateFile() {} } };
  const pending = [];
  const controller = createEditorLifecycleController({
    $: (selector) => elements.get(selector),
    documentObject: { createElement: node },
    state,
    findEntry: (path) => files.get(path),
    isFile: (entry) => entry?.kind === "file",
    fileName: (path) => path.split("/").at(-1),
    iconForPath: () => node(),
    syncEditorToFile() {}, scheduleWorkspaceStateSave() {}, scheduleSourceDiagnostics() {},
    setDirty() {}, scheduleSave() {}, appendConsole: assert.fail, setStatus() {},
    renderTree() {}, renderProjectMeta() {},
    createCodeEditor: (options) => { const task = deferred(); pending.push({ task, options }); return task.promise; }
  });

  controller.openFile("src/first.ts");
  controller.openFile("src/second.js");
  assert.equal(state.currentPath, "src/second.js");
  assert.deepEqual(state.openFiles, ["src/first.ts", "src/second.js"]);
  const tabs = elements.get("#tabs").children;
  assert.equal(tabs.length, 2);
  assert.equal(tabs[1].attributes["aria-selected"], true);
  await Promise.resolve();
  await Promise.resolve();

  const secondView = { destroyed: false, destroy() { this.destroyed = true; } };
  pending[1].task.resolve(secondView);
  await Promise.resolve();
  await Promise.resolve();
  const staleView = { destroyed: false, destroy() { this.destroyed = true; } };
  pending[0].task.resolve(staleView);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(state.editorView, secondView);
  assert.equal(state.editorPath, "src/second.js");
  assert.equal(staleView.destroyed, true);
  assert.equal(pending[1].options.entry.path, "src/second.js");
  assert.equal(elements.get("#current-language").textContent, "Javascript");

  controller.closeFile("src/second.js");
  assert.equal(state.currentPath, "src/first.ts");
  assert.deepEqual(state.openFiles, ["src/first.ts"]);
});

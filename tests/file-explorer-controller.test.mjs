import assert from "node:assert/strict";
import test from "node:test";
import { VirtualFileSystem } from "../src/workspace/virtual-file-system.js";
import { createFileExplorerController } from "../src/workspace/file-explorer-controller.js";

const entries = [
  { path: "src", kind: "folder" },
  { path: "src/app.js", kind: "file", content: "export const app = true;" },
  { path: "src/data.bin", kind: "file", content: new Uint8Array([0, 7, 255]) },
  { path: "assets", kind: "folder" }
];

function fixture({ prompt = "", confirm = true } = {}) {
  const calls = [];
  const elements = new Map([["#file-tree", {}], ["#file-context-menu", { hidden: true, style: {}, replaceChildren() {}, append() {}, querySelector: () => null }]]);
  const state = {
    project: { id: "p", name: "Project", entries },
    fileSystem: new VirtualFileSystem(entries),
    expandedPaths: new Set(["src"]), currentPath: "src/app.js", openFiles: ["src/app.js"],
    clipboard: null, contextTargetPath: null, draggedPath: null
  };
  const controller = createFileExplorerController({
    $: (selector) => elements.get(selector), $$: () => [], documentObject: { createElement: () => ({ setAttribute() {}, dataset: {} }) },
    windowObject: { innerWidth: 1200, innerHeight: 800, prompt: () => prompt, confirm: () => confirm }, state,
    renderTreeView() {}, workspaceEntries: () => state.fileSystem.snapshot(), findEntry: (path) => state.fileSystem.get(path),
    firstFile: () => state.fileSystem.snapshot().find((entry) => entry.kind === "file"),
    syncEditorToFile() { calls.push(["sync-editor"]); }, syncProjectEntries() { state.project.entries = state.fileSystem.entries; calls.push(["sync-project"]); },
    openFile: (path) => calls.push(["open", path]), createEditor: (entry) => calls.push(["editor", entry?.path || null]),
    renderTabs: () => calls.push(["tabs"]), renderProjectMeta: () => calls.push(["meta"]), renderAll: () => calls.push(["render-all"]),
    setDirty: (value) => calls.push(["dirty", value]), scheduleSave: () => calls.push(["save"]),
    renderSourceChanges: () => calls.push(["source"]), setStatus: (...args) => calls.push(["status", ...args]), appendConsole: (...args) => calls.push(["console", ...args]),
    promptPath: () => prompt, confirmDelete: () => confirm
  });
  return { calls, state, controller };
}

test("renaming a folder remaps open tabs and active file without losing nested content", () => {
  const { calls, state, controller } = fixture({ prompt: "lib" });
  controller.renameEntry("src");
  assert.equal(state.fileSystem.get("lib/app.js").content, "export const app = true;");
  assert.equal(state.currentPath, "lib/app.js");
  assert.deepEqual(state.openFiles, ["lib/app.js"]);
  assert.ok(calls.some(([type, path]) => type === "editor" && path === "lib/app.js"));
  assert.ok(calls.some(([type]) => type === "save"));
});

test("duplicate and copy preserve binary bytes in a nested destination", () => {
  const { state, controller } = fixture();
  controller.duplicateEntry("src/data.bin");
  assert.deepEqual([...state.fileSystem.get("src/data copy.bin").content], [0, 7, 255]);

  state.clipboard = { path: "src/data.bin", mode: "copy" };
  assert.equal(controller.pasteEntry("assets"), true);
  assert.deepEqual([...state.fileSystem.get("assets/data copy.bin").content], [0, 7, 255]);
});

test("moving a folder updates workspace paths and expanding destination ancestors", () => {
  const { state, controller } = fixture();
  assert.equal(controller.moveEntry("src", "assets"), true);
  assert.equal(state.currentPath, "assets/src/app.js");
  assert.deepEqual(state.openFiles, ["assets/src/app.js"]);
  assert.equal(state.fileSystem.get("assets/src/data.bin").content[2], 255);
  assert.ok(state.expandedPaths.has("assets"));
  assert.ok(state.expandedPaths.has("assets/src"));
});

test("deleting a folder without confirmation leaves the virtual project untouched", () => {
  const { state, calls, controller } = fixture({ confirm: false });
  controller.deleteEntry("src");
  assert.equal(state.fileSystem.has("src/app.js"), true);
  assert.equal(calls.some(([type]) => type === "save"), false);
});

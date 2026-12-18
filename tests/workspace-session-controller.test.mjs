import assert from "node:assert/strict";
import test from "node:test";
import { createAppState } from "../src/core/state.js";
import { normalizeEditorSettings } from "../src/settings/editor-settings.js";
import { VirtualFileSystem } from "../src/workspace/virtual-file-system.js";
import { createWorkspaceSessionController } from "../src/workspace/workspace-session-controller.js";

const clone = (value) => structuredClone(value);
const isFile = (entry) => entry?.kind === "file";

function fixture() {
  const calls = [];
  const elements = new Map([
    ["#conflict-save-copy", { hidden: true }],
    ["#console-body", { style: {} }],
    [".main-column", { classList: { toggle: (...args) => calls.push(["class-toggle", ...args]) } }],
    ["#recovery-project-name", { textContent: "" }],
    ["#recovery-details", { textContent: "" }],
    ["[data-action='recovery-restore']", { hidden: false }]
  ]);
  const projectStore = {
    snapshots: [],
    async loadWorkspaceState() { return null; },
    async saveWorkspaceState(id, workspaceState) { calls.push(["save-state", id, workspaceState]); },
    async saveRecoverySnapshot(record) { this.snapshots.push(clone(record)); },
    async clearRecoverySnapshot(key) { calls.push(["clear-recovery", key]); },
    async listRecoverySnapshots() { return this.snapshots; }
  };
  let conflict = false;
  const projectLifecycle = {
    async put(project) { calls.push(["put", clone(project)]); },
    async get(id) { return id === "project-a" ? { ...this.saved } : null; },
    async save(project, expected) {
      calls.push(["save", clone(project), expected]);
      if (conflict) {
        const error = new Error("newer revision exists");
        error.code = "PROJECT_CONFLICT";
        throw error;
      }
      this.saved = clone(project);
    },
    saved: { id: "project-a", name: "A", updatedAt: 1, entries: [{ path: "src", kind: "folder" }, { path: "src/a.js", kind: "file", content: "saved" }] }
  };
  const state = createAppState(null);
  Object.assign(state, {
    project: clone(projectLifecycle.saved),
    currentPath: "src/a.js",
    openFiles: ["src/a.js"],
    expandedPaths: new Set(["src"]),
    globalEditorPreferences: normalizeEditorSettings({}),
    editorPreferences: normalizeEditorSettings({}),
    recoveryRevision: 0,
    dirty: true
  });
  state.fileSystem = new VirtualFileSystem(state.project.entries);
  const controller = createWorkspaceSessionController({
    $: (selector) => elements.get(selector),
    state, projectLifecycle, projectStore, clone, isFile, normalizeEditorSettings,
    setStatus: (...args) => calls.push(["status", ...args]),
    appendConsole: (...args) => calls.push(["console", ...args]),
    setDirty: (value) => { state.dirty = value; calls.push(["dirty", value]); },
    formatActiveFile: async () => {},
    renderAll: () => calls.push(["render"]),
    setSidebarView: (view) => calls.push(["sidebar", view]),
    renderSourceChanges: () => calls.push(["source"]),
    openFile: (path) => calls.push(["open", state.project.id, path]),
    createEditor: (entry) => calls.push(["editor", state.project.id, entry]),
    clearConsole: () => calls.push(["clear-console"]),
    closeModal: () => calls.push(["close-modal"]),
    showModal: (id) => calls.push(["show-modal", id]),
    now: () => 10
  });
  return { calls, elements, state, projectLifecycle, projectStore, controller, setConflict: (value) => { conflict = value; } };
}

test("workspace restore drops stale paths and keeps valid cursor snapshots", () => {
  const { state, controller } = fixture();
  state.project.workspaceState = {
    currentPath: "missing.js",
    openFiles: ["missing.js", "src/a.js"],
    expandedPaths: ["src", "missing"],
    editorStates: { "src/a.js": { cursor: 9 }, "missing.js": { cursor: 1 } },
    sidebarView: "search",
    consoleCollapsed: true
  };
  controller.restoreWorkspaceState(state.project);
  assert.equal(state.currentPath, "src/a.js");
  assert.deepEqual(state.openFiles, ["src/a.js"]);
  assert.deepEqual([...state.expandedPaths], ["src"]);
  assert.deepEqual(state.project.workspaceState.editorStates, { "src/a.js": { cursor: 9 } });
  assert.equal(state.sidebarView, "search");
  assert.equal(state.consoleCollapsed, true);
});

test("workspace recovery captures the live editor and project revision without replacing saved data", async () => {
  const { state, projectStore, controller } = fixture();
  state.editorPath = "src/a.js";
  state.editorView = {
    state: { doc: { toString: () => "unsaved editor text" } },
    workspaceSnapshot: () => ({ cursor: 4, scrollTop: 18 })
  };
  await controller.writeRecoverySnapshot();
  assert.equal(projectStore.snapshots.length, 1);
  assert.equal(projectStore.snapshots[0].project.entries.find(isFile).content, "unsaved editor text");
  assert.deepEqual(projectStore.snapshots[0].project.workspaceState.editorStates["src/a.js"], { cursor: 4, scrollTop: 18 });
  assert.ok(projectStore.snapshots[0].revision > 0);
});

test("stale workspace saves preserve conflict state and allow an isolated conflict copy", async () => {
  const { calls, elements, state, projectLifecycle, controller, setConflict } = fixture();
  state.fileSystem.updateFile("src/a.js", "my local work");
  setConflict(true);
  assert.equal(await controller.saveWorkspace(true), false);
  assert.equal(state.projectConflict, true);
  assert.equal(state.dirty, true);
  assert.equal(elements.get("#conflict-save-copy").hidden, false);
  assert.equal(projectLifecycle.saved.entries.find(isFile).content, "saved");

  await controller.saveConflictCopy();
  assert.notEqual(state.project.id, "project-a");
  assert.match(state.project.name, /conflict copy/);
  assert.equal(state.project.entries.find(isFile).content, "my local work");
  assert.equal(state.projectConflict, false);
  assert.ok(calls.some(([type]) => type === "put"));
});

test("project activation detaches the old editor before mounting same-named incoming files", async () => {
  const { calls, state, controller } = fixture();
  const next = { id: "project-b", name: "B", updatedAt: 2, entries: [{ path: "src/a.js", kind: "file", content: "new" }] };
  assert.equal(await controller.activateProject(next, "Opened B", { saveCurrent: false, persist: false }), true);
  const detach = calls.find((call) => call[0] === "editor" && call[2] === null);
  const open = calls.find((call) => call[0] === "open");
  assert.equal(detach[1], "project-a");
  assert.equal(open[1], "project-b");
  assert.equal(state.fileSystem.get("src/a.js").content, "new");
  assert.ok(calls.some(([type, message]) => type === "console" && message === "Opened B"));
});

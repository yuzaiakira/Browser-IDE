import assert from "node:assert/strict";
import test from "node:test";
import { createProjectUiController } from "../src/workspace/project-ui-controller.js";

function fixture({ canSave = true } = {}) {
  const calls = [];
  const state = { project: { id: "current", name: "Current" }, currentPath: "src/main.js", openFiles: ["src/main.js"] };
  const projectLifecycle = {
    async switchTo(id, saveCurrent) {
      calls.push(["switch", id]);
      if (!await saveCurrent()) return null;
      return { id, name: "Target", entries: [] };
    },
    async list() { return [{ id: "saved", name: "Saved" }]; },
    async get(id) { return id === "saved" ? { id, name: "Saved" } : null; },
    async rename(id, name) { calls.push(["rename", id, name]); return { id, name, updatedAt: 20 }; },
    async remove(id) { calls.push(["remove", id]); }
  };
  const controller = createProjectUiController({
    $: () => null, documentObject: {}, state, projectLifecycle, projectStore: { loadWorkspaceState: async () => null },
    createProject: () => ({ id: "created", entries: [] }), saveWorkspace: async () => canSave,
    activateProject: async (...args) => calls.push(["activate", ...args]),
    attachFileSystem() {}, restoreWorkspaceState() {}, setProjectBaseline() {}, firstFile: () => null,
    isFile: (entry) => entry?.kind === "file", projectTemplateDescriptions: {}, createProjectTemplate: () => [],
    renderProjectMeta() { calls.push(["render-meta"]); }, showModal() {}, setStatus() {}, appendConsole() {},
    promptName: (_message, value) => value, confirmDelete: () => true, alertUser: (message) => calls.push(["alert", message])
  });
  return { calls, state, controller };
}

test("project UI controller keeps the active project when current work cannot save", async () => {
  const { calls, controller, state } = fixture({ canSave: false });
  await controller.switchProject("target");
  assert.equal(state.project.id, "current");
  assert.deepEqual(calls, [["switch", "target"]]);
});

test("project UI controller switches only after saving and delegates activation", async () => {
  const { calls, controller } = fixture();
  await controller.switchProject("target");
  assert.deepEqual(calls, [["switch", "target"], ["activate", { id: "target", name: "Target", entries: [] }, "Opened Target.", { saveCurrent: false, persist: false }]]);
});

test("project UI controller refuses to delete the active project", async () => {
  const { calls, controller } = fixture();
  await controller.deleteSavedProject("current");
  assert.deepEqual(calls, [["alert", "Open another project before deleting the active one."]]);
});

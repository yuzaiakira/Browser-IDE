import assert from "node:assert/strict";
import test from "node:test";
import { createProjectIOController } from "../src/workspace/project-io-controller.js";

function fixture({ windowObject = {}, saveResult = true } = {}) {
  const calls = [];
  const elements = {
    "#directory-input": { click: () => calls.push("fallback-picker"), value: "" },
    "#zip-input": { value: "selected.zip" }
  };
  const controller = createProjectIOController({
    $: (selector) => elements[selector], windowObject, state: { project: { id: "p1", name: "Demo", workspaceState: {} } },
    projectStore: { async loadDirectoryHandle() {}, async saveWorkspaceState() {}, async saveDirectoryHandle() {} },
    createProject: (name, entries) => ({ id: "p2", name, entries }),
    activateProject: async (project) => { calls.push(project); return true; },
    saveWorkspace: async () => saveResult,
    syncEditorToFile: () => calls.push("sync-editor"),
    workspaceEntries: () => [{ path: "index.html", kind: "file", content: "<h1>Hi</h1>" }],
    isFile: (entry) => entry.kind === "file",
    downloadBlob: () => {},
    appendConsole: (message, tone) => calls.push({ message, tone }),
    setStatus: (message, tone) => calls.push({ status: message, tone })
  });
  return { controller, calls, elements };
}

test("project IO uses a file-input fallback when native directory access is unavailable", async () => {
  const { controller, calls } = fixture();
  await controller.openProject();
  assert.deepEqual(calls, ["fallback-picker"]);
  await controller.saveProjectToDisk();
  assert.ok(calls.some((item) => item?.message?.includes("Use Export to download a ZIP")));
});

test("project IO preserves user cancellation without treating it as a failure", async () => {
  const { controller, calls } = fixture({ windowObject: { showDirectoryPicker: async () => { throw new DOMException("Canceled", "AbortError"); } } });
  await controller.openProject();
  assert.deepEqual(calls, []);
});

test("project IO does not start host synchronization when the local save fails", async () => {
  let pickerCalls = 0;
  const { controller } = fixture({ saveResult: false, windowObject: { showDirectoryPicker: async () => { pickerCalls += 1; } } });
  await controller.saveProjectToDisk();
  assert.equal(pickerCalls, 0);
});

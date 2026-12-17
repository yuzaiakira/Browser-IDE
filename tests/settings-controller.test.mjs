import assert from "node:assert/strict";
import test from "node:test";
import { createEditorSettingsController } from "../src/settings/settings-controller.js";
import { DEFAULT_EDITOR_SETTINGS } from "../src/settings/editor-settings.js";

function fixture({ workspaceSpecific = false, saveResult = { saved: true, settings: { ...DEFAULT_EDITOR_SETTINGS } }, workspaceStateError = null } = {}) {
  const controls = new Map();
  const $ = (selector) => {
    if (!controls.has(selector)) controls.set(selector, { value: "", checked: false });
    return controls.get(selector);
  };
  const calls = { globalSave: [], stateSave: 0, editor: [], status: [], console: [], closed: 0 };
  const state = {
    editorPreferences: { ...DEFAULT_EDITOR_SETTINGS },
    globalEditorPreferences: { ...DEFAULT_EDITOR_SETTINGS },
    project: { workspaceState: workspaceSpecific ? { workspaceSpecificEditorSettings: true, editorPreferences: { theme: "light" } } : {} },
    currentPath: "src/main.js"
  };
  const controller = createEditorSettingsController({
    $, state,
    persistGlobal(preferences) { calls.globalSave.push(preferences); return saveResult.saved ? { ...saveResult, settings: preferences } : saveResult; },
    scheduleWorkspaceStateSave() { calls.stateSave += 1; },
    async persistWorkspaceStateNow() { calls.stateSave += 1; if (workspaceStateError) throw workspaceStateError; },
    recreateEditor(entry) { calls.editor.push(entry); },
    findEntry(path) { return { path }; },
    setStatus(...args) { calls.status.push(args); },
    appendConsole(...args) { calls.console.push(args); },
    closeModal() { calls.closed += 1; }
  });
  return { $, calls, controller, state };
}

test("settings controller renders persisted values and restores safe defaults", () => {
  const { $, controller, state } = fixture({ workspaceSpecific: true });
  state.editorPreferences = { ...DEFAULT_EDITOR_SETTINGS, theme: "light", fontSize: 17, wordWrap: true };
  controller.render();
  assert.equal($("#editor-theme").value, "light");
  assert.equal($("#editor-font-size").value, "17");
  assert.equal($("#editor-word-wrap").checked, true);
  assert.equal($("#workspace-editor-settings").checked, true);
  controller.restoreDefaults();
  assert.equal($("#editor-theme").value, DEFAULT_EDITOR_SETTINGS.theme);
  assert.equal($("#editor-font-size").value, String(DEFAULT_EDITOR_SETTINGS.fontSize));
  assert.equal($("#editor-word-wrap").checked, DEFAULT_EDITOR_SETTINGS.wordWrap);
});

test("applying global settings persists preferences and refreshes the active editor", async () => {
  const { $, calls, controller, state } = fixture();
  controller.render();
  $("#editor-theme").value = "light";
  $("#editor-font-size").value = "18";
  $("#editor-word-wrap").checked = true;
  assert.equal(await controller.apply(), true);
  assert.equal(calls.globalSave.length, 1);
  assert.equal(state.globalEditorPreferences.fontSize, 18);
  assert.equal(state.editorPreferences.theme, "light");
  assert.equal(state.project.workspaceState.editorPreferences, undefined);
  assert.equal(calls.stateSave, 1);
  assert.deepEqual(calls.editor, [{ path: "src/main.js" }]);
  assert.equal(calls.closed, 1);
});

test("workspace-only settings persist with their project without changing global preferences", async () => {
  const { $, calls, controller, state } = fixture();
  controller.render();
  $("#workspace-editor-settings").checked = true;
  $("#editor-tab-size").value = "4";
  await controller.apply();
  assert.equal(calls.globalSave.length, 0);
  assert.equal(state.project.workspaceState.workspaceSpecificEditorSettings, true);
  assert.equal(state.project.workspaceState.editorPreferences.tabSize, 4);
  assert.equal(state.globalEditorPreferences.tabSize, DEFAULT_EDITOR_SETTINGS.tabSize);
  assert.equal(calls.stateSave, 1);
});

test("global storage failure reports the error and does not apply or close the settings dialog", async () => {
  const failure = new Error("quota exceeded");
  const { $, calls, controller, state } = fixture({ saveResult: { saved: false, error: failure } });
  $("#editor-theme").value = "light";
  assert.equal(await controller.apply(), false);
  assert.equal(state.editorPreferences.theme, "dark");
  assert.equal(calls.stateSave, 0);
  assert.equal(calls.editor.length, 0);
  assert.equal(calls.closed, 0);
  assert.match(calls.console[0][0], /quota exceeded/);
});

test("workspace settings stay in the dialog and report persistence errors", async () => {
  const { $, calls, controller, state } = fixture({ workspaceStateError: new Error("database full") });
  controller.render();
  $("#workspace-editor-settings").checked = true;
  $("#editor-font-size").value = "18";
  assert.equal(await controller.apply(), false);
  assert.equal(state.editorPreferences.fontSize, DEFAULT_EDITOR_SETTINGS.fontSize);
  assert.equal(calls.editor.length, 0);
  assert.equal(calls.closed, 0);
  assert.match(calls.console[0][0], /database full/);
});

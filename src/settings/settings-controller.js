import { DEFAULT_EDITOR_SETTINGS, normalizeEditorSettings } from "./editor-settings.js";

const FIELDS = Object.freeze({
  theme: ["editor-theme", "value"],
  fontFamily: ["editor-font", "value"],
  fontSize: ["editor-font-size", "value", String],
  tabSize: ["editor-tab-size", "value", String],
  indentation: ["editor-indentation", "value"],
  wordWrap: ["editor-word-wrap", "checked"],
  lineNumbers: ["editor-line-numbers", "checked"],
  autosaveDelay: ["editor-autosave-delay", "value", String],
  formatOnSave: ["editor-format-on-save", "checked"],
  printWidth: ["editor-print-width", "value", String],
  singleQuote: ["editor-single-quote", "checked"]
});

export function createEditorSettingsController({
  $, state, persistGlobal, scheduleWorkspaceStateSave, persistWorkspaceStateNow, recreateEditor,
  findEntry, setStatus, appendConsole, closeModal,
  defaults = DEFAULT_EDITOR_SETTINGS
}) {
  function render() {
    for (const [key, [id, property, format = (value) => value]] of Object.entries(FIELDS)) {
      $(`#${id}`)[property] = format(state.editorPreferences[key]);
    }
    $("#workspace-editor-settings").checked = Boolean(state.project?.workspaceState?.workspaceSpecificEditorSettings);
  }

  function read() {
    return normalizeEditorSettings(Object.fromEntries(
      Object.entries(FIELDS).map(([key, [id, property]]) => [key, $(`#${id}`)[property]])
    ));
  }

  function restoreDefaults() {
    for (const [key, [id, property, format = (value) => value]] of Object.entries(FIELDS)) {
      $(`#${id}`)[property] = format(defaults[key]);
    }
  }

  async function apply() {
    const preferences = read();
    const workspaceSpecific = $("#workspace-editor-settings").checked;
    let globalResult = null;
    if (!workspaceSpecific) {
      globalResult = persistGlobal(preferences);
      if (!globalResult.saved) {
        setStatus("Editor settings apply until this tab closes", "error");
        appendConsole(`Could not persist editor settings: ${globalResult.error?.message || globalResult.error}`, "error");
        return false;
      }
    }
    if (state.project) {
      const previousWorkspaceState = state.project.workspaceState;
      const workspaceState = { ...(state.project.workspaceState || {}) };
      if (workspaceSpecific) {
        workspaceState.workspaceSpecificEditorSettings = true;
        workspaceState.editorPreferences = preferences;
      } else {
        delete workspaceState.workspaceSpecificEditorSettings;
        delete workspaceState.editorPreferences;
      }
      state.project.workspaceState = workspaceState;
      try {
        if (persistWorkspaceStateNow) await persistWorkspaceStateNow();
        else scheduleWorkspaceStateSave();
      } catch (error) {
        state.project.workspaceState = previousWorkspaceState;
        setStatus("Could not save editor settings", "error");
        appendConsole(`Could not save editor settings: ${error.message || error}`, "error");
        return false;
      }
    }
    if (globalResult) state.globalEditorPreferences = globalResult.settings;
    state.editorPreferences = preferences;
    if (state.currentPath) recreateEditor(findEntry(state.currentPath));
    setStatus("Editor settings applied", "success");
    closeModal();
    return true;
  }

  return Object.freeze({ render, read, apply, restoreDefaults });
}

import { loadRuntimeSettings } from "../settings/runtime-settings.js";
import { loadEditorSettings } from "../settings/editor-settings.js";
import { loadKeyboardShortcuts } from "../settings/keyboard-shortcuts.js";

export const DEFAULT_RUNTIME_ENDPOINT = "https://emkc.org/api/v2/piston/execute";
export const DEFAULT_RUNTIME_CATALOG_ENDPOINT = "https://emkc.org/api/v2/piston/runtimes";
export const MAX_IMPORTED_FILES = 2000;
export const MAX_IMPORTED_ARCHIVE = 32 * 1024 * 1024;
export const MAX_IMPORTED_BYTES = 100 * 1024 * 1024;

export function createAppState(storage) {
  if (storage === undefined) {
    try {
      storage = globalThis.localStorage;
    } catch {
      storage = null;
    }
  }
  const recoveryTabId = globalThis.crypto?.randomUUID?.() || `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return {
    project: null,
    fileSystem: null,
    baselineEntries: [],
    currentPath: null,
    openFiles: [],
    expandedPaths: new Set(["src", "examples"]),
    sidebarView: "explorer",
    commandSelection: 0,
    commandMode: "commands",
    commandReturnFocus: null,
    editorView: null,
    editorPath: null,
    editorGeneration: 0,
    saveTimer: null,
    workspaceStateTimer: null,
    recoveryTimer: null,
    recoveryWrite: Promise.resolve(),
    recoveryTabId,
    recoveryRevision: 0,
    pendingRecoveries: [],
    activeRecovery: null,
    dirty: false,
    projectConflict: false,
    pendingWorkspaceReplacement: null,
    lastWorkspaceReplacement: null,
    consoleCollapsed: false,
    clipboard: null,
    contextTargetPath: null,
    draggedPath: null,
    settings: loadRuntimeSettings(storage, DEFAULT_RUNTIME_ENDPOINT, DEFAULT_RUNTIME_CATALOG_ENDPOINT),
    keyboardShortcuts: loadKeyboardShortcuts(storage),
    globalEditorPreferences: loadEditorSettings(storage),
    editorPreferences: loadEditorSettings(storage)
  };
}

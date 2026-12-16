import { loadRuntimeSettings } from "../settings/runtime-settings.js";

export const DEFAULT_RUNTIME_ENDPOINT = "https://emkc.org/api/v2/piston/execute";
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
  return {
    project: null,
    fileSystem: null,
    baselineEntries: [],
    currentPath: null,
    openFiles: [],
    expandedPaths: new Set(["src", "examples"]),
    sidebarView: "explorer",
    commandSelection: 0,
    editorView: null,
    editorGeneration: 0,
    saveTimer: null,
    dirty: false,
    projectConflict: false,
    consoleCollapsed: false,
    clipboard: null,
    contextTargetPath: null,
    draggedPath: null,
    settings: loadRuntimeSettings(storage, DEFAULT_RUNTIME_ENDPOINT)
  };
}

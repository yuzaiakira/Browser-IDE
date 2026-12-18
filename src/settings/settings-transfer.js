import { DEFAULT_EDITOR_SETTINGS, EDITOR_SETTINGS_KEY, loadEditorSettings, normalizeEditorSettings } from "./editor-settings.js";
import { DEFAULT_KEYBOARD_SHORTCUTS, KEYBOARD_SHORTCUTS_KEY, loadKeyboardShortcuts, validateKeyboardShortcuts } from "./keyboard-shortcuts.js";
import { loadPreviewPreferences, normalizePreviewPreferences, PREVIEW_PREFERENCES_KEY } from "../preview/viewport-controller.js";

export const SETTINGS_BUNDLE_SCHEMA = "browser-ide-settings";
export const SETTINGS_BUNDLE_VERSION = 1;

const MAX_BUNDLE_CHARACTERS = 32_000;
const PERSISTED_KEYS = Object.freeze([EDITOR_SETTINGS_KEY, KEYBOARD_SHORTCUTS_KEY, PREVIEW_PREFERENCES_KEY]);

export function createSettingsBundle(storage = safeStorage()) {
  return {
    schema: SETTINGS_BUNDLE_SCHEMA,
    version: SETTINGS_BUNDLE_VERSION,
    editor: loadEditorSettings(storage),
    shortcuts: loadKeyboardShortcuts(storage),
    preview: loadPreviewPreferences(storage)
  };
}

export function parseSettingsBundle(input) {
  if (typeof input === "string" && input.length > MAX_BUNDLE_CHARACTERS) {
    throw new Error("Settings file is too large to import.");
  }
  let value;
  try { value = typeof input === "string" ? JSON.parse(input) : input; }
  catch { throw new Error("Settings file is not valid JSON."); }
  if (!isRecord(value) || value.schema !== SETTINGS_BUNDLE_SCHEMA || value.version !== SETTINGS_BUNDLE_VERSION) {
    throw new Error(`Unsupported settings format. Expected ${SETTINGS_BUNDLE_SCHEMA} version ${SETTINGS_BUNDLE_VERSION}.`);
  }
  if (!hasOnlyKeys(value, ["schema", "version", "editor", "shortcuts", "preview"])) {
    throw new Error("Settings file contains unsupported fields.");
  }
  const editor = validateEditor(value.editor);
  const shortcuts = validateShortcuts(value.shortcuts);
  const preview = validatePreview(value.preview);
  return { schema: SETTINGS_BUNDLE_SCHEMA, version: SETTINGS_BUNDLE_VERSION, editor, shortcuts, preview };
}

export function persistSettingsBundle(storage, input) {
  if (!storage?.getItem || !storage?.setItem || !storage?.removeItem) {
    throw new Error("Browser storage is unavailable; settings were not imported.");
  }
  const bundle = parseSettingsBundle(input);
  const values = [bundle.editor, bundle.shortcuts, bundle.preview];
  const previous = PERSISTED_KEYS.map((key) => storage.getItem(key));
  try {
    PERSISTED_KEYS.forEach((key, index) => storage.setItem(key, JSON.stringify(values[index])));
  } catch (error) {
    PERSISTED_KEYS.forEach((key, index) => {
      try {
        if (previous[index] === null) storage.removeItem(key);
        else storage.setItem(key, previous[index]);
      } catch { /* best-effort rollback; report the original storage failure */ }
    });
    throw new Error(`Settings could not be imported because browser storage failed: ${error.message || error}`, { cause: error });
  }
  return bundle;
}

function validateEditor(value) {
  if (!isRecord(value) || !hasOnlyKeys(value, Object.keys(DEFAULT_EDITOR_SETTINGS))) {
    throw new Error("Settings file has invalid editor preferences.");
  }
  const normalized = normalizeEditorSettings(value);
  for (const key of Object.keys(DEFAULT_EDITOR_SETTINGS)) {
    if (!Object.hasOwn(value, key) || !sameValue(normalized[key], value[key])) {
      throw new Error(`Settings file has an invalid editor preference: ${key}.`);
    }
  }
  return normalized;
}

function validateShortcuts(value) {
  const result = validateKeyboardShortcuts(value);
  if (!result.valid || !isRecord(value) || !hasOnlyKeys(value, Object.keys(DEFAULT_KEYBOARD_SHORTCUTS)) || Object.keys(value).length !== Object.keys(DEFAULT_KEYBOARD_SHORTCUTS).length) {
    throw new Error(`Settings file has invalid keyboard shortcuts${result.error ? `: ${result.error}` : "."}`);
  }
  return result.shortcuts;
}

function validatePreview(value) {
  if (!isRecord(value) || !hasOnlyKeys(value, ["mode", "width", "height"])) {
    throw new Error("Settings file has invalid preview preferences.");
  }
  const normalized = normalizePreviewPreferences(value);
  if (value.mode !== normalized.mode || value.width !== normalized.width || value.height !== normalized.height) {
    throw new Error("Settings file has an unsupported preview viewport value.");
  }
  return normalized;
}

function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function sameValue(left, right) {
  return typeof left === "number" ? Number.isInteger(right) && left === right : left === right;
}

function safeStorage() {
  try { return globalThis.localStorage; }
  catch { return null; }
}

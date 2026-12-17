export const EDITOR_SETTINGS_KEY = "browser-ide-editor-settings";

export const DEFAULT_EDITOR_SETTINGS = Object.freeze({
  theme: "dark",
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  fontSize: 13,
  tabSize: 2,
  indentation: "spaces",
  wordWrap: false,
  lineNumbers: true,
  autosaveDelay: 550,
  formatOnSave: false,
  printWidth: 100,
  singleQuote: true
});

const FONT_FAMILIES = new Set([
  DEFAULT_EDITOR_SETTINGS.fontFamily,
  "Consolas, Menlo, monospace",
  "Monaco, Menlo, monospace",
  "monospace"
]);

export function normalizeEditorSettings(value = {}) {
  const source = value && typeof value === "object" ? value : {};
  return {
    theme: source.theme === "light" ? "light" : "dark",
    fontFamily: FONT_FAMILIES.has(source.fontFamily) ? source.fontFamily : DEFAULT_EDITOR_SETTINGS.fontFamily,
    fontSize: boundedInteger(source.fontSize, 13, 11, 22),
    tabSize: [2, 4, 8].includes(Number(source.tabSize)) ? Number(source.tabSize) : 2,
    indentation: source.indentation === "tabs" ? "tabs" : "spaces",
    wordWrap: source.wordWrap === true,
    lineNumbers: source.lineNumbers !== false,
    autosaveDelay: boundedInteger(source.autosaveDelay, 550, 300, 3000),
    formatOnSave: source.formatOnSave === true,
    printWidth: [80, 100, 120].includes(Number(source.printWidth)) ? Number(source.printWidth) : 100,
    singleQuote: source.singleQuote !== false
  };
}

export function loadEditorSettings(storage) {
  const target = resolveStorage(storage);
  try {
    const raw = target?.getItem(EDITOR_SETTINGS_KEY);
    return normalizeEditorSettings(raw ? JSON.parse(raw) : {});
  } catch {
    return { ...DEFAULT_EDITOR_SETTINGS };
  }
}

export function saveEditorSettings(storage, settings) {
  const target = resolveStorage(storage);
  if (!target) return { saved: false, error: new Error("Browser storage is unavailable.") };
  const normalized = normalizeEditorSettings(settings);
  try {
    target.setItem(EDITOR_SETTINGS_KEY, JSON.stringify(normalized));
    return { saved: true, settings: normalized };
  } catch (error) {
    return { saved: false, error };
  }
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage; }
  catch { return null; }
}

function boundedInteger(value, fallback, min, max) {
  const number = Number(value);
  return Number.isInteger(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

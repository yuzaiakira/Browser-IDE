export const KEYBOARD_SHORTCUTS_KEY = "browser-ide-keyboard-shortcuts";

export const DEFAULT_KEYBOARD_SHORTCUTS = Object.freeze({
  save: "Mod+S",
  export: "Mod+Shift+S",
  search: "Mod+Shift+F",
  palette: "Mod+P",
  run: "Mod+Enter",
  closeTab: "Mod+W"
});

const MODIFIER_ORDER = ["Mod", "Ctrl", "Meta", "Alt", "Shift"];
const ACTIONS = Object.keys(DEFAULT_KEYBOARD_SHORTCUTS);
const RESERVED_SHORTCUTS = new Set(["Mod+L", "Mod+N", "Mod+R", "Mod+T", "Mod+Shift+I", "Ctrl+L", "Ctrl+N", "Ctrl+R", "Ctrl+T", "Ctrl+Shift+I", "Meta+L", "Meta+N", "Meta+R", "Meta+T", "Meta+Shift+I"]);
const VALID_KEYS = /^(?:[A-Z0-9]|ENTER|ESCAPE|SPACE|TAB|BACKSPACE|DELETE|ARROW(?:UP|DOWN|LEFT|RIGHT)|F(?:[1-9]|1[0-2]))$/;

export function normalizeShortcut(value) {
  const parts = String(value || "").split("+").map((part) => part.trim());
  if (parts.length < 2 || parts.some((part) => !part)) return null;
  const rawKey = parts.pop();
  const key = canonicalKey(rawKey);
  if (!key || !VALID_KEYS.test(key)) return null;
  const modifiers = parts.map((part) => {
    const value = part.toLowerCase();
    return MODIFIER_ORDER.find((modifier) => modifier.toLowerCase() === value) || null;
  });
  if (modifiers.some((modifier) => !modifier) || new Set(modifiers).size !== modifiers.length) return null;
  if (modifiers.includes("Mod") && (modifiers.includes("Ctrl") || modifiers.includes("Meta"))) return null;
  return [...MODIFIER_ORDER.filter((modifier) => modifiers.includes(modifier)), displayKey(key)].join("+");
}

export function validateKeyboardShortcuts(value = {}) {
  const shortcuts = {};
  for (const action of ACTIONS) {
    const shortcut = normalizeShortcut(value[action] ?? DEFAULT_KEYBOARD_SHORTCUTS[action]);
    if (!shortcut) return { valid: false, shortcuts: null, error: `${action} must use a supported key combination such as Mod+K.` };
    if (RESERVED_SHORTCUTS.has(shortcut)) return { valid: false, shortcuts: null, error: `${shortcut} is reserved by the browser and cannot be assigned.` };
    shortcuts[action] = shortcut;
  }
  const owners = new Map();
  for (const [action, shortcut] of Object.entries(shortcuts)) {
    const owner = owners.get(shortcut);
    if (owner) return { valid: false, shortcuts: null, error: `${shortcut} is assigned to both ${owner} and ${action}.` };
    owners.set(shortcut, action);
  }
  return { valid: true, shortcuts, error: null };
}

export function loadKeyboardShortcuts(storage) {
  const defaults = { ...DEFAULT_KEYBOARD_SHORTCUTS };
  const target = resolveStorage(storage);
  try {
    const raw = target?.getItem(KEYBOARD_SHORTCUTS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const result = validateKeyboardShortcuts(parsed);
    return result.valid ? result.shortcuts : defaults;
  } catch {
    return defaults;
  }
}

export function saveKeyboardShortcuts(storage, value) {
  const target = resolveStorage(storage);
  if (!target) return { saved: false, error: new Error("Browser storage is unavailable.") };
  const result = validateKeyboardShortcuts(value);
  if (!result.valid) return { saved: false, error: new Error(result.error) };
  try {
    target.setItem(KEYBOARD_SHORTCUTS_KEY, JSON.stringify(result.shortcuts));
    return { saved: true, shortcuts: result.shortcuts };
  } catch (error) {
    return { saved: false, error };
  }
}

export function matchesKeyboardShortcut(event, shortcut, platform = globalThis.navigator?.platform || "") {
  const canonical = normalizeShortcut(shortcut);
  if (!canonical) return false;
  const parts = canonical.split("+");
  const key = parts.pop();
  const has = (modifier) => parts.includes(modifier);
  const usesMod = has("Mod");
  const isApple = /Mac|iPhone|iPad|iPod/i.test(platform);
  const ctrl = has("Ctrl") || (usesMod && !isApple);
  const meta = has("Meta") || (usesMod && isApple);
  return Boolean(event.ctrlKey) === ctrl && Boolean(event.metaKey) === meta &&
    Boolean(event.altKey) === has("Alt") && Boolean(event.shiftKey) === has("Shift") &&
    canonicalKey(event.key) === canonicalKey(key);
}

function canonicalKey(value) {
  if (value === " ") return "SPACE";
  const text = String(value || "").trim();
  if (text.length === 1) return text.toUpperCase();
  return text.replaceAll(" ", "").toUpperCase();
}

function displayKey(key) {
  const labels = { ENTER: "Enter", ESCAPE: "Escape", SPACE: "Space", TAB: "Tab", BACKSPACE: "Backspace", DELETE: "Delete", ARROWUP: "ArrowUp", ARROWDOWN: "ArrowDown", ARROWLEFT: "ArrowLeft", ARROWRIGHT: "ArrowRight" };
  return labels[key] || key;
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage; }
  catch { return null; }
}

import { DEFAULT_KEYBOARD_SHORTCUTS, saveKeyboardShortcuts, validateKeyboardShortcuts } from "./keyboard-shortcuts.js";

const INPUT_IDS = Object.freeze({
  save: "#shortcut-save",
  export: "#shortcut-export",
  search: "#shortcut-search",
  palette: "#shortcut-palette",
  run: "#shortcut-run",
  closeTab: "#shortcut-close-tab"
});

export function createKeyboardShortcutsController({ $, state, persist = saveKeyboardShortcuts }) {
  function candidate() {
    return Object.fromEntries(Object.entries(INPUT_IDS).map(([action, selector]) => [action, $(selector).value]));
  }

  function setStatus(message, invalid = false) {
    const status = $("#shortcut-status");
    status.textContent = message;
    status.classList.toggle("is-error", invalid);
  }

  function validate() {
    const result = validateKeyboardShortcuts(candidate());
    setStatus(result.valid ? "No shortcut conflicts." : result.error, !result.valid);
    return result;
  }

  function render() {
    for (const [action, selector] of Object.entries(INPUT_IDS)) $(selector).value = state.keyboardShortcuts?.[action] || DEFAULT_KEYBOARD_SHORTCUTS[action];
    validate();
  }

  function bind() {
    for (const selector of Object.values(INPUT_IDS)) $(selector).addEventListener("input", validate);
  }

  function apply() {
    const result = validateKeyboardShortcuts(candidate());
    if (!result.valid) { setStatus(result.error, true); return false; }
    const saved = persist(undefined, result.shortcuts);
    if (!saved.saved) { setStatus(`Could not save keyboard shortcuts: ${saved.error?.message || "browser storage is unavailable"}`, true); return false; }
    state.keyboardShortcuts = saved.shortcuts;
    setStatus("Keyboard shortcuts saved.");
    return true;
  }

  function restoreDefaults() {
    for (const [action, selector] of Object.entries(INPUT_IDS)) $(selector).value = DEFAULT_KEYBOARD_SHORTCUTS[action];
    return apply();
  }

  return { render, bind, validate, apply, restoreDefaults };
}

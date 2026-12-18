export const PREVIEW_PREFERENCES_KEY = "browser-ide-preview-preferences";
export const PREVIEW_VIEWPORT_PRESETS = Object.freeze({
  responsive: null,
  desktop: Object.freeze({ width: 1280, height: 800 }),
  tablet: Object.freeze({ width: 768, height: 1024 }),
  mobile: Object.freeze({ width: 390, height: 844 })
});

function safeLocalStorage() {
  try { return globalThis.localStorage; }
  catch { return null; }
}

export function normalizePreviewPreferences(value = {}) {
  const mode = Object.hasOwn(PREVIEW_VIEWPORT_PRESETS, value.mode) || value.mode === "custom" ? value.mode : "responsive";
  const numeric = (input, fallback, min, max) => {
    const number = Number(input);
    return Number.isFinite(number) ? Math.round(Math.max(min, Math.min(max, number))) : fallback;
  };
  return {
    mode,
    width: numeric(value.width, 390, 320, 1920),
    height: numeric(value.height, 844, 320, 1440)
  };
}

export function loadPreviewPreferences(storage = safeLocalStorage()) {
  try {
    const raw = storage?.getItem(PREVIEW_PREFERENCES_KEY);
    return raw ? normalizePreviewPreferences(JSON.parse(raw)) : normalizePreviewPreferences();
  } catch {
    return normalizePreviewPreferences();
  }
}

export function savePreviewPreferences(preferences, storage = safeLocalStorage()) {
  const normalized = normalizePreviewPreferences(preferences);
  if (!storage?.setItem) throw new Error("Browser storage is unavailable; preview dimensions were not saved.");
  storage.setItem(PREVIEW_PREFERENCES_KEY, JSON.stringify(normalized));
  return normalized;
}

export function applyPreviewViewport(wrapper, frame, preferences, scale = 1) {
  const settings = normalizePreviewPreferences(preferences);
  const preset = PREVIEW_VIEWPORT_PRESETS[settings.mode];
  const viewport = preset || (settings.mode === "custom" ? settings : null);
  wrapper.classList.toggle("simulated-viewport", Boolean(viewport));
  if (!viewport) {
    delete wrapper.dataset.viewport;
    frame.style.width = "";
    frame.style.height = "";
    frame.style.maxWidth = "";
    frame.style.flex = "";
    frame.style.transform = "";
    return;
  }
  wrapper.dataset.viewport = settings.mode;
  frame.style.width = `${viewport.width}px`;
  frame.style.height = `${viewport.height}px`;
  frame.style.maxWidth = "none";
  frame.style.flex = "none";
  frame.style.transform = `scale(${Math.max(0.1, Math.min(1, scale))})`;
}

export function createPreviewViewportController({
  wrapper,
  frame,
  modeInput,
  widthInput,
  heightInput,
  customFields,
  storage = safeLocalStorage(),
  windowObject = globalThis.window,
  ResizeObserverClass = globalThis.ResizeObserver,
  setStatus = () => {}
}) {
  let preferences = loadPreviewPreferences(storage);
  const modeOptions = new Set(["responsive", "desktop", "tablet", "mobile", "custom"]);

  function apply() {
    const preset = PREVIEW_VIEWPORT_PRESETS[preferences.mode];
    const viewport = preset || (preferences.mode === "custom" ? preferences : null);
    const width = wrapper.clientWidth - 24;
    const height = wrapper.clientHeight - 24;
    const scale = viewport ? Math.min(1, width / viewport.width, height / viewport.height) : 1;
    applyPreviewViewport(wrapper, frame, preferences, scale);
    modeInput.value = preferences.mode;
    widthInput.value = String(preferences.width);
    heightInput.value = String(preferences.height);
    widthInput.disabled = heightInput.disabled = preferences.mode !== "custom";
    customFields.hidden = preferences.mode !== "custom";
  }

  function commit(next) {
    try {
      preferences = savePreviewPreferences(next, storage);
      apply();
      setStatus("Preview viewport saved", "success");
    } catch (error) {
      setStatus(`Could not save preview preferences: ${error.message || error}`, "error");
      apply();
    }
  }

  const commitMode = () => {
    const mode = modeOptions.has(modeInput.value) ? modeInput.value : "responsive";
    commit({ ...preferences, mode });
  };
  modeInput.addEventListener("change", commitMode);
  const commitCustom = () => commit({ mode: "custom", width: widthInput.value, height: heightInput.value });
  widthInput.addEventListener("change", commitCustom);
  heightInput.addEventListener("change", commitCustom);
  const observer = ResizeObserverClass ? new ResizeObserverClass(apply) : null;
  observer?.observe(wrapper);
  if (!observer) windowObject?.addEventListener("resize", apply);
  apply();

  return {
    get preferences() { return { ...preferences }; },
    setPreferences(next) { commit(next); },
    restoreDefaults() { commit(normalizePreviewPreferences()); },
    apply,
    destroy() {
      observer?.disconnect();
      if (!observer) windowObject?.removeEventListener("resize", apply);
      modeInput.removeEventListener("change", commitMode);
      widthInput.removeEventListener("change", commitCustom);
      heightInput.removeEventListener("change", commitCustom);
    }
  };
}

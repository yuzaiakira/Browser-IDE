import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPreviewViewport,
  createPreviewViewportController,
  loadPreviewPreferences,
  normalizePreviewPreferences,
  PREVIEW_PREFERENCES_KEY
} from "../src/preview/viewport-controller.js";

function input(value = "") {
  const listeners = new Map();
  return {
    value,
    disabled: false,
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
    dispatch(type) { listeners.get(type)?.(); },
    get listenerCount() { return listeners.size; }
  };
}

function viewportHarness(storage = { getItem: () => null, setItem() {} }) {
  const wrapper = {
    clientWidth: 420,
    clientHeight: 700,
    dataset: {},
    classes: new Set(),
    classList: { toggle(name, enabled) { enabled ? wrapper.classes.add(name) : wrapper.classes.delete(name); } }
  };
  const frame = { style: {} };
  const modeInput = input();
  const widthInput = input();
  const heightInput = input();
  const customFields = { hidden: true };
  const statuses = [];
  const controller = createPreviewViewportController({
    wrapper, frame, modeInput, widthInput, heightInput, customFields, storage,
    windowObject: { addEventListener() {}, removeEventListener() {} },
    ResizeObserverClass: null,
    setStatus: (...args) => statuses.push(args)
  });
  return { wrapper, frame, modeInput, widthInput, heightInput, customFields, controller, statuses, storage };
}

test("preview viewport preferences validate preset names and bound custom dimensions", () => {
  assert.deepEqual(normalizePreviewPreferences({ mode: "invalid", width: 9999, height: 1 }), { mode: "responsive", width: 1920, height: 320 });
  assert.deepEqual(normalizePreviewPreferences({ mode: "custom", width: "640", height: "900" }), { mode: "custom", width: 640, height: 900 });
});

test("preview viewport settings persist and apply device CSS viewports", () => {
  const values = new Map([[PREVIEW_PREFERENCES_KEY, JSON.stringify({ mode: "tablet", width: 768, height: 1024 })]]);
  const h = viewportHarness({ getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) });
  assert.equal(h.wrapper.dataset.viewport, "tablet");
  assert.equal(h.frame.style.width, "768px");
  assert.equal(h.frame.style.height, "1024px");
  assert.equal(h.modeInput.value, "tablet");

  h.modeInput.value = "custom";
  h.modeInput.dispatch("change");
  assert.equal(h.customFields.hidden, false);
  assert.equal(h.widthInput.disabled, false);
  h.widthInput.value = "640";
  h.heightInput.value = "960";
  h.widthInput.value = "720";
  h.widthInput.dispatch("change");
  assert.equal(h.wrapper.dataset.viewport, "custom");
  assert.equal(h.frame.style.width, "720px");
  assert.deepEqual(JSON.parse(values.get(PREVIEW_PREFERENCES_KEY)), { mode: "custom", width: 720, height: 960 });

  h.controller.restoreDefaults();
  assert.equal(h.wrapper.classes.has("simulated-viewport"), false);
  assert.equal(h.frame.style.width, "");
  assert.equal(h.customFields.hidden, true);
  assert.equal(loadPreviewPreferences({ getItem: (key) => values.get(key) }).mode, "responsive");
  h.controller.destroy();
  assert.equal(h.modeInput.listenerCount, 0, "destroy removes registered event listeners");
});

test("viewport scaling fits the selected device into the available preview panel", () => {
  const wrapper = { dataset: {}, classList: { toggle() {} } };
  const frame = { style: {} };
  applyPreviewViewport(wrapper, frame, { mode: "mobile" }, 0.5);
  assert.equal(frame.style.width, "390px");
  assert.equal(frame.style.transform, "scale(0.5)");
});

test("preview settings report unavailable persistent storage without claiming success", () => {
  const h = viewportHarness({ getItem: () => null, setItem() { throw new Error("quota exceeded"); } });
  h.modeInput.value = "mobile";
  h.modeInput.dispatch("change");
  assert.ok(h.statuses.some(([message, level]) => message.includes("quota exceeded") && level === "error"));
  assert.equal(h.controller.preferences.mode, "responsive");
  h.controller.destroy();
});

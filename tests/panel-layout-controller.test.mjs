import assert from "node:assert/strict";
import test from "node:test";
import { createPanelLayoutController } from "../src/ui/panel-layout-controller.js";

class Style {
  values = new Map();
  getPropertyValue(name) { return this.values.get(name) || ""; }
  setProperty(name, value) { this.values.set(name, value); }
  removeProperty(name) { this.values.delete(name); }
}

class Classes {
  values = new Set();
  contains(name) { return this.values.has(name); }
  toggle(name, force) {
    const shouldAdd = force ?? !this.values.has(name);
    if (shouldAdd) this.values.add(name); else this.values.delete(name);
    return shouldAdd;
  }
  remove(name) { this.values.delete(name); }
}

function makeElement({ width = 1400, height = 800, left = 0, right = 1400, bottom = 800 } = {}) {
  const listeners = new Map();
  return {
    style: new Style(), classes: new Classes(), attributes: {}, listeners,
    clientHeight: height,
    getBoundingClientRect: () => ({ width, height, left, right, bottom }),
    addEventListener(name, callback) { listeners.set(name, callback); },
    setAttribute(name, value) { this.attributes[name] = value; },
    querySelector(selector) { return this.children?.[selector] || null; },
    querySelectorAll() { return this.handles || []; }
  };
}

test("panel layout clamps keyboard resizing, persists per workspace, and restores defaults", () => {
  const workspace = makeElement();
  const mainColumn = makeElement({ width: 700, height: 800, left: 52, right: 752, bottom: 800 });
  const handles = Object.fromEntries(["sidebar", "right", "console"].map((name) => [name, {
    dataset: { resize: name }, attributes: {}, listeners: new Map(),
    addEventListener(event, callback) { this.listeners.set(event, callback); },
    setAttribute(attribute, value) { this.attributes[attribute] = value; }
  }]));
  const sidebar = { classList: new Classes() };
  const rightPanel = { classList: new Classes() };
  workspace.handles = Object.values(handles);
  workspace.children = {
    '.sidebar': sidebar,
    '.right-panel': rightPanel,
    '[data-resize="sidebar"]': handles.sidebar,
    '[data-resize="right"]': handles.right,
    '[data-resize="console"]': handles.console
  };
  const defaults = { "--activity": "52px", "--sidebar": "255px", "--right": "345px" };
  const windowListeners = new Map();
  const windowObject = {
    addEventListener: (name, callback) => windowListeners.set(name, callback),
    removeEventListener: (name) => windowListeners.delete(name),
    getComputedStyle: (element) => ({ getPropertyValue: (name) => element.style.getPropertyValue(name) || (element === workspace ? defaults[name] || "" : "") })
  };
  const state = { project: { id: "layout-project", workspaceState: { panelSizes: { sidebar: 300, right: 410, console: 260 }, panelVisibility: { sidebarCollapsed: true } } } };
  let saves = 0;
  const controller = createPanelLayoutController({ workspace, mainColumn, state, windowObject, scheduleWorkspaceStateSave: () => { saves += 1; } });
  controller.restoreForProject();
  assert.deepEqual(controller.snapshot(), { sidebar: 300, right: 410, console: 260 });
  assert.equal(sidebar.classList.contains("is-hidden"), true);
  const event = { currentTarget: handles.sidebar, key: "ArrowRight", altKey: false, preventDefault() { this.prevented = true; } };
  handles.sidebar.listeners.get("keydown")(event);
  assert.equal(workspace.style.getPropertyValue("--sidebar"), "310px");
  assert.equal(handles.sidebar.attributes["aria-valuenow"], "310");
  assert.equal(state.project.workspaceState.panelSizes.sidebar, 310);
  assert.equal(saves, 1);
  assert.equal(controller.apply("right", 1000), 600);
  assert.equal(controller.snapshot().right, 600);
  controller.resetLayout();
  assert.deepEqual(controller.snapshot(), { sidebar: 255, right: 345, console: 232 });
  assert.equal(sidebar.classList.contains("is-hidden"), false);
  assert.equal(saves, 2);
  controller.dispose();
  assert.equal(windowListeners.size, 0);
});

test("panel layout exports and imports bounded project preferences and persists visibility", () => {
  const workspace = makeElement();
  const mainColumn = makeElement({ width: 700, height: 800, left: 52, right: 752, bottom: 800 });
  const handles = Object.fromEntries(["sidebar", "right", "console"].map((name) => [name, {
    dataset: { resize: name }, attributes: {}, listeners: new Map(),
    addEventListener(event, callback) { this.listeners.set(event, callback); },
    setAttribute(attribute, value) { this.attributes[attribute] = value; }
  }]));
  const sidebar = { classList: new Classes() };
  const rightPanel = { classList: new Classes() };
  workspace.handles = Object.values(handles);
  workspace.children = { ".sidebar": sidebar, ".right-panel": rightPanel };
  const state = { project: { id: "layout-project", workspaceState: {} } };
  let saves = 0;
  const controller = createPanelLayoutController({
    workspace, mainColumn, state,
    windowObject: { addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => "" }) },
    scheduleWorkspaceStateSave: () => { saves += 1; }
  });
  const applied = controller.importPreferences({ sidebar: 310, right: 390, console: 250, sidebarCollapsed: true, rightCollapsed: true });
  assert.deepEqual(applied, { sidebar: 310, right: 390, console: 250, sidebarCollapsed: true, rightCollapsed: true });
  assert.deepEqual(state.project.workspaceState.panelSizes, { sidebar: 310, right: 390, console: 250 });
  assert.deepEqual(state.project.workspaceState.panelVisibility, { sidebarCollapsed: true, rightCollapsed: true });
  assert.equal(sidebar.classList.contains("is-hidden"), true);
  assert.equal(rightPanel.classList.contains("is-hidden"), true);
  assert.equal(saves, 1);
  assert.throws(() => controller.importPreferences({ sidebar: "large", right: 390, console: 250 }), /must be an integer/);
});

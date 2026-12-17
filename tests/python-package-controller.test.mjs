import assert from "node:assert/strict";
import test from "node:test";
import { createPythonPackageController } from "../src/runtime/python-package-controller.js";

class Element {
  children = [];
  dataset = {};
  value = "";
  textContent = "";
  disabled = false;
  hidden = true;
  attributes = {};
  classes = new Set();
  classList = {
    add: (...names) => names.forEach((name) => this.classes.add(name)),
    remove: (...names) => names.forEach((name) => this.classes.delete(name)),
    toggle: (name, force) => force ? this.classes.add(name) : this.classes.delete(name)
  };
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this.attributes[name] = value; }
}

function harness({ packages = [], failSave = false, runtimeActive = false } = {}) {
  const selectors = [
    "#python-package-list", "#python-package-output", "[data-action=\"python-list-packages\"]",
    "#python-package-options", "[data-action=\"python-add-package\"]", "#python-package-name",
    "#python-package-source", "#python-package-cancel"
  ];
  const nodes = new Map(selectors.map((selector) => [selector, new Element()]));
  nodes.get("#python-package-source").value = "micropip";
  nodes.get("#python-package-name").value = "more-itertools==10.5.0";
  const state = { project: { id: "project-1", workspaceState: { pythonPackages: packages } } };
  const calls = [];
  const runtime = {
    active: runtimeActive,
    async listPackages(options) { calls.push(["list", options]); return ["numpy", "pandas"]; },
    async installPackages(requirements, options) { calls.push(["install", requirements, options]); return true; },
    reset() { calls.push(["reset"]); }
  };
  const controller = createPythonPackageController({
    $: (selector) => nodes.get(selector),
    documentObject: { createElement: () => new Element() },
    state,
    projectStore: { async saveWorkspaceState(id, value) { calls.push(["save", id, structuredClone(value)]); if (failSave) throw new Error("quota exceeded"); } },
    runtime,
    runtimeVersion: "0.26.2",
    captureWorkspaceState: () => calls.push(["capture"]),
    setRuntimeLabel: (value) => calls.push(["label", value])
  });
  return { controller, nodes, state, calls, runtime };
}

test("Python package controller browses the pinned catalog and installs pinned workspace requirements", async () => {
  const { controller, nodes, state, calls } = harness();
  await controller.browse();
  assert.match(nodes.get("#python-package-output").textContent, /Found 2 packages in the pinned Pyodide 0\.26\.2 index/);
  assert.deepEqual(nodes.get("#python-package-options").children.map(({ value }) => value), ["numpy", "pandas"]);

  await controller.add();
  assert.deepEqual(state.project.workspaceState.pythonPackages, [{ name: "more-itertools==10.5.0", source: "micropip" }]);
  assert.equal(calls.some(([type]) => type === "capture"), true);
  assert.equal(calls.some(([type, id]) => type === "save" && id === "project-1"), true);
  assert.match(nodes.get("#python-package-output").textContent, /Installed and pinned/);
  assert.equal(nodes.get("#python-package-list").children[0].children[1].attributes["aria-label"], "Remove Python package more-itertools==10.5.0");
});

test("Python package controller rejects unsupported Pyodide names and rolls back failed persistence", async () => {
  const unsupported = harness();
  unsupported.nodes.get("#python-package-source").value = "pyodide";
  unsupported.nodes.get("#python-package-name").value = "not-in-index";
  await unsupported.controller.add();
  assert.match(unsupported.nodes.get("#python-package-output").textContent, /not in the pinned Pyodide/);
  assert.equal(unsupported.calls.some(([type]) => type === "install"), false);

  const failed = harness({ failSave: true });
  await failed.controller.add();
  assert.deepEqual(failed.state.project.workspaceState, { pythonPackages: [] });
  assert.equal(failed.calls.some(([type]) => type === "reset"), true, "an unpersisted package is removed from the warm worker");
  assert.match(failed.nodes.get("#python-package-output").textContent, /quota exceeded/);
});

test("Python package removal saves before clearing the worker and refuses active runtimes", async () => {
  const removal = harness({ packages: [{ name: "more-itertools==10.5.0", source: "micropip" }] });
  const removeButton = removal.nodes.get("#python-package-list");
  await removal.controller.remove({ target: { closest: () => ({ dataset: { pythonPackage: "more-itertools==10.5.0" } }) } });
  assert.deepEqual(removal.state.project.workspaceState.pythonPackages, []);
  assert.ok(removal.calls.findIndex(([type]) => type === "save") < removal.calls.findIndex(([type]) => type === "reset"));
  assert.match(removal.nodes.get("#python-package-output").textContent, /Removed more-itertools/);
  assert.equal(removeButton.children.length, 1);

  const active = harness({ packages: [{ name: "numpy", source: "pyodide" }], runtimeActive: true });
  await active.controller.remove({ target: { closest: () => ({ dataset: { pythonPackage: "numpy" } }) } });
  assert.match(active.nodes.get("#python-package-output").textContent, /Stop Python execution/);
  assert.equal(active.calls.some(([type]) => type === "save"), false);
});

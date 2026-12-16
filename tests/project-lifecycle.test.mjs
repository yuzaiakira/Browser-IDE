import test from "node:test";
import assert from "node:assert/strict";
import { ProjectLifecycle } from "../src/workspace/project-lifecycle.js";

function createMemoryStore(initial = [], lastId = null) {
  const projects = new Map(initial.map((project) => [project.id, structuredClone(project)]));
  const store = {
    lastId,
    projects,
    async list() { return [...projects.values()].map((project) => structuredClone(project)); },
    async get(id) { return projects.has(id) ? structuredClone(projects.get(id)) : null; },
    async put(project) { projects.set(project.id, structuredClone(project)); this.lastId = project.id; },
    async putIfCurrent(project, expected) {
      this.beforePutIfCurrent?.(project.id);
      const current = projects.get(project.id);
      if ((current?.updatedAt ?? null) !== (expected ?? null)) {
        const error = new Error("Project changed in another tab.");
        error.code = "PROJECT_CONFLICT";
        throw error;
      }
      projects.set(project.id, structuredClone(project));
    },
    async delete(id) { projects.delete(id); },
    getLastProjectId() { return this.lastId; }
  };
  return store;
}

test("startup selects last active project, falls back to newest, or creates one once", async () => {
  const projects = [
    { id: "older", name: "Older", updatedAt: 10 },
    { id: "newer", name: "Newer", updatedAt: 20 }
  ];
  const lifecycle = new ProjectLifecycle(createMemoryStore(projects, "older"));
  assert.equal((await lifecycle.load()).id, "older");

  const noLast = new ProjectLifecycle(createMemoryStore(projects));
  assert.equal((await noLast.load()).id, "newer");

  const emptyStore = createMemoryStore();
  const emptyLifecycle = new ProjectLifecycle(emptyStore);
  const fallback = await emptyLifecycle.load(() => ({ id: "first", name: "Starter", entries: [] }));
  assert.equal(fallback.id, "first");
  assert.equal((await emptyLifecycle.load()).id, "first");
});

test("project switching saves current work before changing the active project", async () => {
  const store = createMemoryStore([
    { id: "current", name: "Current", updatedAt: 1 },
    { id: "next", name: "Next", updatedAt: 2 }
  ], "current");
  const lifecycle = new ProjectLifecycle(store);
  const canceled = await lifecycle.switchTo("next", async () => false);
  assert.equal(canceled, null);
  assert.equal(store.lastId, "current");

  const order = [];
  const target = await lifecycle.switchTo("next", async () => { order.push("saved"); return true; });
  assert.equal(target.id, "next");
  assert.deepEqual(order, ["saved"]);
  assert.equal(store.lastId, "next");
  assert.equal(await lifecycle.switchTo("missing"), null);
});

test("rename is trimmed, monotonic, and detects an intervening storage update", async () => {
  const store = createMemoryStore([{ id: "one", name: "One", updatedAt: 50 }]);
  const lifecycle = new ProjectLifecycle(store, { clock: () => 40 });
  const renamed = await lifecycle.rename("one", "  Renamed  ");
  assert.equal(renamed.name, "Renamed");
  assert.equal(renamed.updatedAt, 51);
  assert.equal(await lifecycle.rename("one", "  "), null);

  store.beforePutIfCurrent = (id) => {
    store.beforePutIfCurrent = null;
    store.projects.set(id, { ...store.projects.get(id), updatedAt: 70, name: "Remote name" });
  };
  await assert.rejects(lifecycle.rename("one", "Local name"), { code: "PROJECT_CONFLICT" });
});

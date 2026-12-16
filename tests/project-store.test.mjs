import assert from "node:assert/strict";
import test from "node:test";
import { createProjectStore } from "../src/storage/project-store.js";

function makeStorage() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
}

test("project store falls back to localStorage when IndexedDB is unavailable", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage });
  const project = { id: "local-1", name: "local", entries: [] };
  await store.put(project);
  assert.deepEqual(await store.list(), [project]);
  assert.equal(store.getLastProjectId(), project.id);
  await store.delete(project.id);
  assert.deepEqual(await store.list(), []);
});

test("project save surfaces failure when neither local store can write", async () => {
  const storage = {
    get length() { return 0; },
    key() { return null; },
    getItem() { return null; },
    setItem() { throw new Error("quota exceeded"); },
    removeItem() {}
  };
  const store = createProjectStore({ indexedDB: null, storage });
  await assert.rejects(store.put({ id: "blocked", entries: [] }), /Could not save this project locally.*quota exceeded/);
});

test("local recovery snapshots preserve binary assets", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage });
  const project = { id: "binary-backup", name: "binary", updatedAt: 4, entries: [{ path: "assets/image.png", kind: "file", content: new Uint8Array([0, 128, 255]) }] };
  await store.put(project);
  const recovered = await store.get(project.id);
  assert.deepEqual([...recovered.entries[0].content], [0, 128, 255]);
});

test("optimistic project saves detect stale tabs and keep the latest local copy", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage });
  await store.put({ id: "shared", name: "shared", updatedAt: 10, entries: [{ path: "a.js", kind: "file", content: "initial" }] });
  await store.putIfCurrent({ id: "shared", name: "shared", updatedAt: 11, entries: [{ path: "a.js", kind: "file", content: "tab one" }] }, 10);
  await assert.rejects(store.putIfCurrent({ id: "shared", name: "shared", updatedAt: 12, entries: [{ path: "a.js", kind: "file", content: "tab two" }] }, 10), (error) => error.code === "PROJECT_CONFLICT");
  assert.equal((await store.get("shared")).entries[0].content, "tab one");
  await store.putIfCurrent({ id: "shared", name: "shared", updatedAt: 12, entries: [{ path: "a.js", kind: "file", content: "tab two saved as latest" }] }, 11);
  assert.equal((await store.get("shared")).entries[0].content, "tab two saved as latest");
});

test("optimistic project save can initialize a record that does not exist", async () => {
  const store = createProjectStore({ indexedDB: null, storage: makeStorage() });
  await store.putIfCurrent({ id: "first-save", name: "first", updatedAt: 1, entries: [] }, null);
  assert.equal((await store.get("first-save")).updatedAt, 1);
});

test("corrupt local recovery snapshots are ignored without being deleted", async () => {
  const storage = makeStorage();
  storage.setItem("browser-ide-backup:corrupt-project", "{not-json");
  const store = createProjectStore({ indexedDB: null, storage });
  assert.equal(await store.get("corrupt-project"), null);
  assert.deepEqual(await store.list(), []);
  assert.equal(storage.getItem("browser-ide-backup:corrupt-project"), "{not-json");
});

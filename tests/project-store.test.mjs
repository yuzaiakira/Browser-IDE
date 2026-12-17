import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";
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

function makeLocks() {
  let tail = Promise.resolve();
  return {
    request(_name, _options, callback) {
      const current = tail.then(callback);
      tail = current.catch(() => {});
      return current;
    }
  };
}

test("project store falls back to localStorage when IndexedDB is unavailable", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage, locks: makeLocks() });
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
  const store = createProjectStore({ indexedDB: null, storage, locks: makeLocks() });
  await assert.rejects(store.put({ id: "blocked", entries: [] }), /Could not save this project locally.*quota exceeded/);
});

test("localStorage-only mode refuses writes when browser tabs cannot coordinate", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage, locks: null });
  await assert.rejects(store.put({ id: "unsafe-fallback", name: "unsafe", updatedAt: 1, entries: [] }), /cannot be saved safely/);
  assert.equal(await store.get("unsafe-fallback"), null);
});

test("Web Locks serialize localStorage fallback writes and reject one competing stale tab", async () => {
  const storage = makeStorage();
  const locks = makeLocks();
  const tabA = createProjectStore({ indexedDB: null, storage, locks });
  const tabB = createProjectStore({ indexedDB: null, storage, locks });
  await tabA.put({ id: "shared-fallback", name: "shared", updatedAt: 10, entries: [{ path: "a.js", kind: "file", content: "initial" }] });
  const writes = await Promise.allSettled([
    tabA.putIfCurrent({ id: "shared-fallback", name: "shared", updatedAt: 11, entries: [{ path: "a.js", kind: "file", content: "tab A" }] }, 10),
    tabB.putIfCurrent({ id: "shared-fallback", name: "shared", updatedAt: 12, entries: [{ path: "a.js", kind: "file", content: "tab B" }] }, 10)
  ]);
  assert.equal(writes.filter((write) => write.status === "fulfilled").length, 1);
  assert.equal(writes.filter((write) => write.status === "rejected" && write.reason.code === "PROJECT_CONFLICT").length, 1);
  assert.match((await tabA.get("shared-fallback")).entries[0].content, /^tab [AB]$/);
});

test("local recovery snapshots preserve binary assets", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage, locks: makeLocks() });
  const project = { id: "binary-backup", name: "binary", updatedAt: 4, entries: [{ path: "assets/image.png", kind: "file", content: new Uint8Array([0, 128, 255]) }] };
  await store.put(project);
  const recovered = await store.get(project.id);
  assert.deepEqual([...recovered.entries[0].content], [0, 128, 255]);
});

test("optimistic project saves detect stale tabs and keep the latest local copy", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage, locks: makeLocks() });
  await store.put({ id: "shared", name: "shared", updatedAt: 10, entries: [{ path: "a.js", kind: "file", content: "initial" }] });
  await store.putIfCurrent({ id: "shared", name: "shared", updatedAt: 11, entries: [{ path: "a.js", kind: "file", content: "tab one" }] }, 10);
  await assert.rejects(store.putIfCurrent({ id: "shared", name: "shared", updatedAt: 12, entries: [{ path: "a.js", kind: "file", content: "tab two" }] }, 10), (error) => error.code === "PROJECT_CONFLICT");
  assert.equal((await store.get("shared")).entries[0].content, "tab one");
  await store.putIfCurrent({ id: "shared", name: "shared", updatedAt: 12, entries: [{ path: "a.js", kind: "file", content: "tab two saved as latest" }] }, 11);
  assert.equal((await store.get("shared")).entries[0].content, "tab two saved as latest");
});

test("optimistic project save can initialize a record that does not exist", async () => {
  const store = createProjectStore({ indexedDB: null, storage: makeStorage(), locks: makeLocks() });
  await store.putIfCurrent({ id: "first-save", name: "first", updatedAt: 1, entries: [] }, null);
  assert.equal((await store.get("first-save")).updatedAt, 1);
});

test("corrupt local recovery snapshots are ignored without being deleted", async () => {
  const storage = makeStorage();
  storage.setItem("browser-ide-backup:corrupt-project", "{not-json");
  const store = createProjectStore({ indexedDB: null, storage, locks: makeLocks() });
  assert.equal(await store.get("corrupt-project"), null);
  assert.deepEqual(await store.list(), []);
  assert.equal(storage.getItem("browser-ide-backup:corrupt-project"), "{not-json");
});

test("crash-recovery journals preserve binary workspace entries and can be discarded", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage, locks: makeLocks() });
  const project = { id: "recover-me", name: "Recover me", entries: [{ path: "image.png", kind: "file", content: new Uint8Array([0, 255]) }] };
  const snapshot = { key: "recover-me:tab-a", projectId: project.id, tabId: "tab-a", baseUpdatedAt: 4, revision: 5, capturedAt: 10, project };
  await store.saveRecoverySnapshot(snapshot);
  const listed = await store.listRecoverySnapshots(project.id);
  assert.equal(listed.length, 1);
  assert.deepEqual([...listed[0].project.entries[0].content], [0, 255]);
  await store.clearRecoverySnapshot(snapshot.key);
  assert.deepEqual(await store.listRecoverySnapshots(project.id), []);
});

test("database version 1 projects migrate to version 3 without losing work or recovery data", async () => {
  const indexedDB = new IDBFactory();
  await new Promise((resolve, reject) => {
    const request = indexedDB.open("browser-ide-store", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("projects", { keyPath: "id" });
      request.result.createObjectStore("settings", { keyPath: "key" });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction("projects", "readwrite");
      transaction.objectStore("projects").put({ id: "legacy", name: "legacy workspace", updatedAt: 4, entries: [{ path: "main.js", kind: "file", content: "keep me" }] });
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => reject(transaction.error);
    };
  });

  const store = createProjectStore({ indexedDB, storage: makeStorage() });
  assert.equal((await store.get("legacy")).entries[0].content, "keep me");
  await store.saveRecoverySnapshot({ key: "legacy:tab", projectId: "legacy", revision: 1, capturedAt: 5, project: { id: "legacy", name: "legacy workspace", updatedAt: 4, entries: [] } });
  assert.equal((await store.listRecoverySnapshots("legacy")).length, 1);
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open("browser-ide-store", 3);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  assert.ok(database.objectStoreNames.contains("recovery"), "schema migration adds the recovery journal store");
  assert.ok(database.objectStoreNames.contains("folderHandles"), "schema migration adds the optional native folder handle store");
  database.close();
});

test("database version 2 projects and recovery journals survive the folder handle migration", async () => {
  const indexedDB = new IDBFactory();
  await new Promise((resolve, reject) => {
    const request = indexedDB.open("browser-ide-store", 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("projects", { keyPath: "id" });
      request.result.createObjectStore("settings", { keyPath: "key" });
      request.result.createObjectStore("recovery", { keyPath: "key" });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(["projects", "recovery"], "readwrite");
      tx.objectStore("projects").put({ id: "v2-project", name: "legacy", updatedAt: 9, entries: [{ path: "keep.txt", kind: "file", content: "still here" }] });
      tx.objectStore("recovery").put({ key: "v2-project:tab", projectId: "v2-project", revision: 3, project: { id: "v2-project", entries: [] } });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  });
  const store = createProjectStore({ indexedDB, storage: makeStorage() });
  assert.equal((await store.get("v2-project")).entries[0].content, "still here");
  assert.equal((await store.listRecoverySnapshots("v2-project"))[0].revision, 3);
  await store.saveDirectoryHandle("v2-project", { kind: "directory", name: "fixture" });
  assert.deepEqual(await store.loadDirectoryHandle("v2-project"), { kind: "directory", name: "fixture" });
  assert.equal((await store.get("v2-project")).updatedAt, 9);
  await store.delete("v2-project");
  assert.equal(await store.loadDirectoryHandle("v2-project"), null);
});

test("workspace and editor state persists independently from project contents", async () => {
  const indexedDB = new IDBFactory();
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB, storage });
  await store.put({ id: "editor-state", name: "editor-state", entries: [] });
  const workspaceState = { currentPath: "src/main.js", editorStates: { "src/main.js": { version: 1, scrollTop: 140 } } };
  await store.saveWorkspaceState("editor-state", workspaceState);
  assert.deepEqual(await store.loadWorkspaceState("editor-state"), workspaceState);
  assert.deepEqual((await store.get("editor-state")).entries, [], "editor state writes do not replace project files");
  await store.delete("editor-state");
  assert.equal(await store.loadWorkspaceState("editor-state"), null);
});

test("workspace state falls back to localStorage when IndexedDB is unavailable", async () => {
  const storage = makeStorage();
  const store = createProjectStore({ indexedDB: null, storage, locks: makeLocks() });
  const workspaceState = { openFiles: ["index.html"], editorStates: {} };
  await store.saveWorkspaceState("fallback-state", workspaceState);
  assert.deepEqual(await store.loadWorkspaceState("fallback-state"), workspaceState);
});

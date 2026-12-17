import { fromBase64, toBase64 } from "../shared/files.js";

const DB_NAME = "browser-ide-store";
const DB_VERSION = 2;
const PROJECT_PREFIX = "browser-ide-project:";
const LAST_PROJECT_KEY = "browser-ide-last-project";
const BACKUP_PREFIX = "browser-ide-backup:";
const RECOVERY_PREFIX = "browser-ide-recovery:";
const WORKSPACE_STATE_PREFIX = "browser-ide-workspace-state:";
const BACKUP_LIMIT = 2 * 1024 * 1024;

function serializeProject(project) {
  return JSON.stringify(project, (_key, value) => {
    if (value instanceof Uint8Array) return { __browserIdeBytes: toBase64(value) };
    if (value instanceof ArrayBuffer) return { __browserIdeBytes: toBase64(new Uint8Array(value)) };
    return value;
  });
}

function parseProject(raw) {
  return JSON.parse(raw, (_key, value) => {
    if (value && typeof value === "object" && typeof value.__browserIdeBytes === "string") return fromBase64(value.__browserIdeBytes);
    return value;
  });
}

function openDatabase(indexedDB) {
  return new Promise((resolve, reject) => {
    if (!indexedDB) {
      reject(new Error("IndexedDB is unavailable."));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("projects")) db.createObjectStore("projects", { keyPath: "id" });
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
      if (!db.objectStoreNames.contains("recovery")) db.createObjectStore("recovery", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open the project database."));
    request.onblocked = () => reject(new Error("The project database is blocked by another browser tab."));
  });
}

function transact(dbPromise, storeName, mode, action) {
  return dbPromise.then((db) => new Promise((resolve, reject) => {
    let result;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error || new Error("The project database transaction failed."));
    };
    let transaction;
    try {
      transaction = db.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => fail(request.error);
      transaction.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      transaction.onerror = () => fail(transaction.error);
      transaction.onabort = () => fail(transaction.error);
    } catch (error) {
      fail(error);
    }
  }));
}

function conditionalProjectPut(dbPromise, project, expectedUpdatedAt) {
  return dbPromise.then((db) => new Promise((resolve, reject) => {
    const expected = expectedUpdatedAt == null ? null : Number(expectedUpdatedAt);
    let conflict = null;
    let transaction;
    try {
      transaction = db.transaction("projects", "readwrite");
      const store = transaction.objectStore("projects");
      const request = store.get(project.id);
      request.onsuccess = () => {
        const actual = request.result?.updatedAt == null ? null : Number(request.result.updatedAt);
        if (actual !== expected) {
          conflict = new Error("This project changed in another browser tab. Your edits are still open here; save them as a separate copy before reloading.");
          conflict.code = "PROJECT_CONFLICT";
          transaction.abort();
          return;
        }
        store.put(project);
      };
      request.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(conflict || transaction.error || new Error("The project database transaction failed."));
      transaction.onabort = () => reject(conflict || transaction.error || new Error("The project database transaction was canceled."));
    } catch (error) {
      reject(error);
    }
  }));
}

function localStorageProjects(storage) {
  if (!storage) return [];
  try {
    const projects = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(PROJECT_PREFIX) && !key?.startsWith(BACKUP_PREFIX)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        projects.push(parseProject(raw));
      } catch {
        // Keep corrupt local data untouched so it can still be recovered manually.
      }
    }
    return projects;
  } catch {
    return [];
  }
}

function localStorageRecoveries(storage) {
  if (!storage) return [];
  try {
    const records = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key?.startsWith(RECOVERY_PREFIX)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        const record = parseProject(raw);
        if (typeof record.key === "string" && typeof record.projectId === "string" && record.project?.id === record.projectId) records.push(record);
      } catch {
        // Keep corrupt recovery records untouched so they can be inspected or restored manually.
      }
    }
    return records;
  } catch {
    return [];
  }
}

export function createProjectStore(options = {}) {
  const indexedDB = options.indexedDB === undefined ? globalThis.indexedDB : options.indexedDB;
  let storage = options.storage;
  if (storage === undefined) {
    try {
      storage = globalThis.localStorage;
    } catch {
      storage = null;
    }
  }
  let databasePromise;
  const database = () => (databasePromise ||= openDatabase(indexedDB));
  const workspaceStateKey = (projectId) => `${WORKSPACE_STATE_PREFIX}${projectId}`;

  return {
    async put(project) {
      let serialized;
      try {
        await transact(database(), "projects", "readwrite", (store) => store.put(project));
      } catch (databaseError) {
        try {
          if (!storage) throw new Error("Browser storage is unavailable.", { cause: databaseError });
          serialized = serializeProject(project);
          storage.setItem(`${PROJECT_PREFIX}${project.id}`, serialized);
        } catch (storageError) {
          throw new Error(`Could not save this project locally. ${storageError.message || databaseError.message}`, { cause: storageError });
        }
      }
      try {
        serialized ||= serializeProject(project);
        if (serialized.length <= BACKUP_LIMIT) storage?.setItem(`${BACKUP_PREFIX}${project.id}`, serialized);
        storage?.setItem(LAST_PROJECT_KEY, project.id);
      } catch {
        // The primary project record is saved; the optional recovery copy may be unavailable.
      }
    },

    async putIfCurrent(project, expectedUpdatedAt) {
      let serialized;
      try {
        await conditionalProjectPut(database(), project, expectedUpdatedAt);
      } catch (databaseError) {
        if (databaseError?.code === "PROJECT_CONFLICT") throw databaseError;
        try {
          if (!storage) throw new Error("Browser storage is unavailable.", { cause: databaseError });
          const raw = storage.getItem(`${PROJECT_PREFIX}${project.id}`) || storage.getItem(`${BACKUP_PREFIX}${project.id}`);
          let actual = null;
          if (raw) {
            try { const saved = parseProject(raw); actual = saved.updatedAt == null ? null : Number(saved.updatedAt); }
            catch { throw new Error("The saved project cannot be checked safely; your changes were kept in this tab."); }
          }
          const expected = expectedUpdatedAt == null ? null : Number(expectedUpdatedAt);
          if (actual !== expected) {
            const conflict = new Error("This project changed in another browser tab. Your edits are still open here; save them as a separate copy before reloading.");
            conflict.code = "PROJECT_CONFLICT";
            throw conflict;
          }
          serialized = serializeProject(project);
          storage.setItem(`${PROJECT_PREFIX}${project.id}`, serialized);
        } catch (storageError) {
          if (storageError?.code === "PROJECT_CONFLICT") throw storageError;
          throw new Error(`Could not save this project locally. ${storageError.message || databaseError.message}`, { cause: storageError });
        }
      }
      try {
        serialized ||= serializeProject(project);
        if (serialized.length <= BACKUP_LIMIT) storage?.setItem(`${BACKUP_PREFIX}${project.id}`, serialized);
        storage?.setItem(LAST_PROJECT_KEY, project.id);
      } catch {
        // The primary project record is saved; the optional recovery copy may be unavailable.
      }
    },

    async list() {
      let databaseProjects;
      try {
        databaseProjects = await transact(database(), "projects", "readonly", (store) => store.getAll());
      } catch {
        databaseProjects = [];
      }
      const merged = new Map(databaseProjects.map((project) => [project.id, project]));
      for (const project of localStorageProjects(storage)) {
        const existing = merged.get(project?.id);
        if (project?.id && (!existing || Number(project.updatedAt) > Number(existing.updatedAt))) merged.set(project.id, project);
      }
      return [...merged.values()];
    },

    async get(id) {
      if (!id) return null;
      try {
        const project = await transact(database(), "projects", "readonly", (store) => store.get(id));
        if (project) return project;
      } catch {
        // Fall through to the local recovery copy.
      }
      try {
        const backup = storage?.getItem(`${BACKUP_PREFIX}${id}`) || storage?.getItem(`${PROJECT_PREFIX}${id}`);
        return backup ? parseProject(backup) : null;
      } catch {
        return null;
      }
    },

    async saveRecoverySnapshot(snapshot) {
      if (!snapshot?.key || !snapshot?.projectId || snapshot.project?.id !== snapshot.projectId) {
        throw new Error("A recovery snapshot must identify its project and recovery key.");
      }
      let serialized;
      try { serialized = serializeProject(snapshot); }
      catch (error) { throw new Error(`Could not prepare workspace recovery data. ${error.message || error}`, { cause: error }); }

      let localWritten = false;
      if (serialized.length <= BACKUP_LIMIT) {
        try {
          storage?.setItem(`${RECOVERY_PREFIX}${snapshot.key}`, serialized);
          localWritten = Boolean(storage);
        } catch { /* IndexedDB is the primary store for large recovery snapshots. */ }
      }

      let databaseError;
      try {
        await transact(database(), "recovery", "readwrite", (store) => store.put(snapshot));
      } catch (error) {
        databaseError = error;
      }
      if (databaseError && !localWritten) {
        const reason = !storage
          ? "Browser storage is unavailable."
          : serialized.length > BACKUP_LIMIT
            ? "This recovery snapshot is too large for the browser storage fallback."
            : databaseError.message;
        throw new Error(`Could not preserve these unsaved changes. ${reason}`, { cause: databaseError });
      }
    },

    async listRecoverySnapshots(projectId = null) {
      let databaseRecords = [];
      try { databaseRecords = await transact(database(), "recovery", "readonly", (store) => store.getAll()); }
      catch { /* Continue with localStorage recovery copies. */ }
      const merged = new Map(databaseRecords.filter((record) => record?.key).map((record) => [record.key, record]));
      for (const record of localStorageRecoveries(storage)) {
        const existing = merged.get(record.key);
        if (!existing || Number(record.revision || 0) > Number(existing.revision || 0)) merged.set(record.key, record);
      }
      return [...merged.values()]
        .filter((record) => !projectId || record.projectId === projectId)
        .sort((left, right) => Number(right.capturedAt || 0) - Number(left.capturedAt || 0));
    },

    async clearRecoverySnapshot(key) {
      if (!key) return;
      let databaseError;
      try { await transact(database(), "recovery", "readwrite", (store) => store.delete(key)); }
      catch (error) { databaseError = error; }
      try { storage?.removeItem(`${RECOVERY_PREFIX}${key}`); }
      catch (storageError) {
        if (databaseError) throw new Error(`Could not clear the recovered workspace journal. ${storageError.message || databaseError.message}`, { cause: storageError });
      }
      if (databaseError && !storage) throw new Error(`Could not clear the recovered workspace journal. ${databaseError.message || databaseError}`, { cause: databaseError });
    },

    async loadWorkspaceState(projectId) {
      if (!projectId) return null;
      let databaseRecord = null;
      try { databaseRecord = await transact(database(), "settings", "readonly", (store) => store.get(workspaceStateKey(projectId))); }
      catch { /* Continue with the local fallback. */ }
      let localRecord = null;
      try {
        const raw = storage?.getItem(workspaceStateKey(projectId));
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.projectId === projectId && parsed.value && typeof parsed.value === "object") localRecord = parsed;
        }
      } catch { /* Keep malformed state untouched and use the IndexedDB copy. */ }
      const record = Number(localRecord?.updatedAt || 0) > Number(databaseRecord?.updatedAt || 0) ? localRecord : databaseRecord;
      return record?.value && typeof record.value === "object" ? record.value : null;
    },

    async saveWorkspaceState(projectId, value) {
      if (!projectId || !value || typeof value !== "object") throw new Error("Workspace state must identify a project and contain an object.");
      const record = { key: workspaceStateKey(projectId), projectId, updatedAt: Date.now(), value };
      let localWritten = false;
      try {
        storage?.setItem(record.key, JSON.stringify(record));
        localWritten = Boolean(storage);
      } catch { /* IndexedDB is the primary store for larger editor histories. */ }
      let databaseError;
      try { await transact(database(), "settings", "readwrite", (store) => store.put(record)); }
      catch (error) { databaseError = error; }
      if (databaseError && !localWritten) throw new Error(`Could not save workspace and editor state. ${databaseError.message || databaseError}`, { cause: databaseError });
    },

    async delete(id) {
      let databaseError;
      try {
        await transact(database(), "projects", "readwrite", (store) => store.delete(id));
      } catch (error) {
        databaseError = error;
      }
      try { await transact(database(), "settings", "readwrite", (store) => store.delete(workspaceStateKey(id))); }
      catch { /* The project removal remains authoritative if UI state cleanup fails. */ }
      try {
        storage?.removeItem(`${PROJECT_PREFIX}${id}`);
        storage?.removeItem(`${BACKUP_PREFIX}${id}`);
        storage?.removeItem(workspaceStateKey(id));
      } catch (storageError) {
        if (databaseError) throw new Error(`Could not delete the saved project. ${storageError.message || databaseError.message}`, { cause: storageError });
      }
    },

    getLastProjectId() {
      try {
        return storage?.getItem(LAST_PROJECT_KEY) || null;
      } catch {
        return null;
      }
    },
  };
}

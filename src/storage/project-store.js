import { fromBase64, toBase64 } from "../shared/files.js";

const DB_NAME = "browser-ide-store";
const DB_VERSION = 1;
const PROJECT_PREFIX = "browser-ide-project:";
const LAST_PROJECT_KEY = "browser-ide-last-project";
const BACKUP_PREFIX = "browser-ide-backup:";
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

  return {
    async put(project) {
      let serialized;
      try {
        await transact(database(), "projects", "readwrite", (store) => store.put(project));
      } catch (databaseError) {
        try {
          if (!storage) throw new Error("Browser storage is unavailable.");
          serialized = serializeProject(project);
          storage.setItem(`${PROJECT_PREFIX}${project.id}`, serialized);
        } catch (storageError) {
          throw new Error(`Could not save this project locally. ${storageError.message || databaseError.message}`);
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
          if (!storage) throw new Error("Browser storage is unavailable.");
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
          throw new Error(`Could not save this project locally. ${storageError.message || databaseError.message}`);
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
      let databaseProjects = [];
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

    async delete(id) {
      let databaseError;
      try {
        await transact(database(), "projects", "readwrite", (store) => store.delete(id));
      } catch (error) {
        databaseError = error;
      }
      try {
        storage?.removeItem(`${PROJECT_PREFIX}${id}`);
        storage?.removeItem(`${BACKUP_PREFIX}${id}`);
      } catch (storageError) {
        if (databaseError) throw new Error(`Could not delete the saved project. ${storageError.message || databaseError.message}`);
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

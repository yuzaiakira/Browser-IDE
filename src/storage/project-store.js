import { fromBase64, toBase64 } from "../shared/files.js";

const DB_NAME = "browser-ide-store";
const DB_VERSION = 3;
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
      if (!db.objectStoreNames.contains("folderHandles")) db.createObjectStore("folderHandles", { keyPath: "projectId" });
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
  let lockManager = options.locks;
  if (lockManager === undefined) {
    try { lockManager = globalThis.navigator?.locks || null; }
    catch { lockManager = null; }
  }
  let databasePromise;
  const database = () => (databasePromise ||= openDatabase(indexedDB));
  const workspaceStateKey = (projectId) => `${WORKSPACE_STATE_PREFIX}${projectId}`;
  const withStorageWriteLock = (action) => {
    if (!storage) return Promise.reject(new Error("Browser storage is unavailable."));
    if (!lockManager?.request) {
      return Promise.reject(new Error("IndexedDB is unavailable and this browser has no cross-tab storage lock. Local edits remain open, but they cannot be saved safely; export a ZIP or use a browser with IndexedDB or Web Locks."));
    }
    return lockManager.request("browser-ide-project-storage", { mode: "exclusive" }, action);
  };

  return {
    async put(project) {
      let serialized;
      try {
        await transact(database(), "projects", "readwrite", (store) => store.put(project));
      } catch (databaseError) {
        try {
          serialized = serializeProject(project);
          await withStorageWriteLock(() => {
            const raw = storage.getItem(`${PROJECT_PREFIX}${project.id}`) || storage.getItem(`${BACKUP_PREFIX}${project.id}`);
            if (raw) {
              let current;
              try { current = parseProject(raw); }
              catch { throw new Error("The saved project is corrupted; your in-memory copy was kept and no overwrite was attempted."); }
              if (Number(current.updatedAt || 0) > Number(project.updatedAt || 0)) {
                const conflict = new Error("This project is newer in browser storage. Your changes remain open and were not saved over it.");
                conflict.code = "PROJECT_CONFLICT";
                throw conflict;
              }
            }
            storage.setItem(`${PROJECT_PREFIX}${project.id}`, serialized);
          });
        } catch (storageError) {
          throw new Error(`Could not save this project locally. ${storageError.message || databaseError.message}`, { cause: storageError });
        }
      }
      try {
        serialized ||= serializeProject(project);
        if (storage && lockManager?.request) await withStorageWriteLock(() => {
          if (serialized.length <= BACKUP_LIMIT) storage.setItem(`${BACKUP_PREFIX}${project.id}`, serialized);
          storage.setItem(LAST_PROJECT_KEY, project.id);
        });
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
          serialized = serializeProject(project);
          await withStorageWriteLock(() => {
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
            storage.setItem(`${PROJECT_PREFIX}${project.id}`, serialized);
          });
        } catch (storageError) {
          if (storageError?.code === "PROJECT_CONFLICT") throw storageError;
          throw new Error(`Could not save this project locally. ${storageError.message || databaseError.message}`, { cause: storageError });
        }
      }
      try {
        serialized ||= serializeProject(project);
        if (storage && lockManager?.request) await withStorageWriteLock(() => {
          if (serialized.length <= BACKUP_LIMIT) storage.setItem(`${BACKUP_PREFIX}${project.id}`, serialized);
          storage.setItem(LAST_PROJECT_KEY, project.id);
        });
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

      let databaseError;
      try {
        await transact(database(), "recovery", "readwrite", (store) => store.put(snapshot));
      } catch (error) {
        databaseError = error;
      }
      if (databaseError) {
        if (serialized.length > BACKUP_LIMIT) {
          throw new Error("Could not preserve these unsaved changes. The recovery snapshot is too large for the localStorage fallback.", { cause: databaseError });
        }
        try { await withStorageWriteLock(() => storage.setItem(`${RECOVERY_PREFIX}${snapshot.key}`, serialized)); }
        catch (storageError) {
          throw new Error(`Could not preserve these unsaved changes. ${storageError.message || databaseError.message}`, { cause: storageError });
        }
      } else if (storage && lockManager?.request && serialized.length <= BACKUP_LIMIT) {
        try { await withStorageWriteLock(() => storage.setItem(`${RECOVERY_PREFIX}${snapshot.key}`, serialized)); }
        catch { /* IndexedDB already holds the recovery record. */ }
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
      if (databaseError) {
        try { await withStorageWriteLock(() => storage.removeItem(`${RECOVERY_PREFIX}${key}`)); }
        catch (storageError) { throw new Error(`Could not clear the recovered workspace journal. ${storageError.message || databaseError.message}`, { cause: storageError }); }
      } else if (storage) {
        try {
          if (lockManager?.request) await withStorageWriteLock(() => storage.removeItem(`${RECOVERY_PREFIX}${key}`));
          else storage.removeItem(`${RECOVERY_PREFIX}${key}`);
        } catch { /* IndexedDB is authoritative when its cleanup succeeded. */ }
      }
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
      let databaseError;
      try { await transact(database(), "settings", "readwrite", (store) => store.put(record)); }
      catch (error) { databaseError = error; }
      if (databaseError) {
        try { await withStorageWriteLock(() => storage.setItem(record.key, JSON.stringify(record))); }
        catch (storageError) { throw new Error(`Could not safely save workspace and editor state. ${storageError.message || databaseError.message}`, { cause: storageError }); }
      } else if (storage && lockManager?.request) {
        try { await withStorageWriteLock(() => storage.setItem(record.key, JSON.stringify(record))); }
        catch { /* The IndexedDB state is authoritative when the optional mirror is unavailable. */ }
      }
    },

    async saveDirectoryHandle(projectId, handle) {
      if (!projectId || !handle || handle.kind !== "directory") throw new Error("A project id and directory handle are required.");
      try {
        await transact(database(), "folderHandles", "readwrite", (store) => store.put({ projectId, handle, updatedAt: Date.now() }));
        return true;
      } catch (error) {
        // File System Access handles cannot be serialized into localStorage.
        throw new Error(`This browser could not remember the selected folder. You can still select it again when saving. ${error.message || error}`, { cause: error });
      }
    },

    async loadDirectoryHandle(projectId) {
      if (!projectId) return null;
      try {
        const record = await transact(database(), "folderHandles", "readonly", (store) => store.get(projectId));
        return record?.handle || null;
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
      try { await transact(database(), "settings", "readwrite", (store) => store.delete(workspaceStateKey(id))); }
      catch { /* The project removal remains authoritative if UI state cleanup fails. */ }
      try { await transact(database(), "folderHandles", "readwrite", (store) => store.delete(id)); }
      catch { /* The project removal remains authoritative if folder handle cleanup fails. */ }
      const removeLocalCopies = () => {
        storage.removeItem(`${PROJECT_PREFIX}${id}`);
        storage.removeItem(`${BACKUP_PREFIX}${id}`);
        storage.removeItem(workspaceStateKey(id));
      };
      if (databaseError) {
        try { await withStorageWriteLock(removeLocalCopies); }
        catch (storageError) { throw new Error(`Could not safely delete the saved project. ${storageError.message || databaseError.message}`, { cause: storageError }); }
      } else if (storage) {
        try {
          if (lockManager?.request) await withStorageWriteLock(removeLocalCopies);
          else removeLocalCopies();
        } catch { /* The IndexedDB deletion succeeded; local copies are only fallback recovery data. */ }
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

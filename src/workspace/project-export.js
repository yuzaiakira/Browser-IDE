import { VirtualFileSystem } from "./virtual-file-system.js";
import { parentPath } from "../shared/paths.js";
import { fingerprintFile } from "./folder-fingerprint.js";

const DEFAULT_ENTRY_LIMIT = 10000;
const DEFAULT_ROLLBACK_LIMIT = 100 * 1024 * 1024;

async function listFiles(directory, prefix, counter, limit, files, folders = []) {
  for await (const [name, handle] of directory.entries()) {
    counter.value += 1;
    if (counter.value > limit) throw new Error(`Selected folder contains more than ${limit} entries; refusing to scan it.`);
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === "directory") { folders.push(path); await listFiles(handle, path, counter, limit, files, folders); }
    else files.push(path);
  }
}

async function directoryAt(root, path, create) {
  let directory = root;
  for (const part of path.split("/").filter(Boolean)) {
    directory = await directory.getDirectoryHandle(part, { create });
  }
  return directory;
}

function isNotFound(error) {
  return error?.name === "NotFoundError" || error?.code === "ENOENT" || /does not exist/i.test(error?.message || "");
}

async function writeFile(directory, path, content) {
  const parts = path.split("/");
  const name = parts.pop();
  const parent = await directoryAt(directory, parts.join("/"), true);
  const handle = await parent.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(content);
    await writable.close();
  } catch (error) {
    try { await writable.abort?.(); } catch { /* Restore the file from its snapshot below. */ }
    throw error;
  }
}

async function removeFile(directory, path) {
  const parts = path.split("/");
  const name = parts.pop();
  const parent = await directoryAt(directory, parts.join("/"), false);
  await parent.removeEntry(name);
}

async function snapshotFiles(directory, paths, byteLimit) {
  const snapshots = new Map();
  let bytes = 0;
  for (const path of paths) {
    const parts = path.split("/");
    const name = parts.pop();
    const parent = await directoryAt(directory, parts.join("/"), false);
    const handle = await parent.getFileHandle(name, { create: false });
    const file = await handle.getFile();
    if (bytes + file.size > byteLimit) throw new Error(`Selected folder contains more than ${Math.round(byteLimit / (1024 * 1024))} MiB of files that may need rollback; no files were changed.`);
    snapshots.set(path, new Uint8Array(await file.arrayBuffer()));
    bytes += file.size;
  }
  return snapshots;
}

async function rollbackChanges(directory, changedPaths, snapshots) {
  const errors = [];
  for (const path of [...changedPaths].reverse()) {
    try {
      if (snapshots.has(path)) await writeFile(directory, path, snapshots.get(path));
      else {
        try { await removeFile(directory, path); }
        catch (error) { if (!isNotFound(error)) throw error; }
      }
    } catch (error) { errors.push(`${path}: ${error.message || error}`); }
  }
  return errors;
}

async function ensureDirectory(directory, path, createdFolders) {
  let current = directory;
  let currentPath = "";
  for (const part of path.split("/").filter(Boolean)) {
    currentPath = currentPath ? `${currentPath}/${part}` : part;
    try { current = await current.getDirectoryHandle(part, { create: false }); }
    catch (error) {
      if (!isNotFound(error)) throw error;
      current = await current.getDirectoryHandle(part, { create: true });
      createdFolders.push(currentPath);
    }
  }
  return current;
}

async function removeCreatedFolders(directory, paths) {
  const errors = [];
  for (const path of [...paths].sort((a, b) => b.split("/").length - a.split("/").length)) {
    const parts = path.split("/");
    const name = parts.pop();
    try { await (await directoryAt(directory, parts.join("/"), false)).removeEntry(name); }
    catch (error) { if (!isNotFound(error)) errors.push(`${path}: ${error.message || error}`); }
  }
  return errors;
}

/**
 * Synchronize a workspace only against the exact host-file baseline imported
 * for that directory. Unknown host files are preserved. Modified, deleted,
 * or untracked collisions require an explicit per-path overwrite decision.
 */
export async function writeDirectoryHandle(directory, inputEntries, {
  baseline = {},
  resolveConflicts = async () => null,
  confirmDelete = async () => false,
  entryLimit = DEFAULT_ENTRY_LIMIT,
  rollbackLimit = DEFAULT_ROLLBACK_LIMIT
} = {}) {
  const entries = new VirtualFileSystem(inputEntries).snapshot();
  const files = entries.filter((entry) => entry.kind === "file");
  const expectedFiles = new Set(files.map((entry) => entry.path));
  const folderPaths = new Set();
  for (const entry of entries) {
    if (entry.kind === "folder") folderPaths.add(entry.path);
    let parent = parentPath(entry.path);
    while (parent) {
      folderPaths.add(parent);
      parent = parentPath(parent);
    }
  }

  const existingFiles = [];
  const existingFolders = [];
  await listFiles(directory, "", { value: 0 }, entryLimit, existingFiles, existingFolders);
  const existingFileSet = new Set(existingFiles);
  const existingFolderSet = new Set(existingFolders);
  const typeConflicts = [];
  for (const path of files.map((entry) => entry.path)) {
    if (existingFolderSet.has(path)) typeConflicts.push({ path, kind: "directory-collision", message: "A directory occupies this workspace file path." });
  }
  for (const path of folderPaths) {
    if (existingFileSet.has(path)) typeConflicts.push({ path, kind: "file-collision", message: "A file occupies this workspace folder path." });
  }
  if (typeConflicts.length) {
    return { saved: false, cancelled: true, conflicts: typeConflicts, skippedPaths: typeConflicts.map(({ path }) => path) };
  }

  const actualFingerprints = new Map();
  for (const path of existingFiles) {
    if (!baseline?.[path]) continue;
    const parts = path.split("/");
    const name = parts.pop();
    const handle = await (await directoryAt(directory, parts.join("/"), false)).getFileHandle(name, { create: false });
    const file = await handle.getFile();
    if (file.size > DEFAULT_ROLLBACK_LIMIT) {
      throw new Error(`Cannot safely compare ${path}: the host file exceeds the ${Math.round(DEFAULT_ROLLBACK_LIMIT / (1024 * 1024))} MiB synchronization safety limit.`);
    }
    actualFingerprints.set(path, await fingerprintFile(file));
  }

  const conflicts = [];
  const writePaths = new Set();
  for (const entry of files) {
    const expectedFingerprint = baseline?.[entry.path];
    const actualFingerprint = actualFingerprints.get(entry.path);
    if (!existingFileSet.has(entry.path)) {
      if (expectedFingerprint) conflicts.push({ path: entry.path, kind: "deleted", message: "A file imported into this workspace was deleted from the selected folder." });
      else writePaths.add(entry.path);
    } else if (!expectedFingerprint) {
      conflicts.push({ path: entry.path, kind: "untracked", message: "The selected folder already has a file that was not part of this workspace import." });
    } else if (actualFingerprint === undefined || actualFingerprint !== expectedFingerprint) {
      conflicts.push({ path: entry.path, kind: "modified", message: "The host file changed after it was imported." });
    } else {
      writePaths.add(entry.path);
    }
  }

  const safeStaleFiles = [];
  const changedStaleFiles = [];
  const unrelatedFiles = [];
  for (const path of existingFiles) {
    if (expectedFiles.has(path)) continue;
    const expectedFingerprint = baseline?.[path];
    if (!expectedFingerprint) unrelatedFiles.push(path);
    else if (actualFingerprints.get(path) === expectedFingerprint) safeStaleFiles.push(path);
    else {
      const conflict = { path, kind: "modified-stale", message: "A host file removed from the workspace was changed after import; it will be preserved." };
      conflicts.push(conflict);
      changedStaleFiles.push(path);
    }
  }

  let overwritePaths = new Set();
  if (conflicts.length) {
    const decision = await resolveConflicts(conflicts);
    if (!decision) return { saved: false, cancelled: true, conflicts, skippedPaths: conflicts.map(({ path }) => path), preservedFiles: unrelatedFiles };
    overwritePaths = new Set(decision.overwritePaths || []);
    for (const conflict of conflicts) {
      if (conflict.kind !== "modified-stale" && overwritePaths.has(conflict.path)) writePaths.add(conflict.path);
    }
  }

  if (safeStaleFiles.length && !await confirmDelete(safeStaleFiles)) {
    return { saved: false, cancelled: true, staleFiles: safeStaleFiles, conflicts, skippedPaths: conflicts.map(({ path }) => path), preservedFiles: [...unrelatedFiles, ...changedStaleFiles] };
  }

  const skippedPaths = conflicts.filter((conflict) => !overwritePaths.has(conflict.path) || conflict.kind === "modified-stale").map(({ path }) => path);
  const staleFiles = safeStaleFiles;
  const changedPaths = new Set();
  const snapshotPaths = [...new Set([...writePaths].filter((path) => existingFileSet.has(path)).concat(staleFiles))];
  const snapshots = await snapshotFiles(directory, snapshotPaths, rollbackLimit);
  const createdFolders = [];

  const orderedFolders = [...folderPaths].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  try {
    for (const path of orderedFolders) await ensureDirectory(directory, path, createdFolders);
    for (const entry of files) {
      if (!writePaths.has(entry.path)) continue;
      changedPaths.add(entry.path);
      await writeFile(directory, entry.path, entry.content);
    }
    for (const path of staleFiles) {
      changedPaths.add(path);
      await removeFile(directory, path);
    }
  } catch (error) {
    const rollbackErrors = await rollbackChanges(directory, changedPaths, snapshots);
    const folderErrors = await removeCreatedFolders(directory, createdFolders);
    const allRollbackErrors = [...rollbackErrors, ...folderErrors];
    const rollbackNote = allRollbackErrors.length
      ? ` Some destination changes could not be restored: ${allRollbackErrors.join("; ")}`
      : " All changed files and newly created empty folders were restored.";
    throw new Error(`Folder synchronization failed: ${error.message || error}.${rollbackNote}`, { cause: error });
  }

  const nextBaseline = { ...(baseline || {}) };
  for (const entry of files) {
    if (writePaths.has(entry.path)) nextBaseline[entry.path] = await fingerprintFile(new Blob([entry.content]));
  }
  for (const path of staleFiles) delete nextBaseline[path];
  return {
    saved: skippedPaths.length === 0,
    partial: skippedPaths.length > 0,
    writtenFiles: writePaths.size,
    createdOrEnsuredFolders: folderPaths.size,
    removedFiles: staleFiles.length,
    conflicts,
    skippedPaths,
    preservedFiles: [...unrelatedFiles, ...changedStaleFiles],
    baseline: nextBaseline
  };
}

import { VirtualFileSystem } from "./virtual-file-system.js";
import { parentPath } from "../shared/paths.js";

const DEFAULT_ENTRY_LIMIT = 10000;
const DEFAULT_ROLLBACK_LIMIT = 100 * 1024 * 1024;

async function listFiles(directory, prefix, counter, limit, files) {
  for await (const [name, handle] of directory.entries()) {
    counter.value += 1;
    if (counter.value > limit) throw new Error(`Selected folder contains more than ${limit} entries; refusing to scan it.`);
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === "directory") await listFiles(handle, path, counter, limit, files);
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

export async function writeDirectoryHandle(directory, inputEntries, { confirmDelete = async () => false, entryLimit = DEFAULT_ENTRY_LIMIT, rollbackLimit = DEFAULT_ROLLBACK_LIMIT } = {}) {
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
  await listFiles(directory, "", { value: 0 }, entryLimit, existingFiles);
  const staleFiles = existingFiles.filter((path) => !expectedFiles.has(path));
  if (staleFiles.length && !await confirmDelete(staleFiles)) {
    return { saved: false, cancelled: true, staleFiles };
  }

  const existingPaths = existingFiles.filter((path) => expectedFiles.has(path) || staleFiles.includes(path));
  const snapshots = await snapshotFiles(directory, existingPaths, rollbackLimit);

  const orderedFolders = [...folderPaths].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  for (const path of orderedFolders) await directoryAt(directory, path, true);
  const changedPaths = new Set();
  try {
    for (const entry of files) {
      changedPaths.add(entry.path);
      await writeFile(directory, entry.path, entry.content);
    }
    for (const path of staleFiles) {
      changedPaths.add(path);
      await removeFile(directory, path);
    }
  } catch (error) {
    const rollbackErrors = await rollbackChanges(directory, changedPaths, snapshots);
    const rollbackNote = rollbackErrors.length
      ? ` Some destination files could not be restored: ${rollbackErrors.join("; ")}`
      : " All changed destination files were restored.";
    throw new Error(`Folder synchronization failed: ${error.message || error}.${rollbackNote}`, { cause: error });
  }

  return { saved: true, writtenFiles: files.length, createdOrEnsuredFolders: folderPaths.size, removedFiles: staleFiles.length };
}

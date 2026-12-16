import { extension, fileName, parentPath, validateWorkspacePath } from "../shared/paths.js";
import { cloneContent, isBinaryContent } from "../shared/files.js";

function makeError(message, code) {
  const error = new Error(message);
  error.name = "VirtualFileSystemError";
  error.code = code;
  return error;
}

function isWithin(path, root) {
  return path === root || path.startsWith(`${root}/`);
}

function cloneEntry(entry) {
  return entry.kind === "file"
    ? { path: entry.path, kind: "file", content: cloneContent(entry.content) }
    : { path: entry.path, kind: "folder" };
}

function normalizeEntries(entries) {
  if (!Array.isArray(entries)) throw makeError("Workspace entries must be an array.", "INVALID_ENTRIES");
  const explicit = new Map();
  for (const input of entries) {
    if (!input || !["file", "folder"].includes(input.kind)) {
      throw makeError("Every workspace entry must be a file or folder.", "INVALID_ENTRY");
    }
    let path;
    try {
      path = validateWorkspacePath(input.path);
    } catch (error) {
      throw makeError(`${error.message} (${String(input.path ?? "")})`, "INVALID_PATH");
    }
    if (explicit.has(path)) throw makeError(`The path already exists: ${path}`, "PATH_EXISTS");
    if (input.kind === "file" && typeof input.content !== "string" && !isBinaryContent(input.content)) {
      throw makeError(`File content must be text or bytes: ${path}`, "INVALID_CONTENT");
    }
    explicit.set(path, input.kind === "file"
      ? { path, kind: "file", content: cloneContent(input.content) }
      : { path, kind: "folder" });
  }

  for (const entry of explicit.values()) {
    const parent = parentPath(entry.path);
    let ancestor = parent;
    while (ancestor) {
      if (explicit.get(ancestor)?.kind === "file") {
        throw makeError(`A file cannot contain another path: ${ancestor}`, "PATH_CONFLICT");
      }
      ancestor = parentPath(ancestor);
    }
  }

  const normalized = [];
  const seen = new Set();
  const addFolder = (path) => {
    if (!path || seen.has(path)) return;
    const existing = explicit.get(path);
    if (existing?.kind === "file") throw makeError(`A file cannot contain another path: ${path}`, "PATH_CONFLICT");
    seen.add(path);
    normalized.push(existing ? cloneEntry(existing) : { path, kind: "folder" });
  };

  for (const entry of explicit.values()) {
    const parents = [];
    let parent = parentPath(entry.path);
    while (parent) {
      parents.unshift(parent);
      parent = parentPath(parent);
    }
    parents.forEach(addFolder);
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    normalized.push(cloneEntry(entry));
  }
  return normalized;
}

export class VirtualFileSystem {
  #entries;

  constructor(entries = []) {
    this.#entries = normalizeEntries(entries);
  }

  get entries() {
    return this.snapshot();
  }

  snapshot() {
    return this.#entries.map(cloneEntry);
  }

  get(path) {
    const normalized = validateWorkspacePath(path);
    const entry = this.#entries.find((candidate) => candidate.path === normalized);
    return entry ? cloneEntry(entry) : null;
  }

  has(path) {
    try {
      return this.#entries.some((entry) => entry.path === validateWorkspacePath(path));
    } catch {
      return false;
    }
  }

  createFile(path, content = "") {
    if (typeof content !== "string" && !isBinaryContent(content)) throw makeError("File content must be text or bytes.", "INVALID_CONTENT");
    const normalized = validateWorkspacePath(path);
    const candidate = [...this.#entries, { path: normalized, kind: "file", content }];
    this.#commit(candidate);
    return this.get(normalized);
  }

  createFolder(path) {
    const normalized = validateWorkspacePath(path);
    const candidate = [...this.#entries, { path: normalized, kind: "folder" }];
    this.#commit(candidate);
    return this.get(normalized);
  }

  updateFile(path, content) {
    if (typeof content !== "string" && !isBinaryContent(content)) throw makeError("File content must be text or bytes.", "INVALID_CONTENT");
    const normalized = validateWorkspacePath(path);
    const index = this.#entries.findIndex((candidate) => candidate.path === normalized);
    if (index < 0) throw makeError(`Path does not exist: ${normalized}`, "NOT_FOUND");
    if (this.#entries[index].kind !== "file") throw makeError(`Path is not a file: ${normalized}`, "NOT_A_FILE");
    this.#entries[index] = { path: normalized, kind: "file", content: cloneContent(content) };
    return this.get(normalized);
  }

  rename(path, nextPath) {
    return this.move(path, nextPath);
  }

  move(path, nextPath) {
    const sourcePath = validateWorkspacePath(path);
    const destinationPath = validateWorkspacePath(nextPath);
    const source = this.get(sourcePath);
    if (!source) throw makeError(`Path does not exist: ${sourcePath}`, "NOT_FOUND");
    if (sourcePath === destinationPath) return source;
    if (source.kind === "folder" && isWithin(destinationPath, sourcePath)) {
      throw makeError("A folder cannot be moved into itself or one of its descendants.", "MOVE_INTO_DESCENDANT");
    }

    const moving = this.#entries.filter((entry) => isWithin(entry.path, sourcePath));
    const retained = this.#entries.filter((entry) => !isWithin(entry.path, sourcePath));
    const moved = moving.map((entry) => ({
      ...cloneEntry(entry),
      path: `${destinationPath}${entry.path.slice(sourcePath.length)}`
    }));
    this.#commit([...retained, ...moved]);
    return this.get(destinationPath);
  }

  moveToFolder(path, folderPath = "") {
    const sourcePath = validateWorkspacePath(path);
    const destination = folderPath ? validateWorkspacePath(folderPath) : "";
    const folder = destination ? this.get(destination) : null;
    if (destination && (!folder || folder.kind !== "folder")) {
      throw makeError(`Destination folder does not exist: ${destination}`, "NOT_A_FOLDER");
    }
    return this.move(sourcePath, destination ? `${destination}/${fileName(sourcePath)}` : fileName(sourcePath));
  }

  copy(path, nextPath) {
    const sourcePath = validateWorkspacePath(path);
    const destinationPath = validateWorkspacePath(nextPath);
    const source = this.get(sourcePath);
    if (!source) throw makeError(`Path does not exist: ${sourcePath}`, "NOT_FOUND");
    if (source.kind === "folder" && isWithin(destinationPath, sourcePath)) {
      throw makeError("A folder cannot be copied into itself or one of its descendants.", "COPY_INTO_DESCENDANT");
    }
    const copied = this.#entries
      .filter((entry) => isWithin(entry.path, sourcePath))
      .map((entry) => ({ ...cloneEntry(entry), path: `${destinationPath}${entry.path.slice(sourcePath.length)}` }));
    this.#commit([...this.#entries, ...copied]);
    return this.get(destinationPath);
  }

  duplicate(path) {
    const sourcePath = validateWorkspacePath(path);
    const source = this.get(sourcePath);
    if (!source) throw makeError(`Path does not exist: ${sourcePath}`, "NOT_FOUND");
    const parent = parentPath(sourcePath);
    const originalName = fileName(sourcePath);
    const ext = source.kind === "file" ? extension(sourcePath) : "";
    const stem = ext ? originalName.slice(0, -(ext.length + 1)) : originalName;
    let sequence = 1;
    let destination;
    do {
      const suffix = sequence === 1 ? " copy" : ` copy ${sequence}`;
      const name = `${stem}${suffix}${ext ? `.${ext}` : ""}`;
      destination = parent ? `${parent}/${name}` : name;
      sequence += 1;
    } while (this.has(destination));
    return this.copy(sourcePath, destination);
  }

  delete(path) {
    const normalized = validateWorkspacePath(path);
    if (!this.has(normalized)) throw makeError(`Path does not exist: ${normalized}`, "NOT_FOUND");
    this.#commit(this.#entries.filter((entry) => !isWithin(entry.path, normalized)));
  }

  #commit(entries) {
    this.#entries = normalizeEntries(entries);
  }
}

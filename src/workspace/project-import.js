import { MAX_IMPORTED_ARCHIVE, MAX_IMPORTED_BYTES, MAX_IMPORTED_FILES } from "../core/state.js";
import { validateWorkspacePath } from "../shared/paths.js";
import { fingerprintBytes } from "./folder-fingerprint.js";

const BINARY_MIME_PREFIXES = ["image/", "audio/", "video/", "font/"];
const BINARY_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "mp3", "wav", "ogg", "mp4", "webm", "woff", "woff2", "ttf", "otf", "pdf", "zip", "wasm"]);

export function decodeTextBytes(bytes, label = "file") {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  const sample = bytes.subarray(0, Math.min(bytes.length, 8192));
  let controls = 0;
  for (const byte of sample) {
    if (byte === 0 || (byte < 9) || (byte > 13 && byte < 32)) controls += 1;
  }
  if (controls > Math.max(1, sample.length * 0.02)) {
    throw new Error(`Unsupported binary file: ${label}.`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`Unsupported binary or non-UTF-8 file: ${label}.`);
  }
}

function contentFromBytes(input, label, mime = "") {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const ext = String(label).split(".").pop().toLowerCase();
  if ((BINARY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix)) && ext !== "svg") || BINARY_EXTENSIONS.has(ext)) return bytes.slice();
  try {
    return decodeTextBytes(bytes, label);
  } catch {
    return bytes.slice();
  }
}

async function readFileContent(file, totalBytes) {
  const nextTotal = totalBytes + (file.size || 0);
  if (nextTotal > MAX_IMPORTED_BYTES) throw new Error("Project content is larger than 100 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { content: contentFromBytes(bytes, file.name, file.type || ""), totalBytes: nextTotal };
}

function safeArchivePath(rawPath) {
  const path = String(rawPath || "").replaceAll("\\", "/").replace(/\/$/, "");
  if (!path || path === ".") return "";
  if (path.split("/").some((part) => part === "..")) throw new Error(`Unsafe ZIP path: ${rawPath}`);
  return validateWorkspacePath(path);
}

function isSymbolicLink(item) {
  const permissions = Number(item.unixPermissions || 0);
  return ((permissions >>> 12) & 0xf) === 0xa;
}

export async function entriesFromZipFile(file) {
  const { default: JSZip } = await import("jszip");
  if (file.size > MAX_IMPORTED_ARCHIVE) throw new Error("ZIP archive is larger than 32 MB.");
  const zipBytes = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(zipBytes);
  const entries = [];
  const seen = new Set();
  let declaredTotal = 0;
  const archiveEntries = Object.entries(zip.files);
  if (archiveEntries.length > MAX_IMPORTED_FILES) throw new Error(`ZIP contains more than ${MAX_IMPORTED_FILES} entries.`);

  for (const [rawPath, item] of archiveEntries) {
    if (item.unsafeOriginalName) {
      const originalPath = String(item.unsafeOriginalName).replaceAll("\\", "/");
      if (originalPath.split("/").some((part) => part === "..") || originalPath.startsWith("/")) {
        throw new Error(`Unsafe ZIP path: ${item.unsafeOriginalName}`);
      }
    }
    const path = safeArchivePath(item.unsafeOriginalName || rawPath);
    if (!path) continue;
    if (seen.has(path)) throw new Error(`ZIP contains a duplicate path: ${path}`);
    seen.add(path);
    if (isSymbolicLink(item)) throw new Error(`ZIP symbolic links are not supported: ${path}`);
    if (item.dir) {
      entries.push({ path, kind: "folder" });
      continue;
    }

    const declaredSize = item._data?.uncompressedSize;
    if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
      throw new Error(`Could not verify the expanded size of ${path}.`);
    }
    declaredTotal += declaredSize;
    if (declaredTotal > MAX_IMPORTED_BYTES) throw new Error("ZIP project content is larger than 100 MiB.");
    const bytes = await item.async("uint8array");
    if (bytes.byteLength > declaredSize || bytes.byteLength > MAX_IMPORTED_BYTES) {
      throw new Error(`ZIP entry expanded beyond its declared size: ${path}`);
    }
    entries.push({ path, kind: "file", content: contentFromBytes(bytes, path) });
  }
  return entries;
}

export async function entriesFromDirectoryFiles(fileList) {
  const files = [...fileList];
  if (files.length > MAX_IMPORTED_FILES) throw new Error(`Folder contains more than ${MAX_IMPORTED_FILES} files.`);
  const rootName = files[0]?.webkitRelativePath?.split("/")[0] || "imported-project";
  const entries = [];
  const seen = new Set();
  let totalBytes = 0;
  for (const file of files) {
    const relative = file.webkitRelativePath || file.name;
    const parts = relative.replaceAll("\\", "/").split("/");
    const path = parts.length > 1 ? parts.slice(1).join("/") : parts[0];
    const clean = validateWorkspacePath(path);
    if (seen.has(clean)) throw new Error(`Folder contains a duplicate path: ${clean}`);
    seen.add(clean);
    const decoded = await readFileContent(file, totalBytes);
    totalBytes = decoded.totalBytes;
    entries.push({ path: clean, kind: "file", content: decoded.content });
  }
  return { rootName, entries };
}

export async function readDirectoryHandleSnapshot(handle) {
  const entries = [];
  const fingerprints = {};
  let fileCount = 0;
  let totalBytes = 0;
  async function visit(directory, prefix = "") {
    for await (const [name, child] of directory.entries()) {
      const path = prefix ? `${prefix}/${name}` : name;
      if (child.kind === "directory") {
        if (entries.length >= MAX_IMPORTED_FILES) throw new Error(`Folder contains more than ${MAX_IMPORTED_FILES} entries.`);
        entries.push({ path, kind: "folder" });
        await visit(child, path);
      } else {
        fileCount += 1;
        if (fileCount > MAX_IMPORTED_FILES) throw new Error(`Folder contains more than ${MAX_IMPORTED_FILES} files.`);
        const file = await child.getFile();
        if (file.size > MAX_IMPORTED_BYTES || totalBytes + file.size > MAX_IMPORTED_BYTES) {
          throw new Error("Folder content is larger than 100 MiB.");
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const nextTotal = totalBytes + (file.size || 0);
        if (nextTotal > MAX_IMPORTED_BYTES) throw new Error("Folder content is larger than 100 MiB.");
        const content = contentFromBytes(bytes, file.name, file.type || "");
        const fingerprint = await fingerprintBytes(bytes);
        const decoded = { content, totalBytes: nextTotal };
        totalBytes = decoded.totalBytes;
        entries.push({ path, kind: "file", content: decoded.content });
        fingerprints[path] = fingerprint;
      }
    }
  }
  await visit(handle);
  return { entries, fingerprints };
}

export async function readDirectoryHandle(handle) {
  return (await readDirectoryHandleSnapshot(handle)).entries;
}

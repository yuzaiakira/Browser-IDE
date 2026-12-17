import { Buffer as BufferPolyfill } from "buffer";
import { isBinaryContent } from "../shared/files.js";
import { validateWorkspacePath } from "../shared/paths.js";

if (!globalThis.Buffer) globalThis.Buffer = BufferPolyfill;

const normalizeGitPath = (path) => String(path).replaceAll("\\", "/");

export class LocalGitRepository {
  constructor({ git, fs, dir }) {
    this.git = git;
    this.fs = fs;
    this.storage = fs.promises || fs;
    this.dir = normalizeGitPath(dir).replace(/\/$/, "") || "/";
  }

  async syncWorkspace(entries) {
    const files = new Map();
    const folders = new Set();
    for (const entry of entries) {
      const path = validateWorkspacePath(entry.path);
      if (path.split("/").includes(".git")) throw new Error("Workspace paths cannot write into the Git metadata folder.");
      let parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      while (parent) {
        folders.add(parent);
        parent = parent.includes("/") ? parent.slice(0, parent.lastIndexOf("/")) : "";
      }
      if (entry.kind === "folder") folders.add(path);
      else files.set(path, entry.content);
    }

    await this.#ensureDirectory(this.dir);
    const existing = [];
    await this.#walk(this.dir, "", existing);
    for (const path of existing) {
      if (!files.has(path)) await this.storage.unlink(`${this.dir}/${path}`);
    }
    for (const path of folders) await this.#ensureDirectory(`${this.dir}/${path}`);
    for (const [path, content] of files) {
      if (typeof content !== "string" && !isBinaryContent(content)) throw new Error(`Unsupported workspace content: ${path}`);
      const absolute = `${this.dir}/${path}`;
      await this.#ensureDirectory(absolute.slice(0, absolute.lastIndexOf("/")));
      await this.storage.writeFile(absolute, content instanceof ArrayBuffer ? new Uint8Array(content) : content);
    }
  }

  async initialize(entries = []) {
    await this.syncWorkspace(entries);
    await this.git.init({ fs: this.fs, dir: this.dir, defaultBranch: "main" });
    return this.status();
  }

  async isInitialized() {
    try { await this.storage.stat(`${this.dir}/.git/HEAD`); return true; }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
  }

  async status(entries) {
    if (entries) await this.syncWorkspace(entries);
    const rows = await this.git.statusMatrix({ fs: this.fs, dir: this.dir });
    return rows.map(([path, head, worktree, stage]) => ({ path, head, worktree, stage }))
      .filter((row) => row.head !== 1 || row.worktree !== 1 || row.stage !== 1)
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async readWorkspace() {
    const entries = [];
    const visit = async (directory, prefix = "") => {
      for (const name of await this.storage.readdir(directory)) {
        if (!prefix && name === ".git") continue;
        const path = prefix ? `${prefix}/${name}` : name;
        const absolute = `${directory}/${name}`;
        const stat = await this.storage.stat(absolute);
        if (stat.isDirectory()) {
          entries.push({ path, kind: "folder" });
          await visit(absolute, path);
        } else {
          entries.push({ path, kind: "file", content: decodeGitContent(await this.storage.readFile(absolute)) });
        }
      }
    };
    await visit(this.dir);
    return entries;
  }

  async stage(path) {
    const row = (await this.git.statusMatrix({ fs: this.fs, dir: this.dir, filepaths: [path] }))[0];
    if (!row) throw new Error(`File not found in repository: ${path}`);
    if (row[2] === 0) await this.git.remove({ fs: this.fs, dir: this.dir, filepath: path });
    else await this.git.add({ fs: this.fs, dir: this.dir, filepath: path });
  }

  async unstage(path) {
    await this.git.resetIndex({ fs: this.fs, dir: this.dir, filepath: path });
  }

  async commit(message, author) {
    const trimmed = String(message || "").trim();
    if (!trimmed) throw new Error("Enter a commit message.");
    const name = String(author?.name || "").trim();
    const email = String(author?.email || "").trim();
    if (!name || !email) throw new Error("Enter a Git author name and email.");
    return this.git.commit({ fs: this.fs, dir: this.dir, message: trimmed, author: { name, email } });
  }

  log(depth = 20) {
    return this.git.log({ fs: this.fs, dir: this.dir, depth }).catch((error) => {
      if (/could not find refs\/heads\//i.test(error.message || "")) return [];
      throw error;
    });
  }

  async branches() {
    let current;
    try { current = await this.git.currentBranch({ fs: this.fs, dir: this.dir }); }
    catch (error) {
      if (!/could not find refs\/heads\//i.test(error.message || "")) throw error;
      const head = await this.storage.readFile(`${this.dir}/.git/HEAD`, "utf8");
      current = head.match(/^ref: refs\/heads\/(.+)$/m)?.[1] || null;
    }
    let names;
    try { names = await this.git.listBranches({ fs: this.fs, dir: this.dir }); }
    catch (error) {
      if (!/could not find refs\/heads\//i.test(error.message || "")) throw error;
      names = [];
    }
    return { current, names };
  }

  async createBranch(name) {
    const ref = String(name || "").trim();
    if (!/^[\w][\w./-]{0,99}$/.test(ref) || ref.endsWith("/") || ref.includes("..")) throw new Error("Enter a valid branch name.");
    await this.git.branch({ fs: this.fs, dir: this.dir, ref });
    return ref;
  }

  checkout(name) {
    return this.git.checkout({ fs: this.fs, dir: this.dir, ref: name });
  }

  async discard(path) {
    const normalized = validateWorkspacePath(path);
    const row = (await this.git.statusMatrix({ fs: this.fs, dir: this.dir, filepaths: [normalized] }))[0];
    if (!row) throw new Error(`File not found in repository: ${normalized}`);
    await this.git.resetIndex({ fs: this.fs, dir: this.dir, filepath: normalized });
    if (row[1] === 0) {
      try { await this.storage.unlink(`${this.dir}/${normalized}`); } catch (error) { if (error.code !== "ENOENT") throw error; }
      return { path: normalized, content: null, deleted: true };
    }
    const oid = await this.git.resolveRef({ fs: this.fs, dir: this.dir, ref: "HEAD" });
    const blob = await this.git.readBlob({ fs: this.fs, dir: this.dir, oid, filepath: normalized });
    const content = decodeGitContent(blob.blob);
    await this.storage.writeFile(`${this.dir}/${normalized}`, blob.blob);
    return { path: normalized, content, deleted: false };
  }

  async diff(path) {
    const row = (await this.git.statusMatrix({ fs: this.fs, dir: this.dir, filepaths: [path] }))[0];
    if (!row) throw new Error(`File not found in repository: ${path}`);
    const oid = row[1] === 0 ? null : await this.git.resolveRef({ fs: this.fs, dir: this.dir, ref: "HEAD" });
    const before = oid ? (await this.git.readBlob({ fs: this.fs, dir: this.dir, oid, filepath: path })).blob : new Uint8Array();
    let after;
    try { after = await this.storage.readFile(`${this.dir}/${path}`); }
    catch (error) { if (error.code === "ENOENT") after = null; else throw error; }
    const beforeText = decodeGitContent(before);
    const afterText = after === null ? null : decodeGitContent(after);
    if (typeof beforeText !== "string" || (after !== null && typeof afterText !== "string")) {
      return { path, binary: true, beforeBytes: before.byteLength, afterBytes: after?.byteLength ?? 0, lines: [] };
    }
    return { path, binary: false, lines: lineDiff(beforeText, afterText) };
  }

  async #ensureDirectory(path) {
    if (!path || path === "/") return;
    const parts = path.split("/").filter(Boolean);
    let current = path.startsWith("/") ? "" : ".";
    for (const part of parts) {
      current += `/${part}`;
      try {
        const stat = await this.storage.stat(current);
        if (!stat.isDirectory()) throw new Error(`A file blocks required repository folder ${current}.`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        await this.storage.mkdir(current);
      }
    }
  }

  async #walk(directory, prefix, files) {
    let children;
    try { children = await this.storage.readdir(directory); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const name of children) {
      if (!prefix && name === ".git") continue;
      const relative = prefix ? `${prefix}/${name}` : name;
      const absolute = `${directory}/${name}`;
      const stat = await this.storage.stat(absolute);
      if (stat.isDirectory()) await this.#walk(absolute, relative, files);
      else files.push(relative);
    }
  }
}

export function createBrowserGitRepository(projectId) {
  const identifier = encodeURIComponent(String(projectId));
  const database = `browser-ide-git-${identifier}`;
  const dir = "/workspace";
  return Promise.all([import("isomorphic-git"), import("@isomorphic-git/lightning-fs")]).then(([gitModule, fsModule]) => {
    const LightningFS = fsModule.default;
    const filesystem = new LightningFS(database);
    return new LocalGitRepository({ git: gitModule.default, fs: filesystem.promises, dir });
  });
}

const browserRepositories = new Map();

export function getBrowserGitRepository(projectId) {
  const identifier = String(projectId);
  if (!browserRepositories.has(identifier)) browserRepositories.set(identifier, createBrowserGitRepository(identifier));
  return browserRepositories.get(identifier);
}

function decodeGitContent(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const sample = text.slice(0, 4096);
    // eslint-disable-next-line no-control-regex -- raw Git blobs use control bytes to distinguish binary content
    const controls = [...sample].filter((character) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(character)).length;
    return controls > Math.max(1, sample.length * 0.02) ? bytes.slice() : text;
  }
  catch { return bytes.slice(); }
}

function lineDiff(beforeText, afterText) {
  const before = beforeText === "" ? [] : beforeText.replace(/\n$/, "").split("\n");
  const after = afterText === null ? [] : afterText.replace(/\n$/, "").split("\n");
  if (before.length * after.length > 1_000_000) return [{ type: "summary", text: `Diff omitted (${before.length} old lines, ${after.length} new lines).` }];
  const table = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) { lines.push({ type: "context", text: before[i++] }); j += 1; }
    else if (j < after.length && (i === before.length || table[i][j + 1] >= table[i + 1]?.[j])) lines.push({ type: "addition", text: after[j++] });
    else lines.push({ type: "deletion", text: before[i++] });
  }
  return lines;
}

import assert from "node:assert/strict";
import test from "node:test";
import { writeDirectoryHandle } from "../src/workspace/project-export.js";

class MemoryFileHandle {
  kind = "file";

  constructor(content = "", { failWrite = false } = {}) {
    this.content = content;
    this.failWriteCount = failWrite ? 1 : 0;
    this.abortCount = 0;
  }

  async getFile() {
    const bytes = typeof this.content === "string" ? new TextEncoder().encode(this.content) : this.content;
    return { size: bytes.byteLength, arrayBuffer: async () => bytes.slice().buffer };
  }

  async createWritable() {
    const original = this.content;
    return {
      write: async (content) => {
        if (this.failWriteCount > 0) { this.failWriteCount -= 1; throw new Error("permission denied"); }
        this.content = typeof content === "string" ? content
          : typeof original === "string" ? new TextDecoder().decode(content) : content.slice();
      },
      close: async () => {},
      abort: async () => { this.abortCount += 1; this.content = original; }
    };
  }
}

class MemoryDirectoryHandle {
  kind = "directory";
  children = new Map();

  async *entries() {
    yield* this.children.entries();
  }

  async getDirectoryHandle(name, { create = false } = {}) {
    const existing = this.children.get(name);
    if (existing) {
      if (existing.kind !== "directory") throw new Error(`${name} is not a directory`);
      return existing;
    }
    if (!create) throw new Error(`${name} does not exist`);
    const directory = new MemoryDirectoryHandle();
    this.children.set(name, directory);
    return directory;
  }

  async getFileHandle(name, { create = false } = {}) {
    const existing = this.children.get(name);
    if (existing) {
      if (existing.kind !== "file") throw new Error(`${name} is not a file`);
      return existing;
    }
    if (!create) throw new Error(`${name} does not exist`);
    const file = new MemoryFileHandle();
    this.children.set(name, file);
    return file;
  }

  async removeEntry(name) {
    if (name === this.failRemoveName && this.failRemoveCount > 0) { this.failRemoveCount -= 1; throw new Error("remove denied"); }
    if (!this.children.delete(name)) throw new Error(`${name} does not exist`);
  }
}

test("folder export creates nested and empty folders, writes files, and removes confirmed stale files", async () => {
  const root = new MemoryDirectoryHandle();
  root.children.set("stale.txt", new MemoryFileHandle("old"));
  const nested = new MemoryDirectoryHandle();
  nested.children.set("old.js", new MemoryFileHandle("old"));
  root.children.set("nested", nested);
  let confirmed;

  const result = await writeDirectoryHandle(root, [
    { path: "index.html", kind: "file", content: "<h1>fresh</h1>" },
    { path: "src", kind: "folder" },
    { path: "src/empty", kind: "folder" },
    { path: "src/main.js", kind: "file", content: "console.log(1);" }
  ], { confirmDelete: async (paths) => { confirmed = paths; return true; } });

  assert.deepEqual(confirmed.sort(), ["nested/old.js", "stale.txt"]);
  assert.equal(result.saved, true);
  assert.equal(result.removedFiles, 2);
  assert.equal((await root.getFileHandle("index.html")).content, "<h1>fresh</h1>");
  assert.equal((await (await root.getDirectoryHandle("src")).getFileHandle("main.js")).content, "console.log(1);");
  assert.equal((await (await root.getDirectoryHandle("src")).getDirectoryHandle("empty")).kind, "directory");
  assert.equal(root.children.has("stale.txt"), false);
  assert.equal(nested.children.has("old.js"), false);
});

test("folder export cancellation leaves the destination unchanged", async () => {
  const root = new MemoryDirectoryHandle();
  root.children.set("stale.txt", new MemoryFileHandle("keep"));
  const result = await writeDirectoryHandle(root, [
    { path: "new.txt", kind: "file", content: "new" }
  ], { confirmDelete: async () => false });

  assert.equal(result.saved, false);
  assert.equal(result.cancelled, true);
  assert.deepEqual(result.staleFiles, ["stale.txt"]);
  assert.equal(root.children.has("new.txt"), false);
  assert.equal(root.children.get("stale.txt").content, "keep");
});

test("folder export bounds destination scans before modifying files", async () => {
  const root = new MemoryDirectoryHandle();
  root.children.set("a.txt", new MemoryFileHandle());
  root.children.set("b.txt", new MemoryFileHandle());
  await assert.rejects(writeDirectoryHandle(root, [], { entryLimit: 1 }), /more than 1 entries/);
  assert.equal(root.children.size, 2);
});

test("folder export rolls back overwritten files and preserves stale files after a partial write failure", async () => {
  const root = new MemoryDirectoryHandle();
  const original = new MemoryFileHandle("original a");
  const failing = new MemoryFileHandle("original b", { failWrite: true });
  root.children.set("a.txt", original);
  root.children.set("b.txt", failing);
  root.children.set("stale.txt", new MemoryFileHandle("keep stale"));

  await assert.rejects(writeDirectoryHandle(root, [
    { path: "a.txt", kind: "file", content: "new a" },
    { path: "b.txt", kind: "file", content: "new b" }
  ], { confirmDelete: async () => true }), /All changed destination files were restored/);
  assert.equal(original.content, "original a");
  assert.equal(failing.content, "original b");
  assert.equal(failing.abortCount, 1);
  assert.equal(root.children.get("stale.txt").content, "keep stale");
});

test("folder export refuses rollback snapshots over the configured safety limit before writing", async () => {
  const root = new MemoryDirectoryHandle();
  const existing = new MemoryFileHandle("too large to snapshot");
  root.children.set("existing.txt", existing);
  await assert.rejects(writeDirectoryHandle(root, [
    { path: "existing.txt", kind: "file", content: "new" },
    { path: "new.txt", kind: "file", content: "new file" }
  ], { rollbackLimit: 2 }), /no files were changed/);
  assert.equal(existing.content, "too large to snapshot");
  assert.equal(root.children.has("new.txt"), false);
});

test("folder export restores stale files when a partial deletion fails", async () => {
  const root = new MemoryDirectoryHandle();
  root.children.set("stale-a.txt", new MemoryFileHandle("a"));
  root.children.set("stale-b.txt", new MemoryFileHandle("b"));
  root.failRemoveName = "stale-b.txt";
  root.failRemoveCount = 1;

  await assert.rejects(writeDirectoryHandle(root, [], { confirmDelete: async () => true }), /All changed destination files were restored/);
  assert.equal(root.children.get("stale-a.txt").content, "a");
  assert.equal(root.children.get("stale-b.txt").content, "b");
});

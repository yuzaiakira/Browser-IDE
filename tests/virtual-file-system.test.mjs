import assert from "node:assert/strict";
import test from "node:test";
import { validateWorkspacePath } from "../src/shared/paths.js";
import { VirtualFileSystem } from "../src/workspace/virtual-file-system.js";

test("workspace paths reject absolute and traversal paths", () => {
  assert.equal(validateWorkspacePath("src\\nested\\app.js"), "src/nested/app.js");
  assert.throws(() => validateWorkspacePath("../secret.txt"), /traversal/);
  assert.throws(() => validateWorkspacePath("/absolute.txt"), /relative/);
  assert.throws(() => validateWorkspacePath("C:\\secret.txt"), /relative/);
  assert.throws(() => validateWorkspacePath(`${Array.from({ length: 66 }, () => "x").join("/")}/file.txt`), /64 folders deep/);
  assert.throws(() => validateWorkspacePath(`src/${"x".repeat(256)}.js`), /segment that is too long/);
});

test("construction materializes nested folders and rejects path conflicts", () => {
  const fs = new VirtualFileSystem([{ path: "src/deep/app.js", kind: "file", content: "ok" }]);
  assert.deepEqual(fs.entries.map(({ path, kind }) => [path, kind]), [
    ["src", "folder"], ["src/deep", "folder"], ["src/deep/app.js", "file"]
  ]);
  assert.throws(() => new VirtualFileSystem([
    { path: "src", kind: "file", content: "" },
    { path: "src/app.js", kind: "file", content: "" }
  ]), /cannot (contain|replace)/);
  assert.throws(() => new VirtualFileSystem([
    { path: "src/app.js", kind: "file", content: "" },
    { path: "src/app.js", kind: "folder" }
  ]), /already exists/);
});

test("create and delete operations preserve nested entries", () => {
  const fs = new VirtualFileSystem();
  fs.createFile("src/nested/app.js", "console.log(1)");
  assert.equal(fs.get("src/nested").kind, "folder");
  fs.delete("src");
  assert.equal(fs.entries.length, 0);
});

test("entry reads are defensive and file updates go through the filesystem", () => {
  const fileSystem = new VirtualFileSystem([{ path: "src/main.js", kind: "file", content: "before" }]);
  const readEntry = fileSystem.get("src/main.js");
  readEntry.content = "outside mutation";
  const listedEntry = fileSystem.entries.find((entry) => entry.path === "src/main.js");
  listedEntry.content = "outside list mutation";
  assert.equal(fileSystem.get("src/main.js").content, "before");
  fileSystem.updateFile("src/main.js", "after");
  assert.equal(fileSystem.get("src/main.js").content, "after");
  assert.throws(() => fileSystem.updateFile("src", "not a file"), /not a file/);
  assert.throws(() => fileSystem.updateFile("src/main.js", 7), /text or bytes/);
});

test("binary file reads, copies, and updates use defensive byte arrays", () => {
  const fileSystem = new VirtualFileSystem([{ path: "assets/logo.png", kind: "file", content: new Uint8Array([0, 1, 255]) }]);
  const read = fileSystem.get("assets/logo.png");
  read.content[0] = 9;
  assert.deepEqual([...fileSystem.get("assets/logo.png").content], [0, 1, 255]);
  fileSystem.copy("assets/logo.png", "backup/logo.png");
  fileSystem.updateFile("backup/logo.png", new Uint8Array([7, 8]));
  assert.deepEqual([...fileSystem.get("assets/logo.png").content], [0, 1, 255]);
  assert.deepEqual([...fileSystem.get("backup/logo.png").content], [7, 8]);
});

test("rename and move atomically update a folder subtree", () => {
  const fs = new VirtualFileSystem([
    { path: "src/nested/app.js", kind: "file", content: "a" },
    { path: "target", kind: "folder" }
  ]);
  fs.rename("src", "lib");
  assert.equal(fs.get("lib/nested/app.js").content, "a");
  fs.moveToFolder("lib", "target");
  assert.equal(fs.get("target/lib/nested/app.js").content, "a");
  assert.equal(fs.has("lib"), false);
});

test("move into self and collisions are rejected without partial mutation", () => {
  const fs = new VirtualFileSystem([
    { path: "src/nested/app.js", kind: "file", content: "a" },
    { path: "other/src/nested/app.js", kind: "file", content: "b" }
  ]);
  const before = JSON.stringify(fs.entries);
  assert.throws(() => fs.move("src", "src/nested/moved"), /descendants/);
  assert.throws(() => fs.move("src", "other/src"), /already exists/);
  assert.equal(JSON.stringify(fs.entries), before);
});

test("copy, duplicate, and copy/paste path choices preserve content", () => {
  const fs = new VirtualFileSystem([{ path: "src/app.test.js", kind: "file", content: "test" }]);
  fs.copy("src/app.test.js", "backup/app.test.js");
  const duplicate = fs.duplicate("src/app.test.js");
  assert.equal(duplicate.path, "src/app.test copy.js");
  assert.equal(fs.get("backup/app.test.js").content, "test");
  assert.equal(fs.get(duplicate.path).content, "test");
  assert.equal(fs.get("backup").kind, "folder");
});

test("folder copies retain empty folders and reject copies into descendants", () => {
  const fs = new VirtualFileSystem([
    { path: "assets/empty", kind: "folder" },
    { path: "assets/a.txt", kind: "file", content: "a" }
  ]);
  fs.copy("assets", "assets-backup");
  assert.equal(fs.get("assets-backup/empty").kind, "folder");
  assert.throws(() => fs.copy("assets", "assets/child"), /descendants/);
});

import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { decodeTextBytes, entriesFromDirectoryFiles, entriesFromZipFile, readDirectoryHandleSnapshot } from "../src/workspace/project-import.js";

function webkitFile(contents, name, relativePath, type = "text/plain") {
  const file = new File([contents], name, { type });
  Object.defineProperty(file, "webkitRelativePath", { value: relativePath });
  return file;
}

test("ZIP import validates entries and materializes nested text", async () => {
  const zip = new JSZip();
  zip.file("src/main.js", "console.log('ok')");
  zip.folder("empty");
  const blob = await zip.generateAsync({ type: "blob" });
  const file = new File([blob], "project.zip");
  const entries = await entriesFromZipFile(file);
  assert.ok(entries.some((entry) => entry.path === "src" && entry.kind === "folder"));
  assert.ok(entries.some((entry) => entry.path === "empty" && entry.kind === "folder"));
  assert.equal(entries.find((entry) => entry.path === "src/main.js").content, "console.log('ok')");
});

test("ZIP import rejects traversal paths before accepting archive content", async () => {
  const zip = new JSZip();
  zip.file("../outside.txt", "no");
  const blob = await zip.generateAsync({ type: "blob" });
  const file = new File([blob], "unsafe.zip");
  await assert.rejects(entriesFromZipFile(file), /Unsafe ZIP path/);
});

test("folder import strips the selected root and preserves binary bytes", async () => {
  const file = webkitFile("const value = 1;", "main.js", "project/src/main.js", "text/javascript");
  const result = await entriesFromDirectoryFiles([file]);
  assert.equal(result.rootName, "project");
  assert.deepEqual(result.entries, [{ path: "src/main.js", kind: "file", content: "const value = 1;" }]);
  const image = await entriesFromDirectoryFiles([webkitFile(new Uint8Array([0, 1, 2, 255]), "image.png", "project/image.png", "image/png")]);
  assert.deepEqual([...image.entries[0].content], [0, 1, 2, 255]);
});

test("native directory snapshot records fingerprints for nested binary-safe contents and empty folders", async () => {
  const fileHandle = (name, bytes, type = "text/plain") => ({
    kind: "file",
    async getFile() { return new File([bytes], name, { type }); }
  });
  const folder = (children) => ({
    kind: "directory",
    async *entries() { yield* children.entries(); }
  });
  const root = folder(new Map([
    ["src", folder(new Map([["main.js", fileHandle("main.js", "const value = 2;")] ]))],
    ["assets", folder(new Map([["logo.png", fileHandle("logo.png", new Uint8Array([0, 7, 255]), "image/png")]]))],
    ["empty", folder(new Map())]
  ]));
  const snapshot = await readDirectoryHandleSnapshot(root);
  assert.equal(snapshot.entries.find((entry) => entry.path === "src/main.js").content, "const value = 2;");
  assert.deepEqual([...snapshot.entries.find((entry) => entry.path === "assets/logo.png").content], [0, 7, 255]);
  assert.equal(snapshot.entries.some((entry) => entry.path === "empty" && entry.kind === "folder"), true);
  assert.match(snapshot.fingerprints["src/main.js"], /^sha256:[a-f0-9]{64}$/);
  assert.match(snapshot.fingerprints["assets/logo.png"], /^sha256:[a-f0-9]{64}$/);
  assert.equal(Object.keys(snapshot.fingerprints).length, 2);
});

test("text decoder rejects invalid UTF-8 bytes", () => {
  assert.throws(() => decodeTextBytes(new Uint8Array([0xc3, 0x28]), "bad.txt"), /non-UTF-8/);
});

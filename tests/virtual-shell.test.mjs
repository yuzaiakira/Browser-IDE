import assert from "node:assert/strict";
import test from "node:test";
import { VirtualFileSystem } from "../src/workspace/virtual-file-system.js";
import { VirtualShell } from "../src/terminal/virtual-shell.js";

test("virtual shell navigates the workspace and reads text and binary files safely", () => {
  const fileSystem = new VirtualFileSystem([
    { path: "src/main.js", kind: "file", content: "console.log('hello')" },
    { path: "src/logo.png", kind: "file", content: new Uint8Array([0, 1, 2]) },
    { path: "empty", kind: "folder" }
  ]);
  const shell = new VirtualShell();
  assert.deepEqual(shell.execute("pwd", fileSystem).output[0], { text: "/", type: "output" });
  assert.equal(shell.execute("ls", fileSystem).output[0].text, "empty/  src/");
  assert.equal(shell.execute("cd src", fileSystem).cwd, "src");
  assert.equal(shell.execute("ls", fileSystem).output[0].text, "logo.png  main.js");
  assert.equal(shell.execute("cat main.js", fileSystem).output[0].text, "console.log('hello')");
  assert.match(shell.execute("cat logo.png", fileSystem).output[0].text, /binary file · 3 bytes/);
});

test("virtual shell creates, copies, moves, and removes only workspace paths", () => {
  const fileSystem = new VirtualFileSystem([{ path: "src/hello.txt", kind: "file", content: "hello" }]);
  const shell = new VirtualShell("src");
  assert.equal(shell.execute("mkdir child", fileSystem).changed, true);
  assert.equal(shell.execute("touch notes.txt", fileSystem).changed, true);
  assert.equal(shell.execute("cp notes.txt child", fileSystem).changed, true);
  assert.equal(fileSystem.get("src/child/notes.txt").content, "");
  assert.equal(shell.execute("mv hello.txt child/hello.txt", fileSystem).changed, true);
  assert.equal(fileSystem.has("src/hello.txt"), false);
  let confirmed = false;
  const cancelled = shell.execute("rm child/notes.txt", fileSystem, { confirmDelete: () => false });
  assert.match(cancelled.output[0].text, /cancelled/);
  assert.equal(fileSystem.has("src/child/notes.txt"), true);
  const removed = shell.execute("rm child/notes.txt", fileSystem, { confirmDelete: (path) => { confirmed = path === "src/child/notes.txt"; return confirmed; } });
  assert.equal(removed.changed, true);
  assert.equal(fileSystem.has("src/child/notes.txt"), false);
  assert.equal(confirmed, true);
});

test("virtual shell rejects traversal and unknown commands and provides run dispatch", () => {
  const fileSystem = new VirtualFileSystem([{ path: "src/main.js", kind: "file", content: "" }]);
  const shell = new VirtualShell();
  assert.equal(shell.execute("cd ../../../../", fileSystem).cwd, "");
  assert.equal(shell.execute("run src/main.js", fileSystem).runPath, "src/main.js");
  assert.match(shell.execute("sudo rm -rf /", fileSystem).output[0].text, /Unknown command/);
  assert.match(shell.execute("cat missing.js", fileSystem).output[0].text, /Not a file/);
  assert.equal(shell.execute("clear", fileSystem).clear, true);
});

import assert from "node:assert/strict";
import test from "node:test";
import { findSearchMatches, prepareWorkspaceReplacement, searchPattern, searchWorkspace } from "../src/search/workspace-search.js";

test("workspace search escapes regex input and supports case and word filters", () => {
  const content = "Hello hello. shell help.";
  assert.equal(findSearchMatches(content, "hello").length, 2);
  assert.equal(findSearchMatches(content, "hello", { caseSensitive: true }).length, 1);
  assert.equal(findSearchMatches(content, "hell", { wholeWord: true }).length, 0);
  assert.equal(findSearchMatches("a.b aXb", "a.b").length, 1);
  assert.equal(searchPattern(".").test("."), true);
});

test("workspace search reports line and source excerpt", () => {
  assert.deepEqual(findSearchMatches("one\ntwo target\nthree", "target"), [
    { index: 8, lineNumber: 2, line: "two target" }
  ]);
});

test("workspace search counts every occurrence and groups visible results by line", () => {
  const search = searchWorkspace([
    { path: "src/one.js", kind: "file", content: "cat cat\ncat\n" },
    { path: "src/two.js", kind: "file", content: "cat\nnone\n" },
    { path: "asset.bin", kind: "file", content: new Uint8Array([0, 255]) }
  ], "cat");
  assert.equal(search.matchCount, 4);
  assert.equal(search.fileCount, 2);
  assert.equal(search.truncated, false);
  assert.deepEqual(search.results.map(({ path, lineNumber, count }) => ({ path, lineNumber, count })), [
    { path: "src/one.js", lineNumber: 1, count: 2 },
    { path: "src/one.js", lineNumber: 2, count: 1 },
    { path: "src/two.js", lineNumber: 1, count: 1 }
  ]);
});

test("workspace search reports exact totals when displayed line results are capped", () => {
  const search = searchWorkspace([
    { path: "src/many.js", kind: "file", content: Array.from({ length: 205 }, (_, index) => `needle ${index}`).join("\n") }
  ], "needle", {}, 200);
  assert.equal(search.matchCount, 205);
  assert.equal(search.fileCount, 1);
  assert.equal(search.results.length, 200);
  assert.equal(search.truncated, true);
});

test("workspace replacement previews exact text changes and skips binary files", () => {
  const plan = prepareWorkspaceReplacement([
    { path: "src/one.js", kind: "file", content: "const value = 'cat';\ncat();\n" },
    { path: "assets/data.bin", kind: "file", content: new Uint8Array([0, 255, 0]) },
    { path: "src/two.js", kind: "file", content: "concatenate();\n" }
  ], "cat", "dog", { wholeWord: true });
  assert.equal(plan.matchCount, 2);
  assert.deepEqual(plan.files.map((file) => file.path), ["src/one.js"]);
  assert.equal(plan.files[0].before, "const value = 'cat';\ncat();\n");
  assert.equal(plan.files[0].after, "const value = 'dog';\ndog();\n");
});

test("workspace replacement preview enforces its undo snapshot bound", () => {
  const content = `needle${"x".repeat(5 * 1024 * 1024)}`;
  const plan = prepareWorkspaceReplacement([
    { path: "large.txt", kind: "file", content },
    { path: "another.txt", kind: "file", content }
  ], "needle", "replacement");
  assert.equal(plan.matchCount, 0);
  assert.match(plan.error, /10 MiB undo safety limit/);
});

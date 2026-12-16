import assert from "node:assert/strict";
import test from "node:test";
import { findSearchMatches, searchPattern } from "../src/search/workspace-search.js";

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

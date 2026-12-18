import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { createSourceMapMapper } from "../src/runtime/source-map.js";

test("TypeScript source maps resolve generated modern-syntax lines to original locations", () => {
  const source = [
    "const user: { name: string } | null = { name: 'Ada' };",
    "function greeting(value: { name: string } | null) {",
    "  const name = value?.name ?? 'guest';",
    "  return `Hello ${name}`;",
    "}",
    "console.log(greeting(user));"
  ].join("\n");
  const result = ts.transpileModule(source, {
    fileName: "src/greeting.ts",
    compilerOptions: {
      target: ts.ScriptTarget.ES5,
      module: ts.ModuleKind.CommonJS,
      sourceMap: true,
      inlineSources: true
    }
  });
  const map = createSourceMapMapper(result.sourceMapText);
  assert.match(result.outputText, /value === null \|\| value === void 0/);
  assert.equal(map(1, 1).line, 1);
  assert.equal(map(2, 1).line, 2);
  assert.equal(map(3, 1), null, "compiler helper lines without a source mapping are not assigned a false line");
  assert.equal(map(4, 5).line, 3);
  assert.equal(map(5, 5).line, 4);
  assert.equal(map(7, 1).line, 6);
});

test("source-map mapper rejects malformed source maps instead of guessing locations", () => {
  assert.throws(() => createSourceMapMapper("not json"), /invalid JSON/);
  assert.throws(() => createSourceMapMapper({ version: 3, mappings: "A" }), /valid version 3/);
  assert.throws(() => createSourceMapMapper({ version: 3, sources: [], mappings: "ABC" }), /malformed mapping/);
});

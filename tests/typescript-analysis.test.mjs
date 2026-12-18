import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { createTypeScriptAnalysisController, createTypeScriptWorkspaceAnalyzer } from "../src/editor/typescript-analysis.js";

const libraryRoot = path.resolve("node_modules/typescript/lib");

async function readDefaultLibraries() {
  const pending = [ts.getDefaultLibFileName({ target: ts.ScriptTarget.ES2022 })];
  const libraries = new Map();
  while (pending.length) {
    const name = pending.pop();
    if (libraries.has(name)) continue;
    const source = await readFile(path.join(libraryRoot, name), "utf8");
    libraries.set(name, source);
    for (const [, library] of source.matchAll(/<reference lib="([^"]+)"/g)) pending.push(`lib.${library}.d.ts`);
    for (const [, relative] of source.matchAll(/<reference path="([^"]+)"/g)) pending.push(relative);
  }
  return libraries;
}

test("TypeScript analysis reports real cross-file type errors with exact locations and clears fixed errors", async () => {
  const analyze = createTypeScriptWorkspaceAnalyzer(ts, await readDefaultLibraries());
  const files = [
    { path: "src/value.ts", kind: "file", content: "export const value: number = \"wrong\";\n" },
    { path: "src/main.ts", kind: "file", content: 'import { value } from "./value";\nconsole.log(value);\n' }
  ];
  const diagnostics = analyze(files);
  const mismatch = diagnostics.find((item) => item.path === "src/value.ts" && /not assignable to type 'number'/i.test(item.message));
  assert.ok(mismatch, JSON.stringify(diagnostics));
  assert.equal(mismatch.line, 1);
  assert.ok(mismatch.column > 1);
  assert.equal(mismatch.severity, "error");

  files[0].content = "export const value: number = 4;\n";
  assert.deepEqual(analyze(files), []);
});

test("TypeScript analysis catches a missing local import but treats unresolved npm packages as external any", async () => {
  const analyze = createTypeScriptWorkspaceAnalyzer(ts, await readDefaultLibraries());
  const diagnostics = analyze([
    { path: "src/main.ts", kind: "file", content: 'import external from "a-browser-package";\nimport { missing } from "./not-here";\nconsole.log(external, missing);' }
  ]);
  assert.equal(diagnostics.some((item) => /Cannot find module '\.\/not-here'/.test(item.message)), true, JSON.stringify(diagnostics));
  assert.equal(diagnostics.some((item) => /Cannot find module 'a-browser-package'/.test(item.message)), false, JSON.stringify(diagnostics));
});

test("JavaScript semantic diagnostics follow imported JSDoc types and report unused locals", async () => {
  const analyze = createTypeScriptWorkspaceAnalyzer(ts, await readDefaultLibraries());
  const diagnostics = analyze([
    { path: "src/math.js", kind: "file", content: "/** @param {number} value */\nexport function double(value) { return value * 2; }\n" },
    { path: "src/main.js", kind: "file", content: 'import { double } from "./math.js";\nconst result = double("3");\nconst unusedValue = 1;\nconsole.log(result);\n' }
  ]);
  const mismatch = diagnostics.find((item) => item.path === "src/main.js" && item.code === 2345);
  assert.ok(mismatch, JSON.stringify(diagnostics));
  assert.equal(mismatch.line, 2);
  assert.ok(mismatch.column > 1);
  const unused = diagnostics.find((item) => item.path === "src/main.js" && item.code === 6133);
  assert.ok(unused, JSON.stringify(diagnostics));
  assert.equal(unused.severity, "warning");
});

test("language-service navigation resolves definitions, references, symbols, and cross-file rename locations", async () => {
  const analyze = createTypeScriptWorkspaceAnalyzer(ts, await readDefaultLibraries());
  const files = [
    { path: "src/util.ts", kind: "file", content: "export function greet(name: string) { return name.toUpperCase(); }\n" },
    { path: "src/main.ts", kind: "file", content: 'import { greet } from "./util";\nconst message = greet("hi");\nconsole.log(message);\n' },
    { path: "src/View.tsx", kind: "file", content: 'import { greet } from "./util";\nexport const View = () => <h1>{greet("world")}</h1>;\n' },
    { path: "src/legacy.js", kind: "file", content: 'import { greet } from "./util";\nconsole.log(greet("legacy"));\n' }
  ];
  const definitionOffset = files[1].content.indexOf("greet(\"hi") + 1;
  const definitions = analyze.goToDefinition(files, "src/main.ts", definitionOffset);
  assert.equal(definitions[0].path, "src/util.ts");
  assert.equal(definitions[0].line, 1);

  const symbolOffset = files[0].content.indexOf("greet") + 1;
  const references = analyze.findReferences(files, "src/util.ts", symbolOffset);
  assert.ok(references.some((item) => item.path === "src/main.ts"));
  assert.ok(references.some((item) => item.path === "src/View.tsx"));
  assert.ok(references.some((item) => item.path === "src/legacy.js"));

  const rename = analyze.renameSymbol(files, "src/util.ts", symbolOffset);
  assert.equal(rename.canRename, true);
  assert.ok(rename.locations.some((item) => item.path === "src/main.ts"));
  assert.ok(rename.locations.some((item) => item.path === "src/View.tsx"));
  assert.ok(rename.locations.some((item) => item.path === "src/legacy.js"));

  assert.ok(analyze.documentSymbols(files, "src/util.ts").some((item) => item.name === "greet"));
  assert.ok(analyze.workspaceSymbols(files, "greet").some((item) => item.name === "greet" && item.path === "src/util.ts"));

  files[0].content = "export function salute(name: string) { return name.toUpperCase(); }\n";
  const updatedReferences = analyze.findReferences(files, "src/util.ts", files[0].content.indexOf("salute") + 1);
  assert.equal(updatedReferences.some((item) => item.path === "src/main.ts"), false, "stale references are not returned after workspace edits");
});

test("TypeScript worker controller ignores stale analysis results and disposes pending work", async () => {
  const workers = [];
  const applied = [];
  const controller = createTypeScriptAnalysisController({
    workerFactory: () => {
      const worker = { postMessage(message) { this.messages.push(message); }, messages: [], terminate() { this.terminated = true; } };
      workers.push(worker);
      return worker;
    },
    onDiagnostics: (result) => applied.push(result)
  });
  const first = controller.analyze([], { projectId: "old" });
  const second = controller.analyze([], { projectId: "current" });
  workers[0].onmessage({ data: { id: 1, type: "analyze", diagnostics: [{ message: "stale" }] } });
  workers[0].onmessage({ data: { id: 2, type: "analyze", diagnostics: [{ message: "current" }] } });
  assert.deepEqual(await first, [{ message: "stale" }]);
  assert.deepEqual(await second, [{ message: "current" }]);
  assert.deepEqual(applied.map((item) => item.context.projectId), ["current"]);

  const transpilation = controller.transpile("const answer: number = 42;", "src/main.ts");
  const transpileRequest = workers[0].messages.at(-1);
  assert.equal(transpileRequest.type, "transpile");
  workers[0].onmessage({ data: { id: transpileRequest.id, type: "transpile", result: "const answer = 42;" } });
  assert.equal(await transpilation, "const answer = 42;");

  const pending = controller.analyze([], { projectId: "current" });
  controller.dispose();
  await assert.rejects(pending, /stopped/);
  assert.equal(workers[0].terminated, true);
});

test("debug transpilation requests keep source maps and the original workspace path", async () => {
  const worker = { messages: [], postMessage(message) { this.messages.push(message); }, terminate() {} };
  const controller = createTypeScriptAnalysisController({ workerFactory: () => worker });
  const pending = controller.transpileForDebugging("const answer: number = 42;", "src/main.ts", { projectId: "debug-project" });
  const request = worker.messages[0];
  assert.equal(request.type, "debug-transpile");
  assert.equal(request.path, "src/main.ts");
  worker.onmessage({ data: { id: request.id, type: request.type, result: { javascript: "var answer = 42;", sourceMap: { version: 3 } } } });
  assert.deepEqual(await pending, { javascript: "var answer = 42;", sourceMap: { version: 3 } });
  controller.dispose();
});

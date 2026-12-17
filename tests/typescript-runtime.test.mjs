import assert from "node:assert/strict";
import test from "node:test";
import { createTypeScriptTranspiler } from "../src/runtime/typescript-transpiler.js";

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const fakeCompiler = {
  ScriptTarget: { ES2022: 99 },
  ModuleKind: { ESNext: 99 },
  JsxEmit: { ReactJSX: 4 },
  DiagnosticCategory: { Error: 1 },
  flattenDiagnosticMessageText: (message) => message,
  transpileModule: (code) => ({ outputText: `compiled:${code}`, diagnostics: [] })
};

test("TypeScript transpiles through the injected compiler and reports loading errors", async () => {
  let loads = 0;
  const transpile = createTypeScriptTranspiler(async () => { loads += 1; return fakeCompiler; });
  assert.equal(await transpile("const value: number = 42", "main.ts"), "compiled:const value: number = 42");
  await transpile("const value = 2", "next.ts");
  assert.equal(loads, 1);

  const failed = createTypeScriptTranspiler(async () => { throw new Error("Compiler network failure"); });
  await assert.rejects(failed("", "main.ts", { onLoading() {} }), /Compiler network failure/);
});

test("TypeScript cancellation after compiler loading prevents transpilation", async () => {
  const loading = deferred();
  let transpileCalls = 0;
  const compiler = { ...fakeCompiler, transpileModule: () => { transpileCalls += 1; return { outputText: "unexpected", diagnostics: [] }; } };
  const transpile = createTypeScriptTranspiler(() => loading.promise);
  let active = true;
  const resultPromise = transpile("const value = 1", "main.ts", { isActive: () => active });
  active = false;
  loading.resolve(compiler);
  assert.equal(await resultPromise, null);
  assert.equal(transpileCalls, 0);
});

test("TypeScript syntax diagnostics are returned as readable errors", async () => {
  const compiler = {
    ...fakeCompiler,
    transpileModule: () => ({ outputText: "", diagnostics: [{ category: 1, messageText: "Unexpected token" }] })
  };
  const transpile = createTypeScriptTranspiler(async () => compiler);
  await assert.rejects(transpile("???", "main.ts"), /TypeScript error: Unexpected token/);
});

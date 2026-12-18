import ts from "typescript";
import { createTypeScriptWorkspaceAnalyzer } from "./typescript-analysis.js";

const libraryCache = new Map();
let analyzerPromise;

function libraryUrl(fileName) {
  if (import.meta.env.DEV) return new URL(`/typescript-libs/${fileName}`, self.location.origin);
  return new URL(`../typescript-libs/${fileName}`, self.location.href);
}

async function loadLibraries() {
  if (analyzerPromise) return analyzerPromise;
  analyzerPromise = (async () => {
    const pending = new Set([ts.getDefaultLibFileName({ target: ts.ScriptTarget.ES2022 })]);
    while (pending.size) {
      const batch = [...pending].filter((fileName) => !libraryCache.has(fileName));
      pending.clear();
      const loaded = await Promise.all(batch.map(async (fileName) => {
        const response = await fetch(libraryUrl(fileName));
        if (!response.ok) throw new Error(`Could not load TypeScript standard library ${fileName} (${response.status}).`);
        return [fileName, await response.text()];
      }));
      for (const [fileName, source] of loaded) {
        libraryCache.set(fileName, source);
        for (const match of source.matchAll(/<reference lib="([^"]+)"/g)) pending.add(`lib.${match[1]}.d.ts`);
        for (const match of source.matchAll(/<reference path="([^"]+)"/g)) pending.add(match[1]);
      }
    }
    return createTypeScriptWorkspaceAnalyzer(ts, libraryCache);
  })();
  try { return await analyzerPromise; }
  catch (error) { analyzerPromise = null; libraryCache.clear(); throw error; }
}

self.onmessage = async ({ data }) => {
  const { id, type = "analyze", files } = data || {};
  try {
    if (type === "transpile") {
      const result = ts.transpileModule(String(data.code ?? ""), {
        fileName: String(data.path || "workspace.ts"),
        reportDiagnostics: true,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
          sourceMap: false
        }
      });
      const diagnostic = result.diagnostics?.find((item) => item.category === ts.DiagnosticCategory.Error);
      if (diagnostic) throw new Error(`TypeScript error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
      self.postMessage({ id, type, result: result.outputText });
      return;
    }
    if (type === "debug-transpile") {
      const result = ts.transpileModule(String(data.code ?? ""), {
        fileName: String(data.path || "workspace.js"),
        reportDiagnostics: true,
        compilerOptions: {
          allowJs: true,
          target: ts.ScriptTarget.ES5,
          module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.React,
          sourceMap: true,
          inlineSources: true
        }
      });
      const diagnostic = result.diagnostics?.find((item) => item.category === ts.DiagnosticCategory.Error);
      if (diagnostic) throw new Error(`Debugger compile error: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
      self.postMessage({
        id, type,
        result: { javascript: result.outputText, sourceMap: result.sourceMapText ? JSON.parse(result.sourceMapText) : null }
      });
      return;
    }
    const analyze = await loadLibraries();
    if (type === "language") {
      const action = analyze[data.action];
      if (typeof action !== "function" || ["updateWorkspace", "goToDefinition", "findReferences", "renameSymbol", "documentSymbols", "workspaceSymbols"].includes(data.action) === false) {
        throw new Error("Unsupported TypeScript language-service action.");
      }
      self.postMessage({ id, type, result: action(files, data.path, data.offsetOrQuery) });
      return;
    }
    self.postMessage({ id, type, diagnostics: analyze(files) });
  } catch (error) {
    self.postMessage({ id, type, error: error?.message || String(error) });
  }
};

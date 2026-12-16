export function createTypeScriptTranspiler(loadCompiler = () => import("typescript")) {
  let compilerPromise;
  return async function transpileTypeScript(code, path, { isActive = () => true, onLoading = () => {} } = {}) {
    if (!compilerPromise) {
      onLoading();
      compilerPromise = loadCompiler();
      compilerPromise.catch(() => { compilerPromise = null; });
    }
    const module = await compilerPromise;
    if (!isActive()) return null;
    const compiler = module.transpileModule ? module : module.default;
    if (!compiler?.transpileModule) throw new Error("The TypeScript compiler could not be loaded.");
    const result = compiler.transpileModule(code, {
      fileName: path,
      reportDiagnostics: true,
      compilerOptions: {
        target: compiler.ScriptTarget?.ES2022 || 7,
        module: compiler.ModuleKind?.ESNext || 99,
        jsx: compiler.JsxEmit?.ReactJSX || 4,
        sourceMap: false
      }
    });
    const diagnostic = result.diagnostics?.find((item) => item.category === compiler.DiagnosticCategory?.Error);
    if (diagnostic) {
      const message = compiler.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      throw new Error(`TypeScript error: ${message}`);
    }
    return result.outputText;
  };
}

export const transpileTypeScript = createTypeScriptTranspiler();

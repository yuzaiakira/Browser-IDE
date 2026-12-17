const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/i;
const TYPE_FILE = /\.tsx?$/i;

function workspaceFileName(path) {
  return `/workspace/${String(path).replaceAll("\\", "/").replace(/^\/+/, "")}`;
}

function workspacePath(fileName) {
  return String(fileName).replace(/^\/workspace\//, "");
}

function flattenMessage(ts, diagnostic) {
  return ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
}

export function createTypeScriptWorkspaceAnalyzer(ts, libraries = new Map()) {
  let sourceFiles = new Map();
  let versions = new Map();
  const libFiles = new Map([...libraries].map(([name, text]) => [`/typescript-libs/${name}`, text]));
  const options = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    strict: false,
    skipLibCheck: true,
    types: []
  };
  const canonical = (fileName) => String(fileName).replaceAll("\\", "/");
  const contents = (fileName) => {
    const name = canonical(fileName);
    return sourceFiles.get(name) ?? libFiles.get(name) ?? libFiles.get(`/typescript-libs/${name.split("/").at(-1)}`);
  };
  const host = {
    getCompilationSettings: () => options,
    getScriptFileNames: () => [...sourceFiles.keys(), ...libFiles.keys()],
    getScriptVersion: (fileName) => String(versions.get(canonical(fileName)) || 0),
    getScriptSnapshot(fileName) {
      const source = contents(fileName);
      return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
    },
    getCurrentDirectory: () => "/workspace",
    getDefaultLibFileName: () => "/typescript-libs/lib.es2022.full.d.ts",
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (fileName) => contents(fileName) !== undefined,
    readFile: contents,
    directoryExists(directory) {
      const prefix = `${canonical(directory).replace(/\/$/, "")}/`;
      return [...sourceFiles.keys(), ...libFiles.keys()].some((fileName) => fileName.startsWith(prefix));
    },
    getDirectories: () => [],
    realpath: canonical,
    resolveModuleNames(moduleNames, containingFile) {
      return moduleNames.map((moduleName) => ts.resolveModuleName(moduleName, containingFile, options, host).resolvedModule);
    }
  };
  const service = ts.createLanguageService(host, ts.createDocumentRegistry());

  return (files) => {
    const nextFiles = new Map();
    for (const file of files || []) {
      if (!file || file.kind === "folder" || typeof file.content !== "string" || !CODE_FILE.test(file.path || "")) continue;
      nextFiles.set(workspaceFileName(file.path), file.content);
    }
    const allNames = new Set([...sourceFiles.keys(), ...nextFiles.keys()]);
    for (const fileName of allNames) {
      if (sourceFiles.get(fileName) !== nextFiles.get(fileName)) versions.set(fileName, (versions.get(fileName) || 0) + 1);
    }
    sourceFiles = nextFiles;

    const results = [];
    for (const fileName of sourceFiles.keys()) {
      if (!TYPE_FILE.test(fileName)) continue;
      const diagnostics = service.getSyntacticDiagnostics(fileName).concat(service.getSemanticDiagnostics(fileName));
      for (const diagnostic of diagnostics) {
        const message = flattenMessage(ts, diagnostic);
        // Browser-resolved npm packages may not ship TypeScript declarations. Treat
        // unresolved bare package imports as `any`; keep local import errors visible.
        if (diagnostic.code === 2307 && /Cannot find module ['"](?:@[^/]+\/)?[^./][^'"]*['"]/.test(message)) continue;
        const start = diagnostic.start ?? 0;
        const startPosition = diagnostic.file?.getLineAndCharacterOfPosition(start) || { line: 0, character: 0 };
        const end = diagnostic.start == null ? start + 1 : start + (diagnostic.length || 1);
        const endPosition = diagnostic.file?.getLineAndCharacterOfPosition(end) || startPosition;
        const category = diagnostic.category === ts.DiagnosticCategory.Warning ? "warning" : "error";
        results.push({
          path: workspacePath(fileName),
          from: start,
          to: end,
          line: startPosition.line + 1,
          column: startPosition.character + 1,
          endLine: endPosition.line + 1,
          endColumn: endPosition.character + 1,
          severity: category,
          source: "typescript",
          code: diagnostic.code,
          message
        });
      }
    }
    return results;
  };
}

export function createTypeScriptAnalysisController({
  workerFactory = () => new Worker(new URL("./typescript-analysis.worker.js", import.meta.url), { type: "module" }),
  onDiagnostics = () => {},
  onError = () => {}
} = {}) {
  let worker = null;
  let sequence = 0;
  let latestRequest = 0;
  let disposed = false;
  let diagnosticsCallback = onDiagnostics;
  let errorCallback = onError;
  const pending = new Map();

  function rejectPending(error) {
    for (const [id, request] of pending) {
      pending.delete(id);
      request.reject(error);
    }
  }

  function ensureWorker() {
    if (worker) return worker;
    worker = workerFactory();
    worker.onmessage = ({ data }) => {
      const request = pending.get(data?.id);
      if (!request) return;
      pending.delete(data.id);
      if (data.error) {
        const error = new Error(data.error);
        request.reject(error);
        errorCallback(error, request.context);
      } else {
        const result = data.result ?? data.diagnostics ?? [];
        request.resolve(result);
        if (data.type === "analyze" && data.id === latestRequest) diagnosticsCallback({ diagnostics: result, context: request.context });
      }
    };
    worker.onerror = (event) => {
      const error = new Error(event.message || "TypeScript analysis worker failed.");
      const failedWorker = worker;
      worker = null;
      failedWorker?.terminate?.();
      rejectPending(error);
      errorCallback(error, null);
    };
    return worker;
  }

  function request(type, payload, context = null) {
    if (disposed) return Promise.reject(new Error("TypeScript analysis controller is disposed."));
    const id = ++sequence;
    if (type === "analyze") latestRequest = id;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, context });
      try { ensureWorker().postMessage({ id, type, ...payload }); }
      catch (error) { pending.delete(id); reject(error); errorCallback(error, context); }
    });
  }

  return {
    setCallbacks(callbacks = {}) {
      if (typeof callbacks.onDiagnostics === "function") diagnosticsCallback = callbacks.onDiagnostics;
      if (typeof callbacks.onError === "function") errorCallback = callbacks.onError;
    },
    analyze(files, context = null) {
      return request("analyze", { files }, context);
    },
    transpile(code, path, context = null) {
      return request("transpile", { code, path }, context);
    },
    dispose() {
      disposed = true;
      worker?.terminate?.();
      worker = null;
      rejectPending(new Error("TypeScript analysis was stopped."));
    }
  };
}

export const typeScriptWorkerController = createTypeScriptAnalysisController();

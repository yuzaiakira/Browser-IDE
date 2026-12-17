import { loadPyodide } from "pyodide";

const PYODIDE_BASE = import.meta.env.DEV
  ? new URL("/pyodide/", self.location.href).href
  : new URL("../pyodide/", self.location.href).href;
const MAX_OUTPUT_BYTES = 256 * 1024;
let pyodidePromise;

function loadPyodideRuntime() {
  if (!pyodidePromise) {
    pyodidePromise = loadPyodide({ indexURL: PYODIDE_BASE });
    pyodidePromise.catch(() => { pyodidePromise = null; });
  }
  return pyodidePromise;
}

function checkedPath(path) {
  const normalized = String(path || "").replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Unsafe workspace path: ${normalized}`);
  }
  return normalized;
}

function mkdirParents(FS, absolutePath) {
  const parts = absolutePath.split("/").slice(1, -1);
  let current = "";
  for (const part of parts) {
    current += `/${part}`;
    const existing = FS.analyzePath(current);
    if (existing.exists) {
      if (!FS.isDir(existing.object.mode)) throw new Error(`Workspace path is not a directory: ${current}`);
    } else FS.mkdir(current);
  }
}

function removeTree(FS, path) {
  let names;
  try { names = FS.readdir(path).filter((name) => name !== "." && name !== ".."); }
  catch { return; }
  for (const name of names) {
    const child = `${path}/${name}`;
    try {
      if (FS.isDir(FS.stat(child).mode)) removeTree(FS, child);
      else FS.unlink(child);
    } catch { /* Continue clearing the remaining workspace entries. */ }
  }
  try { if (path !== "/workspace") FS.rmdir(path); } catch { /* A later write will surface an unusable directory. */ }
}

function outputSender(runId) {
  const encoder = new TextEncoder();
  let sentBytes = 0;
  let truncated = false;
  return (type, value) => {
    if (truncated) return;
    const text = String(value ?? "");
    const remaining = MAX_OUTPUT_BYTES - sentBytes;
    if (remaining <= 0) {
      truncated = true;
      self.postMessage({ type, runId, text: "Output limit reached; remaining output was discarded." });
      return;
    }
    const bytes = encoder.encode(text);
    if (bytes.byteLength <= remaining) {
      sentBytes += bytes.byteLength;
      self.postMessage({ type, runId, text });
      return;
    }
    sentBytes = MAX_OUTPUT_BYTES;
    truncated = true;
    self.postMessage({ type, runId, text: new TextDecoder().decode(bytes.slice(0, remaining)) });
    self.postMessage({ type, runId, text: "Output limit reached; remaining output was discarded." });
  };
}

function prepareWorkspace(pyodide, files) {
  const FS = pyodide.FS;
  if (!FS.analyzePath("/workspace").exists) FS.mkdir("/workspace");
  else if (!FS.isDir(FS.stat("/workspace").mode)) throw new Error("Python workspace path is not a directory.");
  removeTree(FS, "/workspace");
  const searchPaths = new Set(["/workspace"]);
  for (const file of files) {
    const relative = checkedPath(file.path);
    const absolute = `/workspace/${relative}`;
    mkdirParents(FS, absolute);
    const content = typeof file.content === "string" ? file.content : new Uint8Array(file.content || []);
    FS.writeFile(absolute, content);
    const segments = relative.split("/");
    for (let count = 1; count < segments.length; count += 1) searchPaths.add(`/workspace/${segments.slice(0, count).join("/")}`);
  }
  return [...searchPaths];
}

self.onmessage = async ({ data }) => {
  if (data?.type !== "run") return;
  const { runId, entryPath, code, files = [], stdin = "" } = data;
  const send = outputSender(runId);
  try {
    self.postMessage({ type: "loading", runId, message: "Loading Python WebAssembly runtime…" });
    const pyodide = await loadPyodideRuntime();
    self.postMessage({ type: "loading", runId, message: "Preparing Python workspace…" });
    const searchPaths = prepareWorkspace(pyodide, files);
    const lines = String(stdin).replace(/\r\n/g, "\n").split("\n");
    let nextInput = 0;
    pyodide.setStdin({ stdin: () => (nextInput < lines.length ? lines[nextInput++] : undefined) });
    pyodide.setStdout({ batched: (text) => send("output", text) });
    pyodide.setStderr({ batched: (text) => send("error-output", text) });
    await pyodide.runPythonAsync(`import sys\nfor path in ${JSON.stringify(searchPaths)}:\n    if path not in sys.path:\n        sys.path.insert(0, path)\nfor name, module in list(sys.modules.items()):\n    if getattr(module, '__file__', None) and module.__file__.startswith('/workspace/'):\n        del sys.modules[name]`);

    const normalizedEntry = checkedPath(entryPath);
    const namespace = pyodide.toPy({ __name__: "__main__", __file__: `/workspace/${normalizedEntry}` });
    try {
      self.postMessage({ type: "loading", runId, message: `Running Python: ${normalizedEntry}` });
      const result = await pyodide.runPythonAsync(String(code), { globals: namespace, locals: namespace });
      if (result !== undefined && result !== null) {
        try { send("output", result.toString()); }
        finally { result.destroy?.(); }
      }
    } finally {
      namespace.destroy?.();
      removeTree(pyodide.FS, "/workspace");
    }
    self.postMessage({ type: "done", runId, exitCode: 0 });
  } catch (error) {
    self.postMessage({ type: "failure", runId, name: error?.name, message: error?.stack || error?.message || error?.toString?.() || String(error) });
  }
};

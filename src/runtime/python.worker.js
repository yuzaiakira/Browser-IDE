import { PYODIDE_VERSION } from "./python-version.js";

const PYODIDE_BASE = import.meta.env.DEV
  ? new URL("/pyodide/", self.location.href).href
  : new URL("../pyodide/", self.location.href).href;
const PYODIDE_MODULE = new URL("pyodide.mjs", PYODIDE_BASE).href;
const PYODIDE_PACKAGE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const MAX_OUTPUT_BYTES = 256 * 1024;
let pyodidePromise;
let packageIndexPromise;

function loadPyodideRuntime() {
  if (!pyodidePromise) {
    pyodidePromise = import(PYODIDE_MODULE).then(({ loadPyodide }) => loadPyodide({ indexURL: PYODIDE_BASE }));
    pyodidePromise.catch(() => { pyodidePromise = null; });
  }
  return pyodidePromise;
}

async function loadPackageIndex() {
  if (!packageIndexPromise) {
    packageIndexPromise = fetch(new URL("pyodide-lock.json", PYODIDE_BASE))
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not load the Pyodide package index (${response.status}).`);
        return response.json();
      })
      .then((lock) => Object.entries(lock.packages || {})
        .filter(([, packageInfo]) => packageInfo.package_type === "package" && !packageInfo.name?.endsWith("-tests"))
        .map(([name]) => name)
        .sort((left, right) => left.localeCompare(right)));
    packageIndexPromise.catch(() => { packageIndexPromise = null; });
  }
  return packageIndexPromise;
}

function checkedPackageRequirements(packages = []) {
  if (!Array.isArray(packages)) throw new Error("Python package requirements must be a list.");
  return packages.map((item) => {
    const source = item?.source;
    const name = String(item?.name || "").trim();
    if (source === "pyodide" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(name)) return { name, source };
    if (source === "micropip" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}(?:==[a-zA-Z0-9][a-zA-Z0-9.*+-]{0,40})?$/.test(name)) return { name, source };
    throw new Error(`Unsupported Python package requirement: ${name || "(empty)"}.`);
  });
}

async function installPythonPackages(pyodide, rawPackages, runId) {
  const packages = checkedPackageRequirements(rawPackages);
  const pyodidePackages = packages.filter((item) => item.source === "pyodide").map(({ name }) => name);
  const micropipPackages = packages.filter((item) => item.source === "micropip").map(({ name }) => name);
  if (pyodidePackages.length || micropipPackages.length) {
    // Pyodide 0.26.2 ignores packageCacheDir in browsers. Keep its core runtime
    // local for offline startup, then direct optional package wheels to the
    // matching pinned CDN. The lockfile itself remains the locally loaded copy.
    if (!pyodide._api?.config) throw new Error("This Pyodide version does not expose the package URL configuration required for optional packages.");
    pyodide._api.config.indexURL = PYODIDE_PACKAGE_BASE;
  }
  if (pyodidePackages.length) {
    const available = new Set(await loadPackageIndex());
    const unsupported = pyodidePackages.filter((name) => !available.has(name));
    if (unsupported.length) throw new Error(`Unsupported Pyodide package(s): ${unsupported.join(", ")}. Choose a name from the available package list.`);
    self.postMessage({ type: "loading", runId, message: `Loading Pyodide packages: ${pyodidePackages.join(", ")}…` });
    const packageErrors = [];
    await pyodide.loadPackage(pyodidePackages, {
      messageCallback: (message) => self.postMessage({ type: "loading", runId, message: String(message) }),
      errorCallback: (message) => {
        packageErrors.push(String(message));
        self.postMessage({ type: "loading", runId, message: `Package warning: ${String(message)}` });
      }
    });
    const missing = pyodidePackages.filter((name) => !Object.hasOwn(pyodide.loadedPackages, name));
    if (missing.length) throw new Error(`Could not load Pyodide package(s): ${missing.join(", ")}.${packageErrors.length ? ` ${packageErrors.slice(-2).join(" ")}` : " Check your network connection and try again."}`);
  }
  if (micropipPackages.length) {
    self.postMessage({ type: "loading", runId, message: `Installing pure Python wheels with micropip: ${micropipPackages.join(", ")}…` });
    const packageErrors = [];
    await pyodide.loadPackage("micropip", {
      messageCallback: (message) => self.postMessage({ type: "loading", runId, message: String(message) }),
      errorCallback: (message) => {
        packageErrors.push(String(message));
        self.postMessage({ type: "loading", runId, message: `Package warning: ${String(message)}` });
      }
    });
    if (!Object.hasOwn(pyodide.loadedPackages, "micropip")) {
      throw new Error(`Could not load the Pyodide micropip package.${packageErrors.length ? ` ${packageErrors.slice(-2).join(" ")}` : " Check your network connection and try again."}`);
    }
    await pyodide.runPythonAsync(`import micropip\nawait micropip.install(${JSON.stringify(micropipPackages)})`);
  }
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
  if (data?.type === "list-packages") {
    const { runId } = data;
    try {
      self.postMessage({ type: "loading", runId, message: "Reading supported Pyodide packages…" });
      self.postMessage({ type: "result", runId, value: await loadPackageIndex() });
    } catch (error) {
      self.postMessage({ type: "failure", runId, name: error?.name, message: error?.message || String(error) });
    }
    return;
  }
  if (!["run", "install-packages"].includes(data?.type)) return;
  const { type, runId, entryPath, code, files = [], stdin = "", packages = [] } = data;
  const send = outputSender(runId);
  try {
    self.postMessage({ type: "loading", runId, message: "Loading Python WebAssembly runtime…" });
    const pyodide = await loadPyodideRuntime();
    if (type === "install-packages") {
      await installPythonPackages(pyodide, packages, runId);
      self.postMessage({ type: "result", runId, value: true });
      return;
    }
    self.postMessage({ type: "loading", runId, message: "Preparing Python workspace…" });
    await installPythonPackages(pyodide, packages, runId);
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

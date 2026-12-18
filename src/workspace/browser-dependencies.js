export const BROWSER_MODULE_ORIGIN = "https://esm.sh";
const PACKAGE_NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i;
const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const NODE_BUILTINS = new Set([
  "assert", "assert/strict", "async_hooks", "buffer", "child_process", "cluster", "console", "constants", "crypto", "dgram", "diagnostics_channel", "dns", "dns/promises", "domain", "events", "fs", "fs/promises", "http", "http2", "https", "module", "net", "os", "path", "path/posix", "path/win32", "perf_hooks", "process", "punycode", "querystring", "readline", "readline/promises", "repl", "stream", "stream/consumers", "stream/promises", "stream/web", "string_decoder", "sys", "timers", "timers/promises", "tls", "trace_events", "tty", "url", "util", "util/types", "v8", "vm", "wasi", "worker_threads", "zlib", "inspector", "inspector/promises", "test", "test/reporters"
]);

export function exactPackageVersion(value) {
  const version = String(value || "").trim();
  return EXACT_VERSION.test(version) ? version : null;
}

export function nodeBuiltinName(specifier) {
  const value = String(specifier || "");
  if (value.startsWith("node:")) return value.slice(5).split("/").slice(0, 2).join("/");
  const root = value.startsWith("@") ? null : value.split("/").slice(0, 2).join("/");
  return root && NODE_BUILTINS.has(root) ? root : null;
}

export function readWorkspacePackage(entries) {
  const packageFile = entries.find((entry) => entry.kind === "file" && entry.path === "package.json");
  if (!packageFile) return { dependencies: {}, error: null };
  try {
    const parsed = JSON.parse(packageFile.content);
    const regular = parsed.dependencies ?? {};
    const development = parsed.devDependencies ?? {};
    if (!regular || Array.isArray(regular) || typeof regular !== "object" || !development || Array.isArray(development) || typeof development !== "object") {
      throw new Error("package dependencies must be objects");
    }
    const dependencies = { ...regular, ...development };
    return { dependencies, error: null };
  } catch (error) {
    return { dependencies: {}, error: `package.json could not be read: ${error.message}` };
  }
}

export function createBrowserImportMap(entries, existingImports = {}) {
  const { dependencies } = readWorkspacePackage(entries);
  const imports = {};
  const warnings = [];
  for (const [name, rawVersion] of Object.entries(dependencies)) {
    const version = exactPackageVersion(rawVersion);
    if (!PACKAGE_NAME.test(name) || !version) {
      warnings.push(`Browser package resolution needs a valid package name and pinned version for "${name}".`);
      continue;
    }
    const encodedName = name.split("/").map(encodeURIComponent).join("/");
    const base = `${BROWSER_MODULE_ORIGIN}/${encodedName}@${encodeURIComponent(version)}`;
    const suffix = name === "react-dom" ? "?external=react" : "";
    imports[name] = `${base}${suffix}`;
    imports[`${name}/`] = `${base}/`;
    if (name === "react-dom") imports["react-dom/client"] = `${base}/client?external=react`;
  }
  for (const [specifier, url] of Object.entries(existingImports || {})) imports[specifier] = url;
  return { imports, warnings };
}

export function packageNameFromSpecifier(specifier) {
  const value = String(specifier || "");
  if (!value || value.startsWith(".") || value.startsWith("/") || value.startsWith("#") || value.startsWith("node:")) return null;
  const parts = value.split("/");
  return value.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

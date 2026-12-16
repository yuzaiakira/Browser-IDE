export const BROWSER_MODULE_ORIGIN = "https://esm.sh";
const PACKAGE_NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i;
const PINNED_VERSION = /^[~^]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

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
    const version = String(rawVersion || "").match(PINNED_VERSION)?.[1];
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

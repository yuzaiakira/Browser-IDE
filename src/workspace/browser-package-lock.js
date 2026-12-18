import { BROWSER_MODULE_ORIGIN, exactPackageVersion } from "./browser-dependencies.js";

export const BROWSER_PACKAGE_LOCK_PATH = "browser-ide.lock.json";
export const BROWSER_PACKAGE_LOCK_SCHEMA = "browser-ide-browser-lock";
export const BROWSER_PACKAGE_LOCK_VERSION = 1;

const LOCAL_PACKAGE_VERSIONS = Object.freeze({ react: "18.3.1", "react-dom": "18.3.1", vue: "3.5.47", nanoid: "5.1.16" });
const MODULE_ORIGINS = new Set(["esm.sh", "cdn.esm.sh"]);
const INTEGRITY = /^sha256-[A-Za-z0-9+/]{43}=$/;

export function createBrowserPackageLock(dependencies, modules = []) {
  if (!isRecord(dependencies)) throw new Error("Browser dependency lock needs a valid dependency map.");
  const lockedDependencies = {};
  for (const [name, rawVersion] of Object.entries(dependencies).sort(([left], [right]) => left.localeCompare(right))) {
    const version = exactPackageVersion(rawVersion);
    if (!version) throw new Error(`Browser package "${name}" needs an exact version before it can be locked.`);
    const local = LOCAL_PACKAGE_VERSIONS[name] === version;
    lockedDependencies[name] = {
      version,
      source: local ? "bundled-local" : "esm.sh",
      resolved: local ? `browser-ide:local/${name}@${version}` : packageRootUrl(name, version)
    };
  }
  const seen = new Set();
  const lockedModules = modules.map(validateModule).sort((left, right) => left.requested.localeCompare(right.requested));
  for (const module of lockedModules) {
    if (seen.has(module.requested)) throw new Error(`Duplicate browser package module in lock: ${module.requested}`);
    seen.add(module.requested);
  }
  return {
    schema: BROWSER_PACKAGE_LOCK_SCHEMA,
    version: BROWSER_PACKAGE_LOCK_VERSION,
    resolver: { name: "esm.sh", mode: "bundle", target: "es2022" },
    dependencies: lockedDependencies,
    modules: lockedModules
  };
}

export function validateBrowserPackageLock(input, dependencies) {
  let value;
  try { value = typeof input === "string" ? JSON.parse(input) : input; }
  catch { throw new Error("browser-ide.lock.json is not valid JSON. Remove or repair it before building."); }
  if (!isRecord(value) || value.schema !== BROWSER_PACKAGE_LOCK_SCHEMA || value.version !== BROWSER_PACKAGE_LOCK_VERSION) {
    throw new Error(`browser-ide.lock.json must use ${BROWSER_PACKAGE_LOCK_SCHEMA} version ${BROWSER_PACKAGE_LOCK_VERSION}.`);
  }
  if (!isRecord(value.resolver) || value.resolver.name !== "esm.sh" || value.resolver.mode !== "bundle" || value.resolver.target !== "es2022") {
    throw new Error("browser-ide.lock.json uses an unsupported resolver configuration.");
  }
  const expected = createBrowserPackageLock(dependencies, []);
  if (!isRecord(value.dependencies) || JSON.stringify(sortRecord(value.dependencies)) !== JSON.stringify(expected.dependencies)) {
    throw new Error("browser-ide.lock.json does not match package.json. The lockfile was left unchanged; remove it only to resolve a new dependency set.");
  }
  if (!Array.isArray(value.modules)) throw new Error("browser-ide.lock.json has an invalid module list.");
  const modules = value.modules.map(validateModule);
  if (new Set(modules.map((item) => item.requested)).size !== modules.length) throw new Error("browser-ide.lock.json contains duplicate module requests.");
  return createBrowserPackageLock(dependencies, modules);
}

export async function sha256Integrity(source, cryptoObject = globalThis.crypto) {
  if (!cryptoObject?.subtle?.digest) throw new Error("Browser package integrity checks need Web Crypto in a secure browser context.");
  const digest = new Uint8Array(await cryptoObject.subtle.digest("SHA-256", new TextEncoder().encode(String(source))));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `sha256-${btoa(binary)}`;
}

function validateModule(value) {
  if (!isRecord(value) || typeof value.requested !== "string" || typeof value.resolved !== "string" || typeof value.integrity !== "string" || !INTEGRITY.test(value.integrity)) {
    throw new Error("browser-ide.lock.json contains an invalid module integrity record.");
  }
  const requested = new URL(value.requested);
  const resolved = new URL(value.resolved);
  if (requested.protocol !== "https:" || resolved.protocol !== "https:" || !MODULE_ORIGINS.has(requested.hostname) || !MODULE_ORIGINS.has(resolved.hostname)) {
    throw new Error("browser-ide.lock.json contains a module outside the supported trusted package origins.");
  }
  return { requested: requested.href, resolved: resolved.href, integrity: value.integrity };
}

function packageRootUrl(name, version) {
  const encoded = name.split("/").map(encodeURIComponent).join("/");
  return `${BROWSER_MODULE_ORIGIN}/${encoded}@${encodeURIComponent(version)}?bundle&target=es2022`;
}

function sortRecord(value) {
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

const PACKAGE_NAME = /^(?:@[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;
const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function validatePackageVersion(name, version) {
  const packageName = String(name || "").trim();
  const packageVersion = String(version || "").trim();
  if (packageName.length > 214 || !PACKAGE_NAME.test(packageName)) {
    throw new Error("Enter a valid npm package name, such as lodash or @scope/package.");
  }
  if (!EXACT_VERSION.test(packageVersion)) {
    throw new Error("Enter an exact package version such as 4.17.21. Version ranges and latest are not accepted.");
  }
  return { name: packageName, version: packageVersion };
}

export function updatePackageManifest(source, change) {
  const { name, version } = validatePackageVersion(change?.name, change?.version);
  let manifest;
  try { manifest = source ? JSON.parse(source) : { name: "browser-workspace", private: true }; }
  catch (error) { throw new Error(`package.json is invalid and was left unchanged: ${error.message}`, { cause: error }); }
  if (!manifest || Array.isArray(manifest) || typeof manifest !== "object") {
    throw new Error("package.json must contain a JSON object and was left unchanged.");
  }
  if (manifest.dependencies === undefined) manifest.dependencies = {};
  if (!manifest.dependencies || Array.isArray(manifest.dependencies) || typeof manifest.dependencies !== "object") {
    throw new Error("package.json dependencies must be an object and were left unchanged.");
  }
  manifest.dependencies[name] = version;
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function removePackageDependency(source, name) {
  const packageName = String(name || "");
  if (packageName.length > 214 || !PACKAGE_NAME.test(packageName)) throw new Error("Cannot remove an invalid package name.");
  let manifest;
  try { manifest = JSON.parse(source); }
  catch (error) { throw new Error(`package.json is invalid and was left unchanged: ${error.message}`, { cause: error }); }
  if (!manifest || Array.isArray(manifest) || typeof manifest !== "object") {
    throw new Error("package.json must contain an object and was left unchanged.");
  }
  const sections = [manifest.dependencies, manifest.devDependencies].filter((section) => section !== undefined);
  if (sections.some((section) => !section || Array.isArray(section) || typeof section !== "object")) {
    throw new Error("package.json dependency sections must be objects and were left unchanged.");
  }
  for (const section of sections) delete section[packageName];
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

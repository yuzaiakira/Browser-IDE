import assert from "node:assert/strict";
import test from "node:test";
import { removePackageDependency, updatePackageManifest, validatePackageVersion } from "../src/workspace/package-manager.js";

test("package manager validates scoped names and exact versions", () => {
  assert.deepEqual(validatePackageVersion("@scope/widget", "2.4.0"), { name: "@scope/widget", version: "2.4.0" });
  for (const [name, version] of [["UPPER", "1.0.0"], ["../escape", "1.0.0"], ["@scope/", "1.0.0"], ["lodash", "latest"], ["lodash", "^4.0.0"], ["lodash", "1.0"]]) {
    assert.throws(() => validatePackageVersion(name, version));
  }
});

test("package manager writes pinned dependencies while preserving other manifest fields", () => {
  const source = JSON.stringify({ name: "demo", scripts: { build: "vite build" }, dependencies: { react: "18.3.1" } });
  const updated = JSON.parse(updatePackageManifest(source, { name: "@scope/widget", version: "2.4.0" }));
  assert.equal(updated.name, "demo");
  assert.deepEqual(updated.scripts, { build: "vite build" });
  assert.deepEqual(updated.dependencies, { react: "18.3.1", "@scope/widget": "2.4.0" });
});

test("package manager creates a local manifest and refuses to overwrite malformed package files", () => {
  assert.deepEqual(JSON.parse(updatePackageManifest("", { name: "nanoid", version: "5.1.16" })), {
    name: "browser-workspace", private: true, dependencies: { nanoid: "5.1.16" }
  });
  assert.throws(() => updatePackageManifest("{broken", { name: "nanoid", version: "5.1.16" }), /left unchanged/);
  assert.throws(() => updatePackageManifest('{"dependencies":[]}', { name: "nanoid", version: "5.1.16" }), /must be an object/);
});

test("package manager removes only an existing direct dependency", () => {
  const source = '{"dependencies":{"react":"18.3.1","vue":"3.5.47"},"devDependencies":{"vite":"6.0.0"}}';
  const result = JSON.parse(removePackageDependency(source, "react"));
  assert.deepEqual(result.dependencies, { vue: "3.5.47" });
  assert.deepEqual(result.devDependencies, { vite: "6.0.0" });
  assert.deepEqual(JSON.parse(removePackageDependency("{}", "react")), {});
  assert.throws(() => removePackageDependency('{"devDependencies":[]}', "react"), /must be objects/);
});

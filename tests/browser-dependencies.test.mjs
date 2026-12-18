import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserImportMap, exactPackageVersion, nodeBuiltinName, packageNameFromSpecifier, readWorkspacePackage } from "../src/workspace/browser-dependencies.js";
import { createProjectTemplate } from "../src/workspace/project-templates.js";

test("package.json dependencies map to pinned browser ESM URLs", () => {
  const entries = createProjectTemplate("React Demo", "react");
  const { imports, warnings } = createBrowserImportMap(entries);
  assert.equal(warnings.length, 0);
  assert.equal(imports.react, "https://esm.sh/react@18.3.1");
  assert.equal(imports["react-dom/client"], "https://esm.sh/react-dom@18.3.1/client?external=react");
});

test("unsafe, ranged, or unpinned package references are not turned into remote URLs", () => {
  const entries = [{ path: "package.json", kind: "file", content: JSON.stringify({ dependencies: { "safe-package": "^1.2.3", "bad name": "1.0.0", "other": "latest" } }) }];
  const { imports, warnings } = createBrowserImportMap(entries);
  assert.equal(imports["safe-package"], undefined);
  assert.equal(imports["bad name"], undefined);
  assert.equal(imports.other, undefined);
  assert.equal(warnings.length, 3);
  assert.equal(packageNameFromSpecifier("@scope/pkg/subpath"), "@scope/pkg");
  assert.equal(packageNameFromSpecifier("node:fs"), null);
  assert.equal(exactPackageVersion("1.2.3"), "1.2.3");
  assert.equal(exactPackageVersion("^1.2.3"), null);
  assert.equal(nodeBuiltinName("node:fs/promises"), "fs/promises");
  assert.equal(nodeBuiltinName("path/posix"), "path/posix");
  assert.equal(nodeBuiltinName("dayjs"), null);
});

test("invalid package metadata is diagnosed without throwing", () => {
  assert.match(readWorkspacePackage([{ path: "package.json", kind: "file", content: "{" }]).error, /could not be read/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserImportMap, packageNameFromSpecifier, readWorkspacePackage } from "../src/workspace/browser-dependencies.js";
import { createProjectTemplate } from "../src/workspace/project-templates.js";

test("package.json dependencies map to pinned browser ESM URLs", () => {
  const entries = createProjectTemplate("React Demo", "react");
  const { imports, warnings } = createBrowserImportMap(entries);
  assert.equal(warnings.length, 0);
  assert.equal(imports.react, "https://esm.sh/react@18.3.1");
  assert.equal(imports["react-dom/client"], "https://esm.sh/react-dom@18.3.1/client?external=react");
});

test("unsafe or unpinned package references are not turned into remote URLs", () => {
  const entries = [{ path: "package.json", kind: "file", content: JSON.stringify({ dependencies: { "safe-package": "^1.2.3", "bad name": "1.0.0", "other": "latest" } }) }];
  const { imports, warnings } = createBrowserImportMap(entries);
  assert.equal(imports["safe-package"], "https://esm.sh/safe-package@1.2.3");
  assert.equal(imports["bad name"], undefined);
  assert.equal(imports.other, undefined);
  assert.equal(warnings.length, 2);
  assert.equal(packageNameFromSpecifier("@scope/pkg/subpath"), "@scope/pkg");
  assert.equal(packageNameFromSpecifier("node:fs"), null);
});

test("invalid package metadata is diagnosed without throwing", () => {
  assert.match(readWorkspacePackage([{ path: "package.json", kind: "file", content: "{" }]).error, /could not be read/);
});

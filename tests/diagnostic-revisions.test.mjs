import assert from "node:assert/strict";
import test from "node:test";
import { isDiagnosticRevisionCurrent, snapshotDiagnosticRevisions } from "../src/editor/diagnostic-revisions.js";

test("analysis snapshots supported source revisions at request time", () => {
  const entries = [
    { path: "src/main.ts", kind: "file", content: "const value: number = 1;" },
    { path: "src/view.jsx", kind: "file", content: "export const view = <main />;" },
    { path: "README.md", kind: "file", content: "docs" },
    { path: "assets/data.bin", kind: "file", content: new Uint8Array([0]) },
    { path: "src", kind: "folder" }
  ];
  const revisions = new Map([["project\u0000src/main.ts", 4], ["project\u0000src/view.jsx", 9]]);
  assert.deepEqual(snapshotDiagnosticRevisions(entries, "project", revisions), { "src/main.ts": 4, "src/view.jsx": 9 });
});

test("stale semantic results are rejected per file while unchanged files remain usable", () => {
  const context = { sourceRevisions: { "src/main.ts": 4, "src/other.js": 2 } };
  assert.equal(isDiagnosticRevisionCurrent(context, "src/main.ts", 4), true);
  assert.equal(isDiagnosticRevisionCurrent(context, "src/main.ts", 5), false);
  assert.equal(isDiagnosticRevisionCurrent(context, "src/other.js", 2), true);
  assert.equal(isDiagnosticRevisionCurrent({ projectId: "legacy" }, "src/main.ts", 100), true);
});

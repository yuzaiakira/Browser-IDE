import test from "node:test";
import assert from "node:assert/strict";
import { createDiagnosticsController } from "../src/editor/diagnostics-controller.js";

function element() {
  return {
    dataset: {}, children: [],
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  };
}

function harness() {
  const problems = element();
  const timers = new Map();
  const markerUpdates = [];
  const analysisCalls = [];
  let nextTimer = 0;
  const entries = [{ path: "src/main.ts", kind: "file", content: "const x: number = 'bad';" }];
  const state = { project: { id: "project-a" }, currentPath: "src/main.ts", editorView: {}, editorPath: "src/main.ts" };
  const analysis = {
    callbacks: null,
    setCallbacks(callbacks) { this.callbacks = callbacks; },
    analyze(files, context) { analysisCalls.push({ files, context }); return Promise.resolve([]); }
  };
  const controller = createDiagnosticsController({
    $: (selector) => selector === "#editor-problems" ? problems : null,
    state,
    documentObject: { createElement: () => element() },
    analysis,
    workspaceEntries: () => entries,
    isFile: (entry) => entry?.kind === "file",
    openFile() {},
    setProblemCount(count) { state.problemCount = count; },
    loadDiagnostics: async () => ({
      supportsDiagnostics: () => true,
      diagnoseSource: async (_path, source) => source.includes("=") ? [{ line: 1, column: 7, severity: "error", message: "syntax issue" }] : []
    }),
    updateEditorDiagnostics: async (_view, diagnostics) => markerUpdates.push(diagnostics),
    setTimer(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimer(id) { timers.delete(id); },
    requestFrame: (callback) => callback()
  });
  return { controller, state, problems, timers, markerUpdates, analysis, analysisCalls, entries };
}

async function flush(harnessState, delay) {
  const pending = [...harnessState.timers.entries()].find(([, timer]) => timer.delay === delay);
  assert.ok(pending, `expected a ${delay}ms timer`);
  harnessState.timers.delete(pending[0]);
  await pending[1].callback();
}

test("diagnostics controller renders current syntax errors and clears stale markers immediately on edit", async () => {
  const h = harness();
  h.controller.scheduleSourceDiagnostics("src/main.ts", h.entries[0].content);
  await flush(h, 300);
  assert.equal(h.problems.children.length, 1);
  assert.equal(h.state.problemCount, 1);
  assert.equal(h.problems.children[0].dataset.problemPath, "src/main.ts");
  assert.deepEqual(h.markerUpdates.at(-1), [{ line: 1, column: 7, severity: "error", message: "syntax issue" }]);

  h.controller.scheduleSourceDiagnostics("src/main.ts", "const value = 1;");
  assert.equal(h.problems.children.length, 0);
  assert.equal(h.state.problemCount, 0);
  assert.deepEqual(h.markerUpdates.at(-1), []);
});

test("diagnostics controller ignores stale cross-file analysis and schedules a revision snapshot", async () => {
  const h = harness();
  h.controller.scheduleSourceDiagnostics("src/main.ts", h.entries[0].content);
  await flush(h, 450);
  const request = h.analysisCalls[0];
  assert.equal(request.context.projectId, "project-a");
  assert.equal(request.context.sourceRevisions["src/main.ts"], 1);

  h.controller.scheduleSourceDiagnostics("src/main.ts", "const value = 2;");
  h.analysis.callbacks.onDiagnostics({
    context: request.context,
    diagnostics: [{ path: "src/main.ts", line: 1, column: 1, severity: "error", source: "typescript", message: "stale" }]
  });
  assert.deepEqual(h.controller.editorDiagnostics("project-a", "src/main.ts"), []);

  h.state.project = { id: "project-b" };
  h.analysis.callbacks.onDiagnostics({
    context: { projectId: "project-a", sourceRevisions: { "src/main.ts": 2 } },
    diagnostics: [{ path: "src/main.ts", line: 1, column: 1, severity: "error", source: "typescript", message: "old project" }]
  });
  assert.deepEqual(h.controller.editorDiagnostics("project-a", "src/main.ts"), []);
});

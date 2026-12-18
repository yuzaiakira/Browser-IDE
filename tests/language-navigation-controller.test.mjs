import assert from "node:assert/strict";
import test from "node:test";
import { createLanguageNavigationController } from "../src/editor/language-navigation-controller.js";

function harness({ actionResult, entries = null, prompt = () => "welcome" } = {}) {
  const files = new Map((entries || [
    { path: "src/a.ts", kind: "file", content: "export const greet = 1;\n" },
    { path: "src/b.ts", kind: "file", content: 'import { greet } from "./a";\nconsole.log(greet);\n' }
  ]).map((entry) => [entry.path, { ...entry }]));
  const calls = { actions: [], dispatches: [], updates: [], statuses: [], results: [], modals: 0, dirty: 0, saves: 0, analyses: 0, renders: 0, opened: [] };
  let currentPath = "src/a.ts";
  const view = {
    state: { selection: { main: { head: 12 } }, doc: { lines: 2, line: (number) => ({ from: number === 1 ? 0 : 20, to: number === 1 ? 19 : 32 }) } },
    dispatch: (transaction) => {
      calls.dispatches.push(transaction);
      if (transaction.changes) {
        const entry = files.get(currentPath);
        for (const change of [...transaction.changes].sort((a, b) => b.from - a.from)) {
          entry.content = `${entry.content.slice(0, change.from)}${change.insert}${entry.content.slice(change.to)}`;
        }
      }
    },
    focus: () => { calls.focused = true; }
  };
  const controller = createLanguageNavigationController({
    analyzer: { languageAction: async (...args) => { calls.actions.push(args); return actionResult(args[0]); } },
    syncEditor: () => { calls.synced = true; },
    workspaceEntries: () => [...files.values()],
    findEntry: (path) => files.get(path),
    getCurrentPath: () => currentPath,
    getEditorView: () => view,
    updateFile: (path, content) => { files.get(path).content = content; calls.updates.push(path); },
    markDirty: () => { calls.dirty += 1; },
    scheduleSave: () => { calls.saves += 1; },
    scheduleAnalysis: () => { calls.analyses += 1; },
    renderWorkspace: () => { calls.renders += 1; },
    showResults: (...args) => calls.results.push(args),
    setStatus: (...args) => calls.statuses.push(args),
    prompt,
    openFile: (path) => { calls.opened.push(path); currentPath = path; },
    closeModal: () => { calls.closed = true; },
    waitForEditor: async () => { calls.waited = true; },
    showModal: () => { calls.modals += 1; }
  });
  return { controller, calls, files, view };
}

test("language-navigation controller applies language-service rename edits across files and schedules persistence", async () => {
  const { controller, calls, files } = harness({
    actionResult: () => ({ canRename: true, displayName: "greet", locations: [
      { path: "src/a.ts", start: 13, length: 5 },
      { path: "src/b.ts", start: 9, length: 5 },
      { path: "src/b.ts", start: 41, length: 5 }
    ] })
  });
  await controller.run("renameSymbol");
  assert.equal(files.get("src/a.ts").content, "export const welcome = 1;\n");
  assert.equal(files.get("src/b.ts").content, 'import { welcome } from "./a";\nconsole.log(welcome);\n');
  assert.deepEqual(calls.dispatches[0].changes.map(({ from }) => from), [13]);
  assert.deepEqual(calls.updates, ["src/b.ts"]);
  assert.deepEqual([calls.dirty, calls.saves, calls.analyses, calls.renders], [1, 1, 1, 1]);
  assert.match(calls.statuses[0][0], /Renamed greet in 3 location/);
});

test("language-navigation controller refuses a stale rename target without partially editing other files", async () => {
  const { controller, calls, files } = harness({
    actionResult: () => ({ canRename: true, displayName: "greet", locations: [
      { path: "src/a.ts", start: 13, length: 5 },
      { path: "src/removed.ts", start: 0, length: 5 }
    ] })
  });
  const before = [...files.values()].map(({ content }) => content);
  await controller.run("renameSymbol");
  assert.deepEqual([...files.values()].map(({ content }) => content), before);
  assert.match(calls.statuses[0][0], /no longer in the workspace/);
  assert.equal(calls.dirty, 0);
  assert.equal(calls.updates.length, 0);
});

test("language-navigation controller navigates to result locations and opens symbol result panels", async () => {
  const { controller, calls } = harness({ actionResult: (action) => action === "documentSymbols" ? [{ path: "src/a.ts", line: 1, column: 14, name: "greet" }] : [] });
  await controller.openResultAt({ path: "src/b.ts", line: 2, column: 4 });
  assert.deepEqual(calls.opened, ["src/b.ts"]);
  assert.equal(calls.closed, true);
  assert.equal(calls.waited, true);
  assert.deepEqual(calls.dispatches[0], { selection: { anchor: 23 }, scrollIntoView: true });
  assert.equal(calls.focused, true);
  await controller.run("documentSymbols");
  assert.equal(calls.results[0][0], "Symbols · src/b.ts");
  assert.equal(calls.modals, 1);
});

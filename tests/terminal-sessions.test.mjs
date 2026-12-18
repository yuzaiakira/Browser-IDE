import assert from "node:assert/strict";
import test from "node:test";
import { createTerminalSessionStore, formatTerminalTranscript } from "../src/terminal/terminal-sessions.js";
import { createTerminalController } from "../src/terminal/terminal-controller.js";
import { VirtualFileSystem } from "../src/workspace/virtual-file-system.js";

function deterministicIds() {
  let next = 0;
  return () => `term-${++next}`;
}

test("terminal sessions migrate the legacy cwd and persist isolated cwd, commands, and output", () => {
  const store = createTerminalSessionStore({ legacyCwd: "src", idFactory: deterministicIds(), now: () => 10 });
  const first = store.active();
  assert.equal(first.cwd, "src");
  store.addCommand("ls");
  store.append({ text: "main.js", type: "output" });
  const second = store.create();
  assert.equal(second.cwd, "");
  store.addCommand("pwd");
  assert.equal(store.historyMove(-1), "pwd");
  assert.equal(store.historyMove(1), "");
  assert.equal(store.select(first.id), true);
  assert.equal(store.active().cwd, "src");
  assert.deepEqual(store.active().commandHistory, ["ls"]);
  assert.match(formatTerminalTranscript(store.active()), /\$ ls\nmain\.js/);
  const restored = createTerminalSessionStore({ initial: store.snapshot(), idFactory: deterministicIds() });
  assert.equal(restored.activeId, first.id);
  assert.equal(restored.active().log[0].text, "/src $ ls");
});

test("session state is bounded and closes without leaving the shell without a session", () => {
  const store = createTerminalSessionStore({ idFactory: deterministicIds(), maxSessions: 2, maxCommands: 2, maxLogEntries: 2 });
  const first = store.active();
  store.addCommand("one");
  store.addCommand("two");
  store.addCommand("three");
  store.append({ text: "a" });
  store.append({ text: "b" });
  store.append({ text: "c" });
  assert.deepEqual(first.commandHistory, ["two", "three"]);
  assert.deepEqual(first.log.map((entry) => entry.text), ["b", "c"]);
  const second = store.create();
  assert.ok(second);
  assert.equal(store.create(), null);
  assert.equal(store.close(second.id), true);
  assert.equal(store.sessions.length, 1);
  assert.equal(store.close(first.id), true);
  assert.equal(store.sessions.length, 1);
  assert.notEqual(store.activeId, first.id);
});

test("corrupted and unsafe saved state recovers without accepting unsafe paths", () => {
  const store = createTerminalSessionStore({
    initial: { version: 1, activeId: "missing", sessions: [{ id: "bad", name: "bad", cwd: "../../host", commandHistory: [3, "ok"], log: [{ type: "html", text: "bad" }] }] },
    idFactory: deterministicIds()
  });
  assert.equal(store.recoveredCorruptState, false);
  assert.equal(store.active().cwd, "");
  assert.deepEqual(store.active().commandHistory, ["ok"]);
  assert.deepEqual(store.active().log, []);
  const damaged = createTerminalSessionStore({ initial: { version: 1, sessions: "invalid", terminalCwd: "src" }, idFactory: deterministicIds() });
  assert.equal(damaged.recoveredCorruptState, true);
  assert.equal(damaged.active().cwd, "src");
});

test("terminal cwd validation rejects traversal and transcript formatting strips only the prompt", () => {
  const store = createTerminalSessionStore({ idFactory: deterministicIds() });
  const session = store.active();
  store.setCwd("../../outside");
  assert.equal(session.cwd, "");
  store.append({ text: "safe $ text", type: "output" });
  assert.equal(formatTerminalTranscript(session), "safe $ text");
});

test("terminal controller renders, runs VFS commands, switches sessions, copies, exports, and persists state", async () => {
  class Element {
    constructor() { this.children = []; this.dataset = {}; this.value = ""; this.textContent = ""; this.scrollHeight = 0; this.scrollTop = 0; }
    replaceChildren(...children) { this.children = children; }
    append(child) { this.children.push(child); }
    setAttribute(name, value) { this[name] = value; }
    focus() {}
    get childElementCount() { return this.children.length; }
  }
  const elements = new Map(["#terminal-session-tabs", "#terminal-search", "#terminal-history", "#terminal-prompt", "#terminal-input"].map((selector) => [selector, new Element()]));
  const project = { id: "project-a", workspaceState: {} };
  const state = { project, fileSystem: new VirtualFileSystem([{ path: "src/main.js", kind: "file", content: "" }]) };
  let saved = 0;
  let copied = "";
  let exported = null;
  const statuses = [];
  const controller = createTerminalController({
    $: (selector) => elements.get(selector),
    state,
    documentObject: { createElement: () => new Element() },
    navigatorObject: { clipboard: { writeText: async (text) => { copied = text; } } },
    scheduleWorkspaceStateSave: () => { saved += 1; },
    setStatus: (...args) => statuses.push(args),
    downloadBlob: (blob, name) => { exported = { blob, name }; },
    syncProjectEntries: () => {}, renderWorkspace: () => {}, setDirty: () => {}, scheduleSave: () => {},
    openFile: () => {}, showOutputTab: () => {}, runActiveFile: () => {}
  });

  controller.render();
  const firstId = controller.snapshot().activeId;
  elements.get("#terminal-input").value = "cd src";
  controller.submit();
  elements.get("#terminal-input").value = "ls";
  controller.submit();
  assert.equal(elements.get("#terminal-prompt").textContent, "/src $");
  assert.match(elements.get("#terminal-history").children.map((line) => line.textContent).join("\n"), /main\.js/);
  controller.newSession();
  elements.get("#terminal-input").value = "pwd";
  controller.submit();
  assert.equal(controller.snapshot().sessions.length, 2);
  assert.equal(elements.get("#terminal-prompt").textContent, "/ $");
  elements.get("#terminal-search").value = "pwd";
  controller.search();
  assert.ok(elements.get("#terminal-history").children.every((line) => /pwd/.test(line.textContent)));
  controller.selectSession({ target: { closest: () => ({ dataset: { sessionId: firstId } }) } });
  assert.equal(elements.get("#terminal-prompt").textContent, "/src $");
  await controller.copyOutput();
  assert.match(copied, /main\.js/);
  controller.exportOutput();
  assert.equal(exported.name, "terminal-1.txt");
  assert.ok(exported.blob instanceof Blob);
  assert.ok(saved >= 4);
  assert.equal(project.workspaceState.terminalCwd, "src");
  assert.equal(project.workspaceState.terminalSessions.version, 1);
  assert.deepEqual(statuses.at(-1), ["Terminal output copied.", "success"]);
  const execution = controller.beginExecution("src/main.js", 7);
  controller.newSession();
  const isolatedId = controller.snapshot().activeId;
  execution.append("output from run 7", "output");
  execution.finish(0, 12);
  assert.equal(controller.snapshot().sessions.find((session) => session.id === isolatedId).log.some((item) => item.text.includes("run 7")), false, "execution output stays attached to its original session after switching");
  controller.selectSession({ target: { closest: () => ({ dataset: { sessionId: firstId } }) } });
  assert.match(elements.get("#terminal-history").children.map((line) => line.textContent).join("\n"), /output from run 7/);
  assert.match(elements.get("#terminal-history").children.map((line) => line.textContent).join("\n"), /Process exited with code 0/);
  controller.closeSession();
  assert.equal(controller.snapshot().sessions.length, 2);
});

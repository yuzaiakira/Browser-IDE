import assert from "node:assert/strict";
import test from "node:test";
import { createDebuggerController } from "../src/runtime/debugger-controller.js";

function fixture({ compile = async () => ({ javascript: "compiled", sourceMap: { version: 3 } }) } = {}) {
  const elements = new Map();
  const makeElement = () => ({
    textContent: "", hidden: false, disabled: false, children: [], classList: { toggle() {} },
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); }
  });
  const $ = (selector) => {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  };
  const entries = new Map([["src/main.ts", { path: "src/main.ts", kind: "file", content: "const answer: number = 42;" }]]);
  const state = {
    project: { id: "debug-project", workspaceState: { breakpoints: { "src/main.ts": [1] } } },
    currentPath: "src/main.ts",
    editorView: {
      getBreakpointLines: () => [2],
      state: { doc: { lines: 5, line: (number) => ({ from: number * 10 }) } },
      dispatch(value) { this.lastDispatch = value; }
    }
  };
  const events = [];
  const runtime = {
    active: false,
    start(options) { this.active = true; this.options = options; events.push(["start", options]); },
    command(action) { events.push(["command", action]); return true; },
    stop() { this.active = false; events.push(["stop"]); return true; }
  };
  const controller = createDebuggerController({
    $, documentObject: { createElement: () => makeElement() }, state, debugRuntime: runtime,
    typeScriptAnalysis: { transpileForDebugging: compile },
    findEntry: (path) => entries.get(path) || null, isFile: (entry) => entry?.kind === "file",
    extension: () => "ts", syncEditorToFile() {}, appendConsole: (...args) => events.push(["console", ...args]),
    showDebugTab: () => events.push(["show"]), setRuntimeLabel: (value) => events.push(["label", value]),
    setStatus: (...args) => events.push(["status", ...args])
  });
  return { $, state, entries, runtime, events, controller };
}

test("debugger controller transpiles the selected TypeScript file, forwards source maps, and renders real pause state", async () => {
  const { $, state, runtime, events, controller } = fixture({
    compile: async (source, path, context) => {
      assert.equal(source, "const answer: number = 42;");
      assert.deepEqual([path, context.projectId], ["src/main.ts", "debug-project"]);
      return { javascript: "compiled source", sourceMap: { version: 3, mappings: "AAAA" } };
    }
  });
  await controller.start();
  assert.equal(runtime.options.source, "compiled source");
  assert.deepEqual(runtime.options.sourceMap, { version: 3, mappings: "AAAA" });
  assert.deepEqual(runtime.options.breakpoints, [2]);
  runtime.options.onEvent({ type: "started" });
  runtime.options.onEvent({
    type: "paused", path: "src/main.ts", line: 2, column: 3, reason: "breakpoint",
    callStack: [{ name: "calculate", path: "src/main.ts", line: 2 }], variables: { answer: 42 }
  });
  assert.match($("#debug-location").textContent, /src\/main\.ts:2:3/);
  assert.deepEqual($("#debug-call-stack").children.map((item) => item.textContent), ["calculate (src/main.ts:2)"]);
  assert.deepEqual($("#debug-variables").children.map((item) => item.textContent), ["answer", "42"]);
  assert.deepEqual(state.editorView.lastDispatch, { selection: { anchor: 20 }, scrollIntoView: true });
  assert.equal($("[data-action='debug-resume']").disabled, false);
  runtime.options.onEvent({ type: "exception", line: 3, message: "fixture error" });
  assert.match($("#debug-location").textContent, /Exception at src\/main\.ts:3: fixture error/);
  assert.ok(events.some(([kind, message]) => kind === "console" && message.includes("fixture error")));
  runtime.options.onEvent({ type: "done", exitCode: 0, steps: 4 });
  assert.deepEqual(events.slice(-2).map(([kind, value]) => [kind, value]), [["label", "Debug complete"], ["status", "Debugging complete"]]);
  assert.equal($("[data-action='debug-stop']").disabled, true);
});

test("debugger controller cancels stale asynchronous compiler preparation before starting a worker", async () => {
  let resolveCompile;
  const { runtime, events, controller } = fixture({ compile: () => new Promise((resolve) => { resolveCompile = resolve; }) });
  const preparation = controller.start();
  assert.equal(controller.preparing, true);
  await controller.start();
  assert.equal(controller.preparing, false);
  resolveCompile({ javascript: "stale", sourceMap: null });
  await preparation;
  assert.equal(runtime.options, undefined);
  assert.ok(events.some(([kind, value]) => kind === "label" && value === "Debugger canceled"));
});

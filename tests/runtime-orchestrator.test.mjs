import test from "node:test";
import assert from "node:assert/strict";
import { createRuntimeOrchestrator } from "../src/runtime/runtime-orchestrator.js";
import { RuntimeRunController } from "../src/runtime/run-controller.js";

function harness({ path = "index.html", content = "<h1>demo</h1>", buildCode = 0, pendingBuild = false, stdin = "", javascriptExitCode = 0, javascriptRunner, projectState, pythonRunner = async () => 0 } = {}) {
  const entry = { path, kind: "file", content };
  const state = { currentPath: path, project: { workspaceState: projectState }, settings: { runtimeLanguage: "auto", runtimeEndpoint: "http://localhost/executor" } };
  const values = new Map([
    ["#stdin-input", { value: stdin }],
    ["#runtime-language", { value: "auto" }],
    ["#runtime-version", { value: "" }],
    ["#preview-empty", { hidden: false }],
    ["#preview-frame", {}]
  ]);
  const events = [];
  const sessionOutput = [];
  let time = 10;
  const runtimeRuns = new RuntimeRunController(() => time++);
  const orchestrator = createRuntimeOrchestrator({
    state,
    runtimeRuns,
    $: (selector) => values.get(selector) || { value: "" },
    $$: () => [],
    findEntry: () => entry,
    workspaceEntries: () => [entry],
    syncEditorToFile: () => events.push("sync"),
    previewBuildEntry: () => null,
    buildPreview: () => pendingBuild ? new Promise(() => {}) : Promise.resolve(buildCode),
    runJavaScriptInSandbox: async (request) => { events.push(["javascript", request]); return javascriptRunner ? javascriptRunner(request) : javascriptExitCode; },
    runPythonInWorker: async (request) => { events.push(["python", request]); return pythonRunner(request); },
    isFile: (value) => value?.kind === "file",
    appendConsole: (message, type) => events.push(["output", message, type]),
    clearConsole: () => events.push("clear"),
    setRuntimeLabel: (value) => events.push(["label", value]),
    setStatus: (value, type) => events.push(["status", value, type]),
    showOutputTab: () => events.push("output-tab"),
    updateRunControls: (running) => events.push(["controls", running]),
    beginExecution: (entryPath, runId) => {
      events.push(["execution-session", entryPath, runId]);
      return { append: (text, type) => sessionOutput.push({ text, type }), finish: (code, elapsed) => sessionOutput.push({ text: `Process exited with code ${code} · ${elapsed} ms.`, type: code === 0 ? "success" : "error" }) };
    },
    windowObject: { confirm: () => false },
    performanceObject: { now: () => time++ }
  });
  return { orchestrator, runtimeRuns, events, values, sessionOutput };
}

test("runtime orchestration syncs the editor, builds web files, and reports completion", async () => {
  const { orchestrator, runtimeRuns, events } = harness();
  await orchestrator.runActiveFile();
  assert.equal(runtimeRuns.active, null);
  assert.ok(events.includes("sync"));
  assert.ok(events.includes("clear"));
  assert.ok(events.some((event) => Array.isArray(event) && event[0] === "output" && event[1] === "Preview updated."));
  assert.ok(events.some((event) => Array.isArray(event) && event[0] === "status" && event[1] === "Run completed"));
});

test("runtime orchestration preserves failure exit codes and can stop an active process", async () => {
  const failed = harness({ buildCode: 1 });
  await failed.orchestrator.runActiveFile();
  assert.ok(failed.events.some((event) => Array.isArray(event) && event[0] === "label" && event[1] === "Exit 1"));
  assert.ok(failed.events.some((event) => Array.isArray(event) && event[0] === "status" && event[1] === "Run failed"));

  const running = harness({ pendingBuild: true });
  running.orchestrator.runActiveFile();
  assert.ok(running.runtimeRuns.active, "active work remains stoppable until its runtime returns");
  running.orchestrator.stopActiveRun();
  assert.equal(running.runtimeRuns.active, null);
  assert.ok(running.events.includes("output-tab"));
  assert.ok(running.events.some((event) => Array.isArray(event) && event[0] === "label" && event[1] === "Stopped"));
});

test("JavaScript execution receives normalized program input from the terminal input control", async () => {
  const { orchestrator, events } = harness({ path: "src/main.js", content: "console.log(readLine())", stdin: "first line" + String.fromCharCode(13, 10) + "second line" });
  await orchestrator.runActiveFile();
  const execution = events.find((event) => Array.isArray(event) && event[0] === "javascript")?.[1];
  assert.equal(execution.stdin, "first line\nsecond line");
  assert.equal(events.at(-1)[1], "Run completed");
});

test("JavaScript execution accepts stdin while running and records output in its session", async () => {
  let resolveExecution;
  let input = null;
  const { orchestrator, runtimeRuns, values, sessionOutput } = harness({
    path: "src/main.js",
    content: "const name = await readLine(); console.log(name);",
    javascriptRunner: async ({ run }) => {
      run.sendInput = (value) => { input = value; return true; };
      return new Promise((resolve) => { resolveExecution = resolve; });
    }
  });
  const execution = orchestrator.runActiveFile();
  await Promise.resolve();
  assert.ok(runtimeRuns.active);
  assert.equal(orchestrator.sendInput("Ada"), true);
  assert.equal(input, "Ada");
  assert.equal(values.get("#stdin-input").value, "");
  assert.ok(sessionOutput.some((item) => item.text === "stdin> Ada"));
  resolveExecution(0);
  await execution;
  assert.ok(sessionOutput.some((item) => item.text.startsWith("Process exited with code 0")));
});

test("execution session output includes build and runtime errors without mixing other runs", async () => {
  const { orchestrator, sessionOutput } = harness({ path: "src/main.js", content: "console.log('hello')", javascriptExitCode: 1 });
  await orchestrator.runActiveFile();
  assert.ok(sessionOutput.some((item) => item.text.startsWith("Process exited with code 1")));
});

test("Python execution restores the package manifest and workspace files in a recreated worker", async () => {
  const packages = [{ name: "more-itertools==10.5.0", source: "micropip" }];
  const entry = { path: "src/main.py", kind: "file", content: "import more_itertools" };
  const { orchestrator, events } = harness({
    path: entry.path,
    content: entry.content,
    stdin: "program input",
    projectState: { pythonPackages: packages },
    pythonRunner: async ({ files }) => { assert.deepEqual(files.map(({ path }) => path), ["src/main.py"]); return 0; }
  });
  await orchestrator.runActiveFile();
  const request = events.find((event) => Array.isArray(event) && event[0] === "python")?.[1];
  assert.deepEqual(request.packages, packages);
  assert.deepEqual(request.files, [{ path: "src/main.py", content: entry.content }]);
  assert.equal(request.stdin, "program input");
  assert.ok(events.some((event) => Array.isArray(event) && event[0] === "status" && event[1] === "Run completed"));
});

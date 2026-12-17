import assert from "node:assert/strict";
import test from "node:test";
import { PythonWorkerRuntime } from "../src/runtime/python-runtime.js";

class FakeWorker {
  messages = [];
  terminated = false;
  postMessage(message) { this.messages.push(message); }
  terminate() { this.terminated = true; }
  emit(data) { this.onmessage?.({ data }); }
}

test("Python worker returns output and a truthful process code", async () => {
  const worker = new FakeWorker();
  const runtime = new PythonWorkerRuntime({ createWorker: () => worker });
  const output = [];
  const loading = [];
  const process = { cancel: null };
  const result = runtime.run({
    entryPath: "src/main.py", code: "print(helper.answer())", files: [{ path: "src/helper.py", content: "answer = lambda: 42" }],
    stdin: "input\n", run: process, onOutput: (text, type) => output.push([text, type]), onLoading: (text) => loading.push(text)
  });
  const request = worker.messages[0];
  assert.equal(request.entryPath, "src/main.py");
  assert.deepEqual(request.files, [{ path: "src/helper.py", content: "answer = lambda: 42" }]);
  assert.equal(request.stdin, "input\n");
  assert.deepEqual(request.packages, []);
  worker.emit({ type: "loading", runId: request.runId, message: "Loading Pyodide" });
  worker.emit({ type: "output", runId: request.runId, text: "42\n" });
  worker.emit({ type: "error-output", runId: request.runId, text: "warning\n" });
  worker.emit({ type: "done", runId: request.runId, exitCode: 0 });
  assert.equal(await result, 0);
  assert.deepEqual(loading, ["Loading Pyodide"]);
  assert.deepEqual(output, [["42\n", "output"], ["warning\n", "error"]]);
  assert.equal(process.cancel, null);
  assert.equal(worker.terminated, false, "successful worker remains warm for the next run");
});

test("Python package listing and installation expose loading progress", async () => {
  const worker = new FakeWorker();
  const runtime = new PythonWorkerRuntime({ createWorker: () => worker });
  const listingProgress = [];
  const listing = runtime.listPackages({ onLoading: (message) => listingProgress.push(message) });
  const listingRequest = worker.messages[0];
  assert.equal(listingRequest.type, "list-packages");
  worker.emit({ type: "loading", runId: listingRequest.runId, message: "Reading package index" });
  worker.emit({ type: "result", runId: listingRequest.runId, value: ["packaging", "micropip"] });
  assert.deepEqual(await listing, ["packaging", "micropip"]);
  assert.deepEqual(listingProgress, ["Reading package index"]);

  const packageProgress = [];
  const packages = [{ name: "packaging", source: "pyodide" }];
  const installation = runtime.installPackages(packages, { onLoading: (message) => packageProgress.push(message) });
  const installRequest = worker.messages[1];
  assert.equal(installRequest.type, "install-packages");
  assert.deepEqual(installRequest.packages, packages);
  worker.emit({ type: "loading", runId: installRequest.runId, message: "Loading packaging" });
  worker.emit({ type: "result", runId: installRequest.runId, value: true });
  assert.equal(await installation, true);
  assert.deepEqual(packageProgress, ["Loading packaging"]);
});

test("Python package installation cancellation terminates the worker", async () => {
  const workers = [];
  const runtime = new PythonWorkerRuntime({ createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; } });
  const controller = new AbortController();
  const install = runtime.installPackages([{ name: "packaging==24.2", source: "micropip" }], { signal: controller.signal });
  controller.abort();
  await assert.rejects(install, { name: "AbortError" });
  assert.equal(workers[0].terminated, true, "terminating package install must discard the busy worker");

  const rerun = runtime.run({ entryPath: "main.py", code: "print('ready')", packages: [{ name: "packaging==24.2", source: "micropip" }] });
  assert.equal(workers.length, 2);
  assert.deepEqual(workers[1].messages[0].packages, [{ name: "packaging==24.2", source: "micropip" }], "the workspace package manifest is sent to a recreated worker");
  workers[1].emit({ type: "done", runId: workers[1].messages[0].runId, exitCode: 0 });
  assert.equal(await rerun, 0);
});

test("Python package install errors discard a partially modified runtime", async () => {
  const workers = [];
  const runtime = new PythonWorkerRuntime({ createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; } });
  const installation = runtime.installPackages([{ name: "not-a-wheel", source: "micropip" }]);
  const request = workers[0].messages[0];
  workers[0].emit({ type: "failure", runId: request.runId, message: "No compatible wheel found" });
  await assert.rejects(installation, /No compatible wheel found/);
  assert.equal(workers[0].terminated, true);
  const run = runtime.run({ entryPath: "main.py", code: "print(2)" });
  assert.equal(workers.length, 2);
  workers[1].emit({ type: "done", runId: workers[1].messages[0].runId, exitCode: 0 });
  assert.equal(await run, 0);
});

test("cancel terminates a busy Python worker and next run creates a fresh worker", async () => {
  const workers = [];
  const runtime = new PythonWorkerRuntime({ createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; } });
  const run = { cancel: null };
  const first = runtime.run({ entryPath: "main.py", code: "while True: pass", run });
  const firstRequest = workers[0].messages[0];
  run.cancel();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(workers[0].terminated, true, "terminating the worker stops CPU-bound Python execution");

  const second = runtime.run({ entryPath: "main.py", code: "print('ready')" });
  assert.equal(workers.length, 2);
  workers[0].emit({ type: "output", runId: firstRequest.runId, text: "stale" });
  const secondRequest = workers[1].messages[0];
  workers[1].emit({ type: "done", runId: secondRequest.runId, exitCode: 0 });
  assert.equal(await second, 0);
});

test("Python timeout terminates its worker and reports a timeout error", async () => {
  const worker = new FakeWorker();
  const runtime = new PythonWorkerRuntime({ createWorker: () => worker, timeoutMs: 10 });
  await assert.rejects(runtime.run({ entryPath: "main.py", code: "while True: pass" }), { name: "TimeoutError" });
  assert.equal(worker.terminated, true);
  assert.equal(runtime.active, false);
});

test("Python worker errors reject the run and discard the failed worker", async () => {
  const worker = new FakeWorker();
  const runtime = new PythonWorkerRuntime({ createWorker: () => worker });
  const process = runtime.run({ entryPath: "main.py", code: "print(1)" });
  worker.onerror({ message: "Pyodide failed", preventDefault() {} });
  await assert.rejects(process, /Pyodide failed/);
  assert.equal(worker.terminated, true);
  assert.equal(runtime.active, false);
});

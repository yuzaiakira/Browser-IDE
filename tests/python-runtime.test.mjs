import assert from "node:assert/strict";
import test from "node:test";
import { runPythonLocally } from "../src/runtime/python-runtime.js";

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("Python cancellation suppresses stale output and serializes a later run", async () => {
  const started = deferred();
  const finishFirst = deferred();
  const calls = [];
  const output = [];
  let stdout = () => {};
  const runtime = {
    setStdin() {},
    setStdout(callbacks) { stdout = callbacks.batched; },
    setStderr() {},
    async runPythonAsync(code) {
      calls.push(code);
      if (code === "first") {
        started.resolve();
        await finishFirst.promise;
      }
      stdout(code);
    }
  };
  let firstActive = true;
  const options = { getStdin: () => "", onLoading() {}, loadRuntime: async () => runtime };
  const first = runPythonLocally("first", { ...options, isActive: () => firstActive, onOutput: (text) => output.push(text) });
  await started.promise;
  firstActive = false;
  const second = runPythonLocally("second", { ...options, isActive: () => true, onOutput: (text) => output.push(text) });

  await Promise.resolve();
  assert.deepEqual(calls, ["first"]);
  finishFirst.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ["first", "second"]);
  assert.deepEqual(output, ["second"]);
});

test("Python run canceled while loading never starts in Pyodide", async () => {
  let executed = false;
  await runPythonLocally("print('stale')", {
    getStdin: () => "",
    isActive: () => false,
    onOutput() {},
    loadRuntime: async () => ({ runPythonAsync: async () => { executed = true; } })
  });
  assert.equal(executed, false);
});

test("Python runtime load errors propagate to the run controller", async () => {
  await assert.rejects(runPythonLocally("print(1)", {
    getStdin: () => "",
    isActive: () => true,
    onOutput() {},
    loadRuntime: async () => { throw new Error("Python runtime unavailable"); }
  }), /Python runtime unavailable/);
});

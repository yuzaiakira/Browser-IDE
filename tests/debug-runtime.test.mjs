import test from "node:test";
import assert from "node:assert/strict";
import { DebugRuntime } from "../src/runtime/debug-runtime.js";

class FakeWorker {
  terminated = false;
  postMessage(message) { this.lastMessage = message; }
  terminate() { this.terminated = true; }
  emit(data) { this.onmessage?.({ data }); }
}

test("debug runtime ignores stale messages and disposes completed workers", () => {
  const worker = new FakeWorker();
  const events = [];
  const runtime = new DebugRuntime({ createWorker: () => worker });
  const runId = runtime.start({ source: "var x=1;", path: "main.js", onEvent: (event) => events.push(event) });
  assert.equal(worker.lastMessage.runId, runId);
  worker.emit({ type: "paused", runId: runId - 1, line: 8 });
  assert.equal(events.length, 0);
  worker.emit({ type: "paused", runId, line: 1 });
  assert.equal(events[0].line, 1);
  assert.equal(runtime.command("stepOver"), true);
  assert.equal(worker.lastMessage.action, "stepOver");
  worker.emit({ type: "done", runId, exitCode: 0 });
  assert.equal(runtime.active, false);
  assert.equal(worker.terminated, true);
});

test("stopping debugging terminates the worker immediately and reports cancellation", () => {
  const worker = new FakeWorker();
  const events = [];
  const runtime = new DebugRuntime({ createWorker: () => worker });
  runtime.start({ source: "while (true) {}", path: "loop.js", onEvent: (event) => events.push(event) });
  assert.equal(runtime.stop(), true);
  assert.equal(runtime.stop(), false);
  assert.equal(worker.terminated, true);
  assert.equal(events.at(-1).stopped, true);
});

import assert from "node:assert/strict";
import test from "node:test";
import { RuntimeRunController } from "../src/runtime/run-controller.js";

test("run controller gives unique ids and reports a run as active until completion", () => {
  let time = 10;
  const controller = new RuntimeRunController(() => time++);
  const first = controller.start({ path: "src/main.js" });
  assert.equal(first.id, 1);
  assert.equal(first.startedAt, 10);
  assert.equal(controller.active, first);
  assert.equal(controller.isActive(first), true);
  assert.equal(controller.finish(first), true);
  assert.equal(controller.isActive(first), false);
  const second = controller.start({ path: "src/other.js" });
  assert.equal(second.id, 2);
  assert.equal(controller.finish(first), false);
});

test("cancel aborts in-flight requests and invokes runtime cleanup exactly once", () => {
  const controller = new RuntimeRunController(() => 1);
  const run = controller.start({ path: "src/main.js" });
  let cleanupCount = 0;
  run.cancel = () => { cleanupCount += 1; };
  const abortEvents = [];
  run.controller.signal.addEventListener("abort", () => abortEvents.push("aborted"));
  assert.equal(controller.cancel(run), run);
  assert.equal(run.controller.signal.aborted, true);
  assert.deepEqual(abortEvents, ["aborted"]);
  assert.equal(cleanupCount, 1);
  assert.equal(controller.cancel(run), null);
  assert.equal(cleanupCount, 1);
  assert.equal(controller.finish(run), false);
});

test("controller rejects overlapping processes until the active process is stopped", () => {
  const controller = new RuntimeRunController(() => 1);
  const first = controller.start({ path: "main.js" });
  assert.throws(() => controller.start({ path: "other.js" }), /already active/);
  controller.cancel(first);
  assert.equal(controller.start({ path: "other.js" }).id, 2);
});

import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";

const messages = [];
globalThis.self = { postMessage: (message) => messages.push(message) };
await import("../src/runtime/debugger.worker.js");

const source = [
  "export interface Person { name: string }",
  "export const person: Person = { name: 'Ada' };",
  "export function greet(value: Person | null) {",
  "  const who = value?.name ?? 'guest';",
  "  return `Hello ${who}`;",
  "}",
  "const message = greet(person);",
  "console.log(message);"
].join("\n");

function compile(code, fileName) {
  const result = ts.transpileModule(code, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      allowJs: true,
      target: ts.ScriptTarget.ES5,
      module: ts.ModuleKind.CommonJS,
      sourceMap: true,
      inlineSources: true
    }
  });
  return { javascript: result.outputText, sourceMap: JSON.parse(result.sourceMapText) };
}

async function waitForMessage(type, startAt = messages.length, timeoutMs = 1000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const match = messages.slice(startAt).find((message) => message.type === type);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`Timed out waiting for debugger ${type}: ${JSON.stringify(messages.slice(startAt))}`);
}

test("worker debugger maps modern TypeScript breakpoints, frames, variables, and output", async () => {
  const code = compile(source, "src/debug-modern.ts");
  const startAt = messages.length;
  self.onmessage({ data: { type: "start", runId: 31, path: "src/debug-modern.ts", source: code.javascript, sourceMap: code.sourceMap, breakpoints: [4] } });
  const entryPause = await waitForMessage("paused", startAt);
  assert.equal(entryPause.line, 3, "the interpreter's first executable mapped statement is the function declaration");

  let mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 31, action: "resume" } });
  const breakpoint = await waitForMessage("paused", mark);
  assert.equal(breakpoint.line, 4, "generated worker code maps the breakpoint to original TypeScript line 4");
  assert.equal(breakpoint.reason, "breakpoint");
  assert.ok(breakpoint.callStack.some((frame) => frame.name === "greet" && frame.line === 3));
  assert.deepEqual(breakpoint.variables.value, { name: "Ada" });

  mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 31, action: "stepOver" } });
  const next = await waitForMessage("paused", mark);
  assert.equal(next.line, 5, "step over advances to the next original source line");
  assert.equal(next.variables.who, "Ada");

  mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 31, action: "resume" } });
  const done = await waitForMessage("done", mark);
  assert.equal(done.exitCode, 0);
  assert.ok(messages.slice(mark).some((message) => message.type === "output" && message.text === "Hello Ada"));
});

test("worker debugger maps TypeScript exceptions and handles an explicit stop", async () => {
  const code = compile("const message: string = 'failure';\nthrow new Error(message);", "src/failure.ts");
  let startAt = messages.length;
  self.onmessage({ data: { type: "start", runId: 32, path: "src/failure.ts", source: code.javascript, sourceMap: code.sourceMap, breakpoints: [] } });
  await waitForMessage("paused", startAt);
  let mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 32, action: "resume" } });
  const exception = await waitForMessage("exception", mark);
  assert.equal(exception.line, 2);
  assert.match(exception.message, /failure/);
  await waitForMessage("done", mark);

  startAt = messages.length;
  const loop = compile("while (true) { }", "src/loop.ts");
  self.onmessage({ data: { type: "start", runId: 33, path: "src/loop.ts", source: loop.javascript, sourceMap: loop.sourceMap, breakpoints: [] } });
  await waitForMessage("paused", startAt);
  mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 33, action: "stop" } });
  assert.equal((await waitForMessage("done", mark)).stopped, true);
});

test("worker debugger downlevels modern JavaScript and maps pauses to the original JavaScript file", async () => {
  const modernJavaScript = [
    'const account = { name: "Ada" };',
    "function greet(name) {",
    "  const label = account?.name ?? name;",
    "  return `Hello ${label}`;",
    "}",
    'console.log(greet("guest"));'
  ].join("\n");
  const code = compile(modernJavaScript, "src/modern.js");
  const startAt = messages.length;
  self.onmessage({ data: { type: "start", runId: 34, path: "src/modern.js", source: code.javascript, sourceMap: code.sourceMap, breakpoints: [3] } });
  const entryPause = await waitForMessage("paused", startAt);
  assert.equal(entryPause.path, "src/modern.js");
  let mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 34, action: "resume" } });
  const breakpoint = await waitForMessage("paused", mark);
  assert.equal(breakpoint.line, 3, "optional chaining and nullish coalescing compile back to the original JavaScript line");
  assert.ok(breakpoint.callStack.some((frame) => frame.name === "greet" && frame.line === 2));
  mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 34, action: "stepOver" } });
  const next = await waitForMessage("paused", mark);
  assert.equal(next.line, 4);
  assert.equal(next.variables.label, "Ada");
  mark = messages.length;
  self.onmessage({ data: { type: "command", runId: 34, action: "resume" } });
  assert.equal((await waitForMessage("done", mark)).exitCode, 0);
  assert.ok(messages.slice(mark).some((message) => message.type === "output" && message.text === "Hello Ada"));
});

import Interpreter from "js-interpreter";
import { createSourceMapMapper } from "./source-map.js";

const STATEMENTS = new Set([
  "VariableDeclaration", "FunctionDeclaration", "ExpressionStatement", "ReturnStatement", "ThrowStatement",
  "IfStatement", "SwitchStatement", "ForStatement", "ForInStatement", "WhileStatement", "DoWhileStatement",
  "TryStatement", "BreakStatement", "ContinueStatement", "DebuggerStatement"
]);
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_STEPS = 1_000_000;
const MAX_RUNTIME_MS = 15_000;
const BATCH_SIZE = 200;
let runId = null;
let interpreter = null;
let filePath = "";
let breakpoints = new Set();
let declaredNames = new Set();
let functionNames = new WeakMap();
let mode = "entry";
let paused = false;
let pauseRequested = false;
let resumeState = null;
let resumeDepth = 0;
let pausedLine = 0;
let startedAt = 0;
let pausedAt = 0;
let steps = 0;
let lastBreakpointState = null;
let mapGeneratedPosition = (line, column) => ({ line, column });
let lastExecutionLocation = null;
let lastCallStack = [];

self.onmessage = ({ data }) => {
  if (data?.type === "start") start(data);
  else if (data?.type === "command" && data.runId === runId) command(data.action);
};

function send(type, extra = {}) {
  self.postMessage({ type, runId, path: filePath, ...extra });
}

function start(data) {
  runId = data.runId;
  filePath = data.path;
  try { mapGeneratedPosition = data.sourceMap ? createSourceMapMapper(data.sourceMap) : (line, column) => ({ line, column }); }
  catch (error) {
    send("exception", { message: error.message || String(error), line: null });
    send("done", { exitCode: 1 });
    return;
  }
  const source = String(data.source || "");
  if (new TextEncoder().encode(source).byteLength > MAX_SOURCE_BYTES) {
    send("exception", { message: "Debugger source is limited to 2 MiB." });
    send("done", { exitCode: 1 });
    return;
  }
  breakpoints = new Set((Array.isArray(data.breakpoints) ? data.breakpoints : []).filter((line) => Number.isInteger(line) && line > 0));
  startedAt = Date.now();
  pausedAt = 0;
  steps = 0;
  mode = "entry";
  paused = false;
  pauseRequested = false;
  resumeState = null;
  lastBreakpointState = null;
  lastExecutionLocation = null;
  lastCallStack = [];
  try {
    interpreter = new Interpreter(source, installConsole);
    declaredNames = collectDeclaredNames(interpreter.ast);
    functionNames = collectFunctionNames(interpreter.ast);
    send("started", { supportedSyntax: "TypeScript-downlevelled single-file JavaScript/TypeScript" });
    tick();
  } catch (error) {
    const mapped = mapGeneratedPosition(Number(error.loc?.line) || 0, Number(error.loc?.column) + 1 || 1);
    send("exception", { message: error.message || String(error), line: mapped?.line || Number(error.loc?.line) || null });
    send("done", { exitCode: 1 });
  }
}

function installConsole(instance, globalObject) {
  // TypeScript's CommonJS downlevel output writes exports and uses
  // Object.defineProperty for its __esModule marker. Keep these objects
  // inside the interpreter; never expose the browser worker's globals.
  const exportsObject = instance.nativeToPseudo({});
  const moduleObject = instance.nativeToPseudo({});
  instance.setProperty(moduleObject, "exports", exportsObject);
  instance.setProperty(globalObject, "exports", exportsObject);
  instance.setProperty(globalObject, "module", moduleObject);
  instance.setProperty(globalObject, "require", instance.createNativeFunction(() => {
    throw new Error("The debugger does not load project or npm modules. Debug a single self-contained file.");
  }));

  const consoleObject = instance.nativeToPseudo({});
  for (const method of ["log", "info", "warn", "error"]) {
    const native = instance.createNativeFunction((...values) => {
      const text = values.map((value) => printable(instance, value)).join(" ");
      send("output", { level: method === "warn" ? "warning" : method, text });
      return undefined;
    });
    instance.setProperty(consoleObject, method, native);
  }
  instance.setProperty(globalObject, "console", consoleObject);
}

function command(action) {
  if (!interpreter) return;
  if (action === "stop") {
    send("done", { exitCode: 1, stopped: true });
    close();
    return;
  }
  if (action === "pause") {
    pauseRequested = true;
    return;
  }
  if (!paused || !["resume", "stepOver", "stepInto", "stepOut"].includes(action)) return;
  resumeState = interpreter.stateStack.at(-1);
  resumeDepth = interpreter.stateStack.length;
  if (pausedAt) startedAt += Date.now() - pausedAt;
  pausedAt = 0;
  paused = false;
  pauseRequested = false;
  mode = action === "resume" ? "continue" : action;
  send("running", { action });
  setTimeout(tick, 0);
}

function tick() {
  if (!interpreter || paused) return;
  try {
    for (let count = 0; count < BATCH_SIZE; count++) {
      if (Date.now() - startedAt > MAX_RUNTIME_MS) throw new Error(`Debug execution exceeded ${MAX_RUNTIME_MS / 1000} seconds.`);
      if (steps >= MAX_STEPS) throw new Error(`Debug execution exceeded ${MAX_STEPS.toLocaleString()} interpreter steps.`);
      const state = interpreter.stateStack.at(-1);
      const node = state?.node;
      const generatedLine = Number(node?.loc?.start?.line) || 0;
      const location = mapGeneratedPosition(generatedLine, Number(node?.loc?.start?.column) + 1 || 1);
      if (location) lastExecutionLocation = location;
      if (state && STATEMENTS.has(node?.type)) lastCallStack = callStack(state);
      if (state && location && STATEMENTS.has(node?.type) && location.line > 0 && shouldPause(state, location.line)) {
        pause(state, location.line, location.column);
        return;
      }
      const advanced = interpreter.step();
      if (!advanced) {
        const value = printable(interpreter, interpreter.value);
        send("done", { exitCode: 0, value, steps });
        close();
        return;
      }
      steps++;
    }
    setTimeout(tick, 0);
  } catch (error) {
    const state = interpreter?.stateStack.at(-1);
    const mapped = mapGeneratedPosition(Number(state?.node?.loc?.start?.line) || 0, Number(state?.node?.loc?.start?.column) + 1 || 1);
    send("exception", {
      message: error.message || String(error),
      line: lastExecutionLocation?.line || mapped?.line || null,
      stack: lastCallStack.length ? lastCallStack : callStack(state)
    });
    send("done", { exitCode: 1, steps });
    close();
  }
}

function shouldPause(state, line) {
  if (pauseRequested) return true;
  if (state === resumeState) return false;
  if (mode === "entry") return true;
  if (breakpoints.has(line) && state !== lastBreakpointState) return true;
  if (mode === "stepInto") return true;
  if (mode === "stepOver" && interpreter.stateStack.length <= resumeDepth) return true;
  if (mode === "stepOut" && interpreter.stateStack.length < resumeDepth) return true;
  return false;
}

function pause(state, line, column) {
  paused = true;
  pausedAt = Date.now();
  mode = "paused";
  pauseRequested = false;
  resumeState = state;
  pausedLine = line;
  lastBreakpointState = breakpoints.has(line) ? state : null;
  send("paused", {
    line,
    column,
    reason: breakpoints.has(line) ? "breakpoint" : "step",
    callStack: callStack(state),
    variables: variables(state),
    steps
  });
}

function variables(state) {
  const values = {};
  let scope = state?.scope;
  let level = 0;
  while (scope && level < 20) {
    const properties = scope.object?.properties || {};
    for (const name of declaredNames) {
      if (!Object.hasOwn(properties, name) || Object.hasOwn(values, name)) continue;
      values[name] = printable(interpreter, properties[name]);
    }
    scope = scope.parentScope;
    level++;
  }
  return values;
}

function callStack(state) {
  const topGeneratedLine = Number(state?.node?.loc?.start?.line) || pausedLine || 1;
  const topGeneratedColumn = Number(state?.node?.loc?.start?.column) + 1 || 1;
  const topLocation = displayLocation(topGeneratedLine, topGeneratedColumn);
  const frames = [{ name: "<script>", path: filePath, line: topLocation.line, column: topLocation.column }];
  const seen = new Set();
  for (const frameState of interpreter?.stateStack || []) {
    const node = frameState.node;
    const name = functionNames.get(node);
    if (!name || seen.has(frameState.scope)) continue;
    seen.add(frameState.scope);
    const mapped = displayLocation(Number(node.loc?.start?.line) || 1, Number(node.loc?.start?.column) + 1 || 1);
    frames.push({ name, path: filePath, line: mapped.line, column: mapped.column });
  }
  return frames.slice(-32).reverse();
}

function displayLocation(line, column) {
  return mapGeneratedPosition(line, column) || lastExecutionLocation || { line: Math.max(1, line), column: Math.max(1, column) };
}

function collectDeclaredNames(ast) {
  const names = new Set();
  walk(ast, (node) => {
    if (node.type === "VariableDeclarator" && node.id?.type === "Identifier") names.add(node.id.name);
    if (node.type === "FunctionDeclaration" && node.id?.name) names.add(node.id.name);
    if (node.type === "FunctionExpression" && node.id?.name) names.add(node.id.name);
    if (/Function/.test(node.type)) for (const parameter of node.params || []) if (parameter.type === "Identifier") names.add(parameter.name);
  });
  return names;
}

function collectFunctionNames(ast) {
  const names = new WeakMap();
  walk(ast, (node) => {
    if (node.type === "FunctionDeclaration" && node.body?.type === "BlockStatement") names.set(node.body, node.id?.name || "<anonymous>");
  });
  return names;
}

function walk(root, visit) {
  const visited = new WeakSet();
  const visitNode = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const item of value) visitNode(item); return; }
    // js-interpreter annotates Acorn nodes with internal caches such as
    // variableCache_. Those caches can refer back into the AST, so only walk
    // actual syntax nodes and keep a visited set to avoid cycles.
    if (typeof value.type !== "string" || visited.has(value)) return;
    visited.add(value);
    visit(value);
    for (const [key, child] of Object.entries(value)) {
      if (key !== "loc" && !key.endsWith("_")) visitNode(child);
    }
  };
  visitNode(root);
}

function printable(instance, value, depth = 0, seen = new Set()) {
  if (value === undefined) return "undefined";
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 3) return "…";
  if (value && typeof value === "object" && value.properties) {
    if (value.class === "Function") return "[Function]";
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const props = value.properties;
    if (value.class === "Array") {
      const length = Math.min(Number(props.length) || 0, 20);
      return Array.from({ length }, (_, index) => printable(instance, props[index], depth + 1, seen));
    }
    const result = {};
    for (const key of Object.keys(props).slice(0, 20)) {
      if (key === "__proto__" || key === "constructor") continue;
      result[key] = printable(instance, props[key], depth + 1, seen);
    }
    return result;
  }
  try {
    const native = instance.pseudoToNative(value);
    return typeof native === "function" ? "[Function]" : native;
  } catch { return String(value); }
}

function close() {
  interpreter = null;
  declaredNames.clear();
  breakpoints.clear();
  mapGeneratedPosition = (line, column) => ({ line, column });
  lastExecutionLocation = null;
  lastCallStack = [];
}

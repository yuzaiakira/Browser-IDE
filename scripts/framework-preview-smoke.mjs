import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, rm, stat, writeFile, mkdtemp } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { activatePreviewButton } from "./cdp-preview-interaction.mjs";

const root = path.resolve("dist");
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const relative = decodeURIComponent(url.pathname).replace(/^\/Browser-IDE\/?/, "") || "index.html";
    const target = path.resolve(root, relative);
    if (!target.startsWith(`${root}${path.sep}`) && target !== path.join(root, "index.html")) throw new Error("Unsafe request path");
    const info = await stat(target);
    const file = info.isDirectory() ? path.join(target, "index.html") : target;
    response.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end("Not found"); }
});

const temp = await mkdtemp(path.join(os.tmpdir(), "browser-ide-framework-smoke-"));
let browser;
let socket;
let debugPort;
let nextId = 0;
const pending = new Map();
const errors = [];

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  debugPort = await freePort();
  const url = `http://127.0.0.1:${server.address().port}/Browser-IDE/`;
  browser = spawn(process.env.CHROMIUM_BIN || "/usr/bin/chromium", ["--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--remote-allow-origins=*", "--disable-background-networking", "--disable-extensions", `--user-data-dir=${path.join(temp, "profile")}`, `--remote-debugging-port=${debugPort}`, url], { stdio: "ignore", detached: process.platform !== "win32" });
  const targets = await waitFor(async () => fetch(`http://127.0.0.1:${debugPort}/json/list`).then((res) => res.json()).catch(() => null), (items) => items?.find((item) => item.type === "page" && item.webSocketDebuggerUrl), 20000);
  socket = new WebSocket(targets.find((item) => item.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.text || "Uncaught browser exception");
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") errors.push(message.params.entry.text);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, method } = pending.get(message.id); pending.delete(message.id);
      message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result);
    }
  });
  await command("Runtime.enable"); await command("Page.enable"); await command("Log.enable");
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 20000);

  await evaluate("document.querySelector('[data-panel=\"source\"]').click(); document.querySelector('#package-name').value='dayjs'; document.querySelector('#package-version').value='1.11.13'; document.querySelector('[data-action=\"add-package\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#package-dependencies').innerText"), (text) => text.includes("dayjs") && text.includes("1.11.13"), 5000);
  await evaluate("document.querySelector('[data-action=\"remove-package\"][data-package-name=\"dayjs\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#package-dependencies').innerText"), (text) => !text.includes("dayjs"), 5000);

  await evaluate("document.querySelector('[data-console-tab=\"terminal\"]').click(); document.querySelector('#terminal-input').value='mkdir shell-check'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes("created directory shell-check"), 5000);
  await evaluate("document.querySelector('#terminal-input').value='cd shell-check'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); document.querySelector('#terminal-input').value='touch notes.txt'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes("created shell-check/notes.txt"), 5000);

  await evaluate("document.querySelector('[data-panel=\"explorer\"]').click(); document.querySelector('#file-tree .tree-row[data-path=\"src/main.js\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/main.js"), 5000);
  await evaluate("document.querySelector('#editor .cm-content')?.focus()");
  await replaceEditorText("const value = ;");
  await waitFor(() => evaluate("document.querySelector('#problem-count').textContent"), (count) => count === "1", 8000)
    .catch(async () => { throw new Error(`Editor diagnostics did not render: ${JSON.stringify(await evaluate("({path:document.querySelector('#breadcrumbs').innerText,active:document.activeElement?.className,editor:document.querySelector('#editor .cm-content')?.innerText,status:document.querySelector('#status-message').textContent,problems:document.querySelector('#editor-problems').innerText,output:document.querySelector('#console-output').innerText.slice(-1200),errors:document.querySelector('#runtime-label').textContent})"))}`); });
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-lint-marker-error') && document.querySelector('#editor .cm-lintRange-error'))"), Boolean, 5000)
    .catch(async () => { throw new Error(`Editor lint gutter marker missing: ${JSON.stringify(await evaluate("({editor:document.querySelector('#editor')?.innerHTML.slice(0,2500),problems:document.querySelector('#editor-problems').innerText,count:document.querySelector('#problem-count').textContent})"))}`); });
  await evaluate("document.querySelector('[data-console-tab=\"problems\"]').click(); document.querySelector('#editor-problems [data-action=\"open-problem\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#cursor-position').textContent"), (value) => value === "Ln 1, Col 15", 5000);

  await createProject("TypeScript Diagnostics Smoke", "typescript");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/greeting.ts\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/greeting.ts"), 5000);
  await evaluate("document.querySelector('#editor .cm-content')?.focus()");
  await replaceEditorText(["export function greet(name: string): string {", "  return 42;", "}", ""].join(String.fromCharCode(10)));
  await waitFor(() => evaluate("document.querySelector('#editor-problems').innerText"), (text) => text.includes("src/greeting.ts:2:") && text.includes("not assignable to type 'string'"), 20000)
    .catch(async () => { throw new Error(`Semantic TypeScript diagnostic did not render: ${JSON.stringify(await evaluate("({problems:document.querySelector('#editor-problems').innerText,count:document.querySelector('#problem-count').textContent,status:document.querySelector('#status-message').textContent,output:document.querySelector('#console-output').innerText.slice(-1200),errors:document.querySelector('#runtime-label').textContent})"))}`); });
  assert.equal(await evaluate("Boolean(document.querySelector('#editor .cm-lint-marker-error') && document.querySelector('#editor .cm-lintRange-error'))"), true, "TypeScript semantic errors mark the editor gutter and source range");
  await evaluate("document.querySelector('#editor .cm-content')?.focus()");
  await replaceEditorText(["export function greet(name: string): string {", "  return `${name.toUpperCase()} is running`;", "}", ""].join(String.fromCharCode(10)));
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (text) => text.includes("TYPESCRIPT is running"), 15000)
    .catch(async () => { throw new Error(`TypeScript compilation did not execute through its worker: ${JSON.stringify(await evaluate("({status:document.querySelector('#status-message').textContent,output:document.querySelector('#console-output').innerText.slice(-1200),problems:document.querySelector('#editor-problems').innerText})"))}`); });

  await createProject("React Framework Smoke", "react");
  await evaluate("document.querySelector('[data-panel=\"source\"]').click(); document.querySelector('#package-name').value='dayjs'; document.querySelector('#package-version').value='1.11.13'; document.querySelector('[data-action=\"add-package\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#package-dependencies').innerText"), (text) => text.includes("dayjs") && text.includes("1.11.13"), 5000);
  await evaluate("document.querySelector('[data-panel=\"explorer\"]').click(); document.querySelector('#file-tree .tree-row[data-path=\"src/App.jsx\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/App.jsx"), 5000);
  await evaluate("document.querySelector('#editor .cm-content')?.focus()");
  const reactSource = [
    'import { useState } from "react";',
    'import { nanoid } from "nanoid";',
    'import dayjs from "dayjs";',
    "",
    "export default function App() {",
    "  const [count, setCount] = useState(0);",
    "  const [id] = useState(() => nanoid(6));",
    '  const date = dayjs("2024-01-02").format("YYYY-MM-DD");',
    "  console.log(`React is running · Session ${id} · Date ${date} · Clicks: ${count}`);",
    '  return <main className="app"><h1>React is running</h1><p>Session {id} · Date {date}</p><button onClick={() => setCount((value) => value + 1)}>Clicks: {count}</button></main>;',
    "}",
    ""
  ].join("\n");
  await replaceEditorText(reactSource);
  assert.ok(await evaluate("document.querySelector('#editor .cm-content').innerText.includes('dayjs')"), "React editor contains the external dependency import before building");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("React Framework Smoke"), 12000)
    .catch(async () => { throw await previewFailure("React"); });
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("React is running") && output.includes("Date 2024-01-02") && output.includes("Clicks: 0"), 15000)
    .catch(async () => { throw await previewFailure("React render"); });
  await clickFrameButton();
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Clicks: 1"), 5000);

  await createProject("Vue Framework Smoke", "vue");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("Vue Framework Smoke"), 12000)
    .catch(async () => { throw await previewFailure("Vue"); });
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Vue is running") && output.includes("Clicks: 0"), 8000)
    .catch(async () => { throw await previewFailure("Vue render"); });
  await clickFrameButton();
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Clicks: 1"), 5000);
  assert.deepEqual(errors, [], `framework preview emitted browser errors: ${errors.join("; ")}`);
  console.log("Chromium framework preview smoke passed: TypeScript semantic diagnostics and worker compilation, plus React/Vue rendering and interaction with React resolving dayjs from esm.sh.");
} finally {
  socket?.close();
  if (browser?.pid) {
    try { if (process.platform !== "win32") process.kill(-browser.pid, "SIGTERM"); else browser.kill("SIGTERM"); } catch { /* Browser may already have exited. */ }
  }
  await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function createProject(name, template) {
  await evaluate("document.querySelector('[data-action=\"new-project\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('#new-project-modal').hidden"), Boolean, 3000);
  await evaluate(`(() => {document.querySelector('#new-project-name').value=${JSON.stringify(name)};const select=document.querySelector('#project-template');select.value=${JSON.stringify(template)};select.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[data-action="create-project-template"]').click()})()`);
  await waitFor(() => evaluate("document.querySelector('#project-name')?.textContent"), (current) => current === name, 8000);
}

async function clickFrameButton() {
  await activatePreviewButton(debugPort);
}

async function replaceEditorText(text) {
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  await command("Input.insertText", { text });
}

async function previewFailure(label) {
  const snapshot = await evaluate("({status:document.querySelector('#status-message').textContent,runtime:document.querySelector('#runtime-label').textContent,address:document.querySelector('#preview-address').textContent,output:document.querySelector('#console-output').innerText,loads:window.__previewLoads,messages:window.__previewMessages,srcdoc:document.querySelector('#preview-frame').srcdoc})");
  await writeFile("/tmp/browser-ide-framework-preview.html", snapshot.srcdoc);
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((res) => res.json());
  const frame = targets.find((item) => item.type === "iframe");
  throw new Error(`${label} preview failed: ${JSON.stringify({ ...snapshot, srcdoc: `${snapshot.srcdoc.slice(0, 500)} … ${snapshot.srcdoc.slice(-700)}`, frame, errors })}`);
}

async function command(method, params = {}) {
  const id = ++nextId;
  const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
  socket.send(JSON.stringify({ id, method, params }));
  return result;
}

async function evaluate(expression) {
  const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

async function waitFor(read, accept, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (accept(value)) return value;
    await delay(100);
  }
  throw new Error(`Timed out after ${timeoutMs} ms.`);
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

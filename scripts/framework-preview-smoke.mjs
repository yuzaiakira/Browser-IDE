import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, rm, stat, writeFile, mkdtemp } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { activatePreviewButton } from "./cdp-preview-interaction.mjs";
import { startGitHttpTestServer } from "./git-http-test-server.mjs";

const root = path.resolve("dist");
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm" };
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
const execFileAsync = promisify(execFile);
let browser;
let socket;
let gitServer;
let debugPort;
let nextId = 0;
const pending = new Map();
const errors = [];

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const gitUrl = await createGitFixture(temp);
  gitServer = await startGitHttpTestServer(temp, { requireAuth: true, corsOrigin: `http://127.0.0.1:${server.address().port}` });
  const completeGitUrl = new URL(gitUrl.pathname, `http://127.0.0.1:${gitServer.address().port}`).toString();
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
  await command("Runtime.enable"); await command("Page.enable"); await command("Log.enable"); await command("Network.enable");
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 20000);

  await evaluate("document.querySelector('[data-panel=\"source\"]').click(); document.querySelector('#package-name').value='dayjs'; document.querySelector('#package-version').value='1.11.13'; document.querySelector('[data-action=\"add-package\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#package-dependencies').innerText"), (text) => text.includes("dayjs") && text.includes("1.11.13"), 5000);
  await evaluate("document.querySelector('[data-action=\"remove-package\"][data-package-name=\"dayjs\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#package-dependencies').innerText"), (text) => !text.includes("dayjs"), 5000);

  await evaluate("document.querySelector('[data-console-tab=\"terminal\"]').click(); document.querySelector('#terminal-input').value='mkdir shell-check'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes("created directory shell-check"), 5000);
  await evaluate("document.querySelector('#terminal-input').value='cd shell-check'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); document.querySelector('#terminal-input').value='touch notes.txt'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes("created shell-check/notes.txt"), 5000);
  const firstTerminalId = await evaluate("document.querySelector('#terminal-session-tabs [role=tab]').dataset.sessionId");
  await evaluate("document.querySelector('[data-action=terminal-new-session]').click(); document.querySelector('#terminal-input').value='pwd'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes('/ $ pwd') && text.trim().endsWith('/'), 5000);
  await evaluate("document.querySelector('#terminal-input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))");
  assert.equal(await evaluate("document.querySelector('#terminal-input').value"), "pwd", "terminal command history is available with the up arrow");
  await evaluate("document.querySelector('#terminal-search').value='pwd'; document.querySelector('#terminal-search').dispatchEvent(new Event('input',{bubbles:true}))");
  assert.match(await evaluate("document.querySelector('#terminal-history').innerText"), /pwd/, "terminal output search filters the active transcript");
  await evaluate(`document.querySelector('#terminal-search').value=''; document.querySelector('#terminal-search').dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#terminal-session-tabs [data-session-id="${firstTerminalId}"]').click()`);
  assert.match(await evaluate("document.querySelector('#terminal-prompt').textContent"), /shell-check/, "terminal sessions preserve separate working directories");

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
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.ts\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/main.ts"), 5000);
  await waitFor(() => evaluate("[...document.querySelectorAll('#editor .cm-line')].some((row)=>row.textContent.includes('greet'))"), Boolean, 10000);
  await setEditorCursor("greet", 0);
  await invokeLanguageCommand("go-to-definition");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/greeting.ts"), 10000);
  assert.ok(await evaluate("document.querySelector('#editor .cm-content').innerText.includes('export function greet')"), "Go to Definition opens the local TypeScript declaration");

  await invokeLanguageCommand("find-references");
  await waitFor(() => evaluate("!document.querySelector('#language-results-modal').hidden"), Boolean, 10000);
  const referenceResults = await evaluate("[...document.querySelectorAll('#language-results-list [data-language-path]')].map((item) => item.innerText)");
  assert.ok(referenceResults.length >= 3, `Find References returns declaration and cross-file usages: ${JSON.stringify(referenceResults)}`);
  await evaluate("document.querySelector('#language-results-modal [data-action=\"close-modal\"]').click()");

  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/greeting.ts\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/greeting.ts"), 5000);
  await evaluate("window.prompt = () => 'welcome'");
  await invokeLanguageCommand("rename-symbol");
  await waitFor(() => evaluate("document.querySelector('#editor .cm-content').innerText.includes('export function welcome')"), Boolean, 10000);
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.ts\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/main.ts"), 5000);
  assert.ok(await evaluate("document.querySelector('#editor .cm-content').innerText.includes('welcome')"), "Rename Symbol updates imported TypeScript references across files");

  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/greeting.ts\"]')?.click(); document.querySelector('#editor .cm-content')?.focus()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/greeting.ts"), 5000);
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
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("index.html"), 12000)
    .catch(async () => { throw await previewFailure("React"); });
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("React is running") && output.includes("Date 2024-01-02") && output.includes("Clicks: 0"), 15000)
    .catch(async () => { throw await previewFailure("React render"); });
  const reactLock = await waitFor(() => evaluate("new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const projectId=localStorage.getItem('browser-ide-last-project');const read=db.transaction('projects','readonly').objectStore('projects').get(projectId);read.onsuccess=()=>resolve(read.result.entries.find((entry)=>entry.path==='browser-ide.lock.json')?.content||null);read.onerror=()=>reject(read.error)}})"), Boolean, 10000);
  const parsedReactLock = JSON.parse(reactLock);
  assert.equal(parsedReactLock.dependencies.dayjs.version, "1.11.13");
  assert.ok(parsedReactLock.modules.some((module) => module.requested.includes("dayjs@1.11.13") && module.integrity.startsWith("sha256-")), "external package modules are locked by resolved URL and SHA-256 integrity");
  await command("Network.setBlockedURLs", { urls: ["https://esm.sh/*"] });
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Date 2024-01-02") && output.includes("Clicks: 0"), 15000)
    .catch(async () => { throw await previewFailure("offline cached React package build"); });
  await command("Network.setBlockedURLs", { urls: [] });
  await clickFrameButton();
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Clicks: 1"), 5000);
  await evaluate("document.querySelector('[data-panel=\"source\"]').click(); document.querySelector('[data-action=\"remove-package\"][data-package-name=\"dayjs\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#package-dependencies').innerText"), (text) => !text.includes("dayjs"), 5000);
  const removedLock = await waitFor(() => evaluate("new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const projectId=localStorage.getItem('browser-ide-last-project');const read=db.transaction('projects','readonly').objectStore('projects').get(projectId);read.onsuccess=()=>resolve(read.result.entries.find((entry)=>entry.path==='browser-ide.lock.json')?.content||null);read.onerror=()=>reject(read.error)}})"), (value) => value === null, 10000);
  assert.equal(removedLock, null, "removing a dependency invalidates the old lockfile before the next build");

  await createProject("Node Built-in Rejection", "react");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/App.jsx\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').innerText"), (path) => path.includes("src/App.jsx"), 5000);
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor'))"), Boolean, 5000);
  await evaluate("document.querySelector('#editor .cm-content')?.focus()");
  await replaceEditorText('import { readFile } from "node:fs/promises"; export default function App() { return <p>{String(readFile)}</p>; }');
  assert.ok(await evaluate("document.querySelector('#editor .cm-content').innerText.includes('node:fs/promises')"), "unsupported Node built-in import is present in the test fixture");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes('Node.js built-in module "fs/promises" is not supported'), 10000)
    .catch(async () => { throw new Error(`Node.js built-in rejection was not actionable: ${JSON.stringify(await evaluate("({output:document.querySelector('#console-output').innerText,status:document.querySelector('#status-message').textContent})"))}`); });

  await createProject("Vue Framework Smoke", "vue");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("index.html"), 12000)
    .catch(async () => { throw await previewFailure("Vue"); });
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Vue is running") && output.includes("Clicks: 0"), 8000)
    .catch(async () => { throw await previewFailure("Vue render"); });
  await clickFrameButton();
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Clicks: 1"), 5000);

  await createProject("Git Remote UI Smoke", "empty");
  await evaluate("document.querySelector('[data-panel=\"source\"]').click()");
  await evaluate(`(() => {document.querySelector('#git-remote-url').value=${JSON.stringify(completeGitUrl)};document.querySelector('#git-remote-username').value='test-user';document.querySelector('#git-remote-password').value='ephemeral-secret';document.querySelector('[data-action="git-clone"]').click()})()`);
  await waitFor(() => evaluate("Boolean(document.querySelector('#file-tree .tree-row[data-path=\"README.md\"]'))"), Boolean, 12000);
  await waitFor(() => evaluate("document.querySelector('#git-remote-select').value"), (remote) => remote === "origin", 12000)
    .catch(async () => { throw new Error(`Browser Git remote UI did not populate: ${JSON.stringify(await evaluate("({project:document.querySelector('#project-name').textContent,tree:document.querySelector('#file-tree').innerText,initialized:!document.querySelector('#git-controls').hidden,branch:document.querySelector('#git-branch-label').textContent,remotes:document.querySelector('#git-remote-select').innerHTML,output:document.querySelector('#git-output').textContent,status:document.querySelector('#status-message').textContent})"))}`); });
  assert.equal(await evaluate("document.querySelector('#git-branch-label').textContent"), "Branch: main", "the browser Git client checks out and tracks the remote branch");
  assert.equal(await evaluate("document.querySelector('#git-remote-password').value"), "", "remote credentials are cleared from the UI after the authenticated request");
  const expectedAuthChallenge = errors.filter((message) => message.includes("401 (Unauthorized)"));
  assert.equal(expectedAuthChallenge.length, 1, "the controlled Git server challenges the browser client once before token auth succeeds");
  const unexpectedErrors = errors.filter((message) => !message.includes("401 (Unauthorized)"));
  assert.deepEqual(unexpectedErrors, [], `framework preview emitted unexpected browser errors: ${unexpectedErrors.join("; ")}`);
  console.log("Chromium framework preview smoke passed: TypeScript navigation, React/Vue execution, SHA-256 package lock and offline cache reuse, Node.js built-in rejection, and authenticated browser Git clone through local smart HTTP.");
} finally {
  socket?.close();
  if (browser?.pid) {
    try { if (process.platform !== "win32") process.kill(-browser.pid, "SIGTERM"); else browser.kill("SIGTERM"); } catch { /* Browser may already have exited. */ }
  }
  await new Promise((resolve) => server.close(resolve));
  if (gitServer) await new Promise((resolve) => gitServer.close(resolve));
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function createGitFixture(directory) {
  const bare = path.join(directory, "remote.git");
  const seed = path.join(directory, "remote-seed");
  await mkdir(seed);
  await execFileAsync("git", ["init", "--bare", bare]);
  await execFileAsync("git", ["-C", seed, "init", "-b", "main"]);
  await execFileAsync("git", ["-C", seed, "config", "user.name", "Browser Git Smoke"]);
  await execFileAsync("git", ["-C", seed, "config", "user.email", "browser-git-smoke@example.test"]);
  await writeFile(path.join(seed, "README.md"), "Cloned through the browser Git client.\n");
  await execFileAsync("git", ["-C", seed, "add", "README.md"]);
  await execFileAsync("git", ["-C", seed, "commit", "-m", "initial browser Git smoke"]);
  await execFileAsync("git", ["-C", seed, "remote", "add", "origin", bare]);
  await execFileAsync("git", ["-C", seed, "push", "origin", "main"]);
  await execFileAsync("git", ["--git-dir", bare, "symbolic-ref", "HEAD", "refs/heads/main"]);
  return new URL("/remote.git", "http://127.0.0.1");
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

async function invokeLanguageCommand(id) {
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "p", code: "KeyP", windowsVirtualKeyCode: 80, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "p", code: "KeyP", windowsVirtualKeyCode: 80, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  await waitFor(() => evaluate("!document.querySelector('#command-palette').hidden"), Boolean, 3000);
  await evaluate(`(() => {const query=document.querySelector('#command-query');query.value=${JSON.stringify(id.replaceAll("-", " "))};query.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-command-id="${id}"]')?.click()})()`);
}

async function setEditorCursor(token, occurrence = 0) {
  await evaluate("document.querySelector('#editor .cm-content')?.focus()");
  const point = await evaluate(`(() => {const rows=[...document.querySelectorAll('#editor .cm-line')];const text=rows.map(row=>row.textContent).join('\\n');const match=[...text.matchAll(new RegExp(${JSON.stringify(token)},'g'))][${occurrence}];if(!match)return null;const before=text.slice(0,match.index);const rowIndex=before.split('\\n').length-1;const column=before.length-before.lastIndexOf('\\n')-1+Math.floor(${token.length}/2);const row=rows[rowIndex];if(!row)return null;let remaining=column;const walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);let node;while((node=walker.nextNode())){if(remaining<=node.textContent.length){const range=document.createRange();range.setStart(node,remaining);range.collapse(true);const rect=range.getBoundingClientRect();const bounds=row.getBoundingClientRect();return {x:rect.left+2,y:bounds.top+bounds.height/2,line:rowIndex+1}}remaining-=node.textContent.length}return null})()`);
  assert.ok(point, `editor position for ${token} is visible: ${JSON.stringify(await evaluate("({path:document.querySelector('#breadcrumbs').innerText,lines:[...document.querySelectorAll('#editor .cm-line')].map((row)=>row.textContent),focus:document.activeElement?.className})"))}`);
  const hit = await evaluate(`(() => {const element=document.elementFromPoint(${point.x},${point.y});return Boolean(element?.closest('.cm-line'))})()`);
  assert.equal(hit, true, "editor line receives the pointer event");
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
  await waitFor(() => evaluate("document.querySelector('#cursor-position').textContent"), (position) => position.startsWith(`Ln ${point.line},`), 3000);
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
  const result = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} did not respond within 15 seconds.`)); }, 15000);
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); }, method });
  });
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

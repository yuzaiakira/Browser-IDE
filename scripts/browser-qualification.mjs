import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = path.resolve("dist");
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".wasm": "application/wasm" };
const remoteRequests = [];
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    if (request.method === "POST" && url.pathname === "/executor") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      remoteRequests.push(JSON.parse(raw));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ compile: { stdout: "local compile fixture", stderr: "", code: 0 }, run: { stdout: "local remote result", stderr: "", code: 0 } }));
      return;
    }
    const pathname = decodeURIComponent(url.pathname);
    const relative = pathname.replace(/^\/Browser-IDE\/?/, "") || "index.html";
    const absolute = path.resolve(root, relative);
    if (!absolute.startsWith(`${root}${path.sep}`) && absolute !== path.join(root, "index.html")) throw new Error("Unsafe request path");
    const info = await stat(absolute);
    const target = info.isDirectory() ? path.join(absolute, "index.html") : absolute;
    response.writeHead(200, { "content-type": mime[path.extname(target)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(await readFile(target));
  } catch {
    response.writeHead(404); response.end("Not found");
  }
});

const temp = await mkdtemp(path.join(os.tmpdir(), "browser-ide-e2e-"));
let browser;
let socket;
let nextId = 0;
const pending = new Map();
const browserErrors = [];

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/Browser-IDE/`;
  const debugPort = await freePort();
  browser = spawn(process.env.CHROMIUM_BIN || "/usr/bin/chromium", [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--remote-allow-origins=*",
    "--disable-background-networking", "--disable-extensions", `--user-data-dir=${path.join(temp, "profile")}`,
    `--remote-debugging-port=${debugPort}`, url
  ], { stdio: "ignore", detached: process.platform !== "win32" });

  const targets = await waitFor(async () => {
    try { return await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json()); }
    catch { return null; }
  }, (items) => items?.find((item) => item.type === "page" && item.webSocketDebuggerUrl), 20000);
  const page = targets.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") browserErrors.push(message.params.exceptionDetails.text || "Uncaught browser exception");
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") browserErrors.push(message.params.entry.text);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id); pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    }
  });
  await command("Runtime.enable");
  await command("Page.enable");
  await command("Log.enable");
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 25000);
  assert.equal(await evaluate("location.pathname"), "/Browser-IDE/", "app loads at the Pages repository subpath");
  assert.ok(await evaluate("document.querySelectorAll('#file-tree [role=treeitem]').length") > 0, "workspace tree renders");

  const viewports = [[1920, 1080], [1440, 900], [1280, 720], [1024, 768], [768, 1024], [390, 844]];
  const viewportResults = [];
  for (const [width, height] of viewports) {
    await command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    await delay(80);
    const result = await evaluate("({width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth, workspaceWidth: document.querySelector('.workspace').clientWidth, workspaceScrollWidth: document.querySelector('.workspace').scrollWidth})");
    assert.ok(result.documentWidth <= width, `no page horizontal overflow at ${width}x${height}: ${JSON.stringify(result)}`);
    const overflowers = result.workspaceScrollWidth > result.workspaceWidth + 2 ? await evaluate("[...document.querySelector('.workspace').querySelectorAll('*')].map((element)=>({tag:element.tagName,cls:typeof element.className==='string'?element.className:'',id:element.id,scroll:element.scrollWidth,client:element.clientWidth,rect:Math.round(element.getBoundingClientRect().width)})).filter((item)=>item.scroll>item.client+2||item.rect>innerWidth).slice(0,12)") : [];
    assert.ok(result.workspaceScrollWidth <= result.workspaceWidth + 2, `no workspace horizontal overflow at ${width}x${height}: ${JSON.stringify({ ...result, overflowers })}`);
    viewportResults.push(`${width}x${height}`);
  }
  await command("Emulation.clearDeviceMetricsOverride");

  const unnamed = await evaluate("[...document.querySelectorAll('button')].filter((button) => !button.hidden && !button.innerText.trim() && !button.getAttribute('aria-label') && !button.title).map((button) => button.outerHTML)");
  assert.deepEqual(unnamed, [], "visible icon buttons have accessible names");

  await evaluate(`(() => {
    const makeFile = (name, data, type = "text/plain") => ({
      kind: "file", name, data, type,
      async getFile() { return new File([this.data], this.name, { type: this.type }); },
      async createWritable() {
        const fileHandle = this;
        let next;
        return {
          async write(value) { next = typeof value === "string" ? value : value instanceof ArrayBuffer ? new Uint8Array(value).slice() : new Uint8Array(value).slice(); },
          async close() { fileHandle.data = next; },
          async abort() {}
        };
      }
    });
    const makeDirectory = (name) => {
      const children = new Map();
      return {
        kind: "directory", name,
        async *entries() { yield* children.entries(); },
        async getDirectoryHandle(childName, options = {}) {
          let child = children.get(childName);
          if (!child && options.create) { child = makeDirectory(childName); children.set(childName, child); }
          if (!child) throw new DOMException("Missing directory: " + childName, "NotFoundError");
          if (child.kind !== "directory") throw new DOMException(childName + " is a file", "TypeMismatchError");
          return child;
        },
        async getFileHandle(childName, options = {}) {
          let child = children.get(childName);
          if (!child && options.create) { child = makeFile(childName, ""); children.set(childName, child); }
          if (!child) throw new DOMException("Missing file: " + childName, "NotFoundError");
          if (child.kind !== "file") throw new DOMException(childName + " is a folder", "TypeMismatchError");
          return child;
        },
        async removeEntry(childName) {
          if (!children.has(childName)) throw new DOMException("Missing entry: " + childName, "NotFoundError");
          children.delete(childName);
        }
      };
    };
    const root = makeDirectory("Picker Fixture");
    root.__children = undefined;
    const file = (directory, name, data, type) => directory.getFileHandle(name, { create: true }).then((handle) => { handle.data = data; handle.type = type; });
    return Promise.all([
      root.getDirectoryHandle("assets", { create: true }).then((assets) => file(assets, "logo.png", new Uint8Array([0, 255, 1]), "image/png")),
      root.getDirectoryHandle("empty", { create: true }),
      file(root, "index.html", "<!doctype html><title>Picker fixture</title>", "text/html")
    ]).then(() => {
      window.__pickerFixture = root;
      window.__pickerBehavior = "cancel";
      window.__pickerCalls = [];
      window.showDirectoryPicker = async ({ mode }) => {
        window.__pickerCalls.push(mode);
        if (window.__pickerBehavior === "cancel") throw new DOMException("Selection canceled", "AbortError");
        if (window.__pickerBehavior === "deny") throw new DOMException("Permission denied", "NotAllowedError");
        return root;
      };
      return true;
    });
  })()`);
  const startingProject = await evaluate("document.querySelector('#project-name').textContent");
  await evaluate("document.querySelector('[data-action=\"open-project\"]')?.click()");
  await delay(120);
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"), startingProject, "canceling the directory picker leaves the workspace unchanged");
  await evaluate("window.__pickerBehavior='deny'; document.querySelector('[data-action=\"open-project\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').textContent"), (output) => output.includes("Could not open folder"), 5000);
  assert.equal(await evaluate("document.querySelector('#project-name').textContent"), startingProject, "a denied folder permission leaves the workspace unchanged");
  await evaluate("window.__pickerBehavior='success'; document.querySelector('[data-action=\"open-project\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#project-name')?.textContent"), (name) => name === "Picker Fixture", 10000);
  assert.ok(await evaluate("document.querySelector('#file-tree [data-path=\"assets/logo.png\"]')"), "directory picker import reads nested files");
  assert.ok(await evaluate("document.querySelector('#file-tree [data-path=\"empty\"]')"), "directory picker import retains empty folders");
  const importedBinary = await evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store',1);request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const read=tx.objectStore('projects').get(localStorage.getItem('browser-ide-last-project'));read.onsuccess=()=>{const entry=read.result.entries.find((item)=>item.path==='assets/logo.png');resolve(entry.content instanceof Uint8Array?[...entry.content]:null)};read.onerror=()=>reject(read.error)}})`);
  assert.deepEqual(importedBinary, [0, 255, 1], "directory picker imports binary bytes without decoding them as text");
  await evaluate("window.__pickerFixture.getFileHandle('orphan.txt',{create:true}).then((handle)=>{handle.data='remove me';handle.type='text/plain'})");
  await evaluate("window.confirm=()=>true; document.querySelector('[data-action=\"save-project\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent"), (status) => status.includes("Workspace synced to selected folder"), 10000);
  const synced = await evaluate(`(async()=>{const image=await window.__pickerFixture.getDirectoryHandle("assets").then((folder)=>folder.getFileHandle("logo.png")).then((handle)=>handle.getFile()).then((value)=>value.arrayBuffer());const saved=await new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store',1);request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const read=tx.objectStore('projects').get(localStorage.getItem('browser-ide-last-project'));read.onsuccess=()=>resolve(read.result.entries.find((item)=>item.path==='assets/logo.png').content);read.onerror=()=>reject(read.error)}});let stale=true;try{await window.__pickerFixture.getFileHandle("orphan.txt")}catch{stale=false}return {bytes:[...new Uint8Array(image)],savedType:typeof saved,savedPrefix:typeof saved==='string'?saved.slice(0,8):[...saved.slice(0,8)],savedLength:typeof saved==='string'?saved.length:saved.length,stale}})()`);
  assert.deepEqual(synced.bytes, [0, 255, 1], `binary data survives browser picker import and folder synchronization; state=${JSON.stringify(synced)}`);
  assert.equal(synced.stale, false, "confirmed synchronization removes stale files");
  assert.ok(await evaluate("window.__pickerCalls.includes('read') && window.__pickerCalls.includes('readwrite')"), "folder picker is invoked with read and readwrite permissions");

  await evaluate("document.querySelector('[data-action=\"settings\"]')?.click()");
  assert.equal(await evaluate("!document.querySelector('#settings-modal').hidden"), true, "settings dialog opens");
  const modalFocus = await evaluate("({active: document.activeElement.tagName, dialog: document.activeElement.closest('[role=dialog]')?.id})");
  assert.equal(modalFocus.dialog, "settings-modal", "dialog receives focus");
  await evaluate("document.querySelector('#settings-modal .modal-footer button')?.focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate("document.activeElement.closest('[role=dialog]')?.id"), "settings-modal", "dialog traps keyboard focus");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  assert.equal(await evaluate("document.querySelector('#modal-backdrop').hidden"), true, "Escape closes the dialog");

  await evaluate("window.prompt = (message) => message.includes('starter template') ? 'vanilla' : 'Browser Qualification'; document.querySelector('[data-action=\"new-project\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#project-name')?.textContent"), (name) => name === "Browser Qualification", 5000);
  await delay(250);
  assert.ok(await evaluate("document.querySelector('#file-tree [data-path=\"src/main.js\"]')"), "new project template creates a runnable source file");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.js\"]')?.click()");
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-editor'))"), Boolean, 10000);
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  try { await waitFor(() => evaluate("document.querySelector('#console-output').textContent.includes('Hello from your new project!')"), Boolean, 10000); }
  catch { throw new Error(`JavaScript run failed: ${await evaluate("document.querySelector('#runtime-label').textContent + ' | ' + document.querySelector('#console-output').textContent")}`); }
  assert.match(await evaluate("document.querySelector('#console-output').textContent"), /exited with code 0/);
  await replaceEditor("throw new Error('browser qualification failure');");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').textContent.includes('exited with code 1')"), Boolean, 10000);
  await evaluate("document.querySelector('[data-console-tab=\"problems\"]')?.click()");
  assert.match(await evaluate("document.querySelector('#problems-output').textContent"), /browser qualification failure/);
  await evaluate("document.querySelector('[data-console-tab=\"output\"]')?.click()");
  await replaceEditor("while (true) {}");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('[data-action=\"stop-run\"]').hidden"), Boolean, 5000);
  await evaluate("document.querySelector('[data-action=\"stop-run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent === 'Stopped'"), Boolean, 5000);
  await replaceEditor('console.log("Hello from your new project!");');

  await evaluate(`document.querySelector('[data-right-tab="runtime"]')?.click(); const endpoint=document.querySelector('#runtime-endpoint'); endpoint.value='http://127.0.0.1:${server.address().port}/executor'; endpoint.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-action="save-runtime"]')?.click()`);
  await evaluate("window.prompt=()=> 'examples/main.c'; document.querySelector('[data-action=\"new-file\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#current-language').textContent"), (language) => language === "C", 10000);
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-editor'))"), Boolean, 10000);
  await replaceEditor("#include <stdio.h>\nint main(void) { puts(\"fixture\"); return 0; }\n");
  await evaluate("window.confirm=()=>false; document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent"), (label) => label === "Canceled", 5000);
  assert.equal(remoteRequests.length, 0, "canceling source submission sends no remote request");
  await evaluate("window.confirm=()=>true; document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').textContent"), (output) => output.includes("local remote result"), 10000);
  assert.equal(remoteRequests.length, 1, "confirmed remote run reaches only the local controlled executor");
  assert.equal(remoteRequests[0].language, "c");
  assert.equal(remoteRequests[0].files[0].name, "examples/main.c");
  assert.match(remoteRequests[0].files[0].content, /puts\("fixture"\)/);

  await evaluate("document.querySelector('[data-panel=\"search\"]')?.click(); const q=document.querySelector('#search-query'); q.value='Hello from your new project'; q.dispatchEvent(new Event('input',{bubbles:true}))");
  await delay(100);
  assert.ok(await evaluate("document.querySelectorAll('#search-results .search-result').length") > 0, "workspace search returns project matches");

  await evaluate("document.querySelector('[data-panel=\"source\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('#git-init').hidden"), Boolean, 10000);
  await evaluate("document.querySelector('#git-init').click()");
  try { await waitFor(() => evaluate("!document.querySelector('#git-controls').hidden"), Boolean, 15000); }
  catch { throw new Error(`Local Git did not initialize: ${await evaluate("document.querySelector('#git-output').textContent")} ${browserErrors.join("; ")}`); }
  await evaluate("document.querySelector('[data-action=\"git-stage\"][data-git-path=\"src/main.js\"]')?.click()");
  await delay(100);
  await evaluate("document.querySelector('#git-author-name').value='Browser Test'; document.querySelector('#git-author-email').value='browser-test@example.test'; document.querySelector('#git-commit-message').value='Qualify local Git'; document.querySelector('[data-action=\"git-commit\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#git-history')?.textContent.includes('Qualify local Git')"), Boolean, 15000);
  assert.equal(await evaluate("document.querySelector('#git-branch-label').textContent"), "Branch: main", "local repository has a main branch");

  await evaluate("document.querySelector('[data-panel=\"explorer\"]')?.click()");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.js\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#current-language').textContent"), (language) => language.toLowerCase() === "javascript", 10000);
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-content'))"), Boolean, 10000);
  await evaluate("document.querySelector('.cm-content')?.focus()");
  await command("Input.insertText", { text: "// competing tab edit\n" });
  await waitFor(() => evaluate("!document.querySelector('#dirty-indicator').hidden"), Boolean, 5000);
  await evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store',1);request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readwrite');const store=tx.objectStore('projects');const projectRequest=store.get(localStorage.getItem('browser-ide-last-project'));projectRequest.onsuccess=()=>{const project=projectRequest.result;project.updatedAt=Date.now()+5000;store.put(project)};tx.oncomplete=()=>{db.close();resolve(true)};tx.onerror=()=>reject(tx.error)}})`);
  try { await waitFor(() => evaluate("!document.querySelector('#conflict-save-copy').hidden"), Boolean, 10000); }
  catch { throw new Error(`Competing revision was not detected: ${await evaluate("JSON.stringify({status:document.querySelector('#status-message').textContent,dirty:!document.querySelector('#dirty-indicator').hidden,console:document.querySelector('#console-output').textContent.slice(-300)})")}`); }
  assert.match(await evaluate("document.querySelector('#status-message').textContent"), /changed in another tab/);
  await evaluate("document.querySelector('#conflict-save-copy').click()");
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent"), (message) => message.includes("separate project"), 5000);

  await waitFor(() => evaluate("navigator.serviceWorker?.controller !== null"), Boolean, 10000);
  await command("Network.enable");
  await command("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0, connectionType: "none" });
  await command("Page.reload", { ignoreCache: true });
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 12000);
  await command("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: "wifi" });

  assert.deepEqual(browserErrors, [], `browser emitted errors: ${browserErrors.join("; ")}`);
  console.log(JSON.stringify({ result: "PASS", browser: "Chromium", basePath: "/Browser-IDE/", viewports: viewportResults, checks: ["startup", "responsive-overflow", "accessible-buttons", "dialog-focus-and-escape", "folder-picker-cancel-denial-import-binary-and-sync-adapter", "new-project-javascript-run", "runtime-error-and-problems-panel", "infinite-loop-stop", "remote-source-consent-and-local-controlled-executor", "workspace-search", "local-Git-init-stage-commit", "competing-project-revision-detection-and-copy", "service-worker-offline-reload"], browserErrors, limitation: "The native operating-system picker dialog is not opened by this adapter integration test." }, null, 2));
} finally {
  socket?.close();
  if (browser) {
    try {
      if (process.platform !== "win32") process.kill(-browser.pid, "SIGTERM");
      else if (browser.exitCode === null) browser.kill("SIGTERM");
    } catch { /* The browser group may already have exited. */ }
    if (browser.exitCode === null) await Promise.race([new Promise((resolve) => browser.once("exit", resolve)), delay(5000)]);
  }
  await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function command(method, params = {}) {
  const id = ++nextId;
  const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  socket.send(JSON.stringify({ id, method, params }));
  return result;
}

async function evaluate(expression) {
  const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

async function replaceEditor(text) {
  await evaluate("document.querySelector('.cm-content')?.focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  await command("Input.insertText", { text });
}

async function waitFor(read, accept, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await read();
    if (accept(value)) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for browser condition after ${timeoutMs} ms.`);
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

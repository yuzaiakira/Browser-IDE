import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { activatePreviewButton } from "./cdp-preview-interaction.mjs";

const root = path.resolve("dist");
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".wasm": "application/wasm" };
const remoteRequests = [];
const runtimeDiscoveryRequests = [];
const serverSockets = new Set();
let networkUnavailable = false;
let serveUpdatedWorker = false;
const server = createServer(async (request, response) => {
  try {
    if (networkUnavailable) { response.destroy(); return; }
    const url = new URL(request.url, "http://localhost");
    if (request.method === "GET" && url.pathname === "/axe-core.js") {
      response.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      response.end(await readFile(path.resolve("node_modules/axe-core/axe.min.js")));
      return;
    }
    if (request.method === "GET" && url.pathname === "/runtimes") {
      runtimeDiscoveryRequests.push({ method: request.method, url: url.pathname });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify([{ language: "c", version: "1.2.3", aliases: [] }, { language: "rust", version: "1.9.0", aliases: [] }]));
      return;
    }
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
    let body = await readFile(target);
    if (serveUpdatedWorker && path.basename(target) === "sw.js") {
      body = Buffer.from(body.toString("utf8").replace(/const VERSION = "[^"]+"/, 'const VERSION = "browser-ide-e2e-update"'));
    }
    response.end(body);
  } catch {
    response.writeHead(404); response.end("Not found");
  }
});
server.on("connection", (connection) => {
  serverSockets.add(connection);
  connection.once("close", () => serverSockets.delete(connection));
});
const temp = await mkdtemp(path.join(os.tmpdir(), "browser-ide-e2e-"));
let browser;
let socket;
let browserControl;
let debugPort;
const extraPages = [];
let nextId = 0;
const pending = new Map();
const browserErrors = [];

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/Browser-IDE/`;
  debugPort = await freePort();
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
  const browserVersion = await fetch(`http://127.0.0.1:${debugPort}/json/version`).then((response) => response.json());
  browserControl = await connectToCdp(browserVersion.webSocketDebuggerUrl, browserErrors);
  const downloadsPath = path.join(temp, "downloads");
  await mkdir(downloadsPath);
  await browserControl.command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadsPath, eventsEnabled: true });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params.exceptionDetails;
      browserErrors.push(details.exception?.description || details.text || "Uncaught browser exception");
    }
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") browserErrors.push(message.params.entry.text);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, method } = pending.get(message.id); pending.delete(message.id);
      if (message.error) reject(new Error(`${method}: ${message.error.message}`)); else resolve(message.result);
    }
  });
  await command("Runtime.enable");
  await command("Page.enable");
  await command("Log.enable");
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 25000);
  assert.equal(await evaluate("location.pathname"), "/Browser-IDE/", "app loads at the Pages repository subpath");
  assert.ok(await evaluate("document.querySelectorAll('#file-tree [role=treeitem]').length") > 0, "workspace tree renders");
  await evaluate("new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/axe-core.js';script.onload=resolve;script.onerror=()=>reject(new Error('Could not load axe-core for the local accessibility audit'));document.head.append(script)})");
  const axeTags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
  const startupAccessibility = await evaluate(`axe.run(document,{runOnly:{type:"tag",values:${JSON.stringify(axeTags)}}}).then(({violations})=>violations.map(({id,impact,help,nodes})=>({id,impact,help,targets:nodes.map(({target})=>target)})))`);
  const seriousStartupViolations = startupAccessibility.filter((violation) => ["critical", "serious"].includes(violation.impact));
  assert.deepEqual(seriousStartupViolations, [], `startup has no critical or serious WCAG violations: ${JSON.stringify(seriousStartupViolations)}`);
  const startupResources = await evaluate("performance.getEntriesByType('resource').map((entry)=>new URL(entry.name).pathname)");
  assert.equal(startupResources.some((pathname) => /\/pyodide\/|typescript-|esbuild-.*\.wasm/.test(pathname)), false, "Python, TypeScript, and bundler runtimes stay out of initial startup");
  assert.equal(startupResources.some((pathname) => /project-templates|preview-builder/.test(pathname)), false, "project templates and preview tooling load only when those workflows are opened");
  assert.equal(startupResources.some((pathname) => /git-ui-controller|search-controller|debugger-controller|python-package-controller|remote-runtime-controller|runtime-orchestrator/.test(pathname)), false, "Git, search, debugger, remote runtime, Python package UI, and runtime orchestration load on demand");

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
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  const sidebarResizeStart = await evaluate("(() => {const handle=document.querySelector('[data-resize=sidebar]');const rect=handle.getBoundingClientRect();return {x:rect.left+2,y:rect.top+rect.height/2,width:parseFloat(getComputedStyle(document.querySelector('.workspace')).getPropertyValue('--sidebar'))}})()");
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: sidebarResizeStart.x, y: sidebarResizeStart.y });
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: sidebarResizeStart.x, y: sidebarResizeStart.y, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: sidebarResizeStart.x + 24, y: sidebarResizeStart.y, button: "left", buttons: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: sidebarResizeStart.x + 24, y: sidebarResizeStart.y, button: "left", clickCount: 1 });
  const sidebarResizeEnd = await waitFor(() => evaluate("parseFloat(getComputedStyle(document.querySelector('.workspace')).getPropertyValue('--sidebar'))"), (width) => width >= sidebarResizeStart.width + 20, 3000);
  assert.ok(sidebarResizeEnd >= sidebarResizeStart.width + 20, "pointer dragging resizes the sidebar");
  await evaluate("document.querySelector('[data-action=toggle-editor-fullscreen]').click()");
  await waitFor(() => evaluate("Boolean(document.fullscreenElement?.classList.contains('main-column'))"), Boolean, 3000);
  await waitFor(() => evaluate("document.querySelector('[data-action=toggle-editor-fullscreen]').getAttribute('aria-pressed')"), (pressed) => pressed === "true", 3000);
  await evaluate("document.querySelector('[data-action=toggle-editor-fullscreen]').click()");
  await waitFor(() => evaluate("!document.fullscreenElement"), Boolean, 3000);

  const unnamed = await evaluate("[...document.querySelectorAll('button')].filter((button) => !button.hidden && !button.innerText.trim() && !button.getAttribute('aria-label') && !button.title).map((button) => button.outerHTML)");
  assert.deepEqual(unnamed, [], "visible icon buttons have accessible names");

  await evaluate("document.querySelector('[data-action=\"settings\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('#settings-modal').hidden"), Boolean, 3000);
  const settingsAccessibility = await evaluate(`axe.run(document,{runOnly:{type:"tag",values:${JSON.stringify(axeTags)}}}).then(({violations})=>violations.map(({id,impact,help,nodes})=>({id,impact,help,targets:nodes.map(({target})=>target)})))`);
  const seriousSettingsViolations = settingsAccessibility.filter((violation) => ["critical", "serious"].includes(violation.impact));
  assert.deepEqual(seriousSettingsViolations, [], `settings dialog has no critical or serious WCAG violations: ${JSON.stringify(seriousSettingsViolations)}`);
  await evaluate("document.querySelector('#editor-theme').value='light'; document.querySelector('#editor-font-size').value='17'; document.querySelector('#editor-tab-size').value='4'; document.querySelector('#editor-word-wrap').checked=true; document.querySelector('#editor-line-numbers').checked=false; document.querySelector('#workspace-editor-settings').checked=true; document.querySelector('[data-action=\"save-editor-settings\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#editor .cm-editor')?.dataset.theme === 'light' && getComputedStyle(document.querySelector('#editor .cm-scroller')).fontSize === '17px'"), Boolean, 5000);
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent === 'Editor settings applied'"), Boolean, 5000);
  assert.equal(await evaluate("document.querySelector('#editor .cm-content').classList.contains('cm-lineWrapping')"), true, "word wrap preference affects the editor");
  assert.equal(await evaluate("Boolean(document.querySelector('#editor .cm-lineNumbers'))"), false, "line number preference affects the editor gutters");
  await command("Page.reload");
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 20000);
  assert.equal(await evaluate("document.querySelector('#editor .cm-editor')?.dataset.theme"), "light", "theme preference survives a real page reload");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#editor .cm-scroller')).fontSize"), "17px", "font size preference survives a real page reload");
  assert.equal(await evaluate("document.querySelector('#editor .cm-content').classList.contains('cm-lineWrapping')"), true, "word wrap preference survives a real page reload");
  assert.equal(await evaluate("Boolean(document.querySelector('#editor .cm-lineNumbers'))"), false, "line number preference survives a real page reload");
  await evaluate("document.querySelector('[data-action=\"settings\"]')?.click(); document.querySelector('[data-action=\"editor-settings-reset\"]')?.click(); document.querySelector('#workspace-editor-settings').checked=false; document.querySelector('[data-action=\"save-editor-settings\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#editor .cm-editor')?.dataset.theme === 'dark' && Boolean(document.querySelector('#editor .cm-lineNumbers'))"), Boolean, 5000);
  await evaluate("document.querySelector('#shortcut-palette').value='Mod+K'; document.querySelector('#shortcut-palette').dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#shortcut-run').value='Mod+K'; document.querySelector('#shortcut-run').dispatchEvent(new Event('input',{bubbles:true}))");
  assert.match(await evaluate("document.querySelector('#shortcut-status').textContent"), /assigned to both/, "keyboard shortcut conflicts are reported before saving");
  await evaluate("document.querySelector('#shortcut-run').value='Mod+Enter'; document.querySelector('#shortcut-run').dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-action=\"save-shortcuts\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#shortcut-status').textContent"), (message) => message === "Keyboard shortcuts saved.", 3000);
  assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('browser-ide-keyboard-shortcuts'))"), { save: "Mod+S", export: "Mod+Shift+S", search: "Mod+Shift+F", palette: "Mod+K", run: "Mod+Enter", closeTab: "Mod+W" });
  await command("Page.reload");
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 20000);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  await waitFor(() => evaluate("!document.querySelector('#command-palette').hidden"), Boolean, 3000);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await evaluate("document.querySelector('[data-action=\"settings\"]')?.click(); document.querySelector('[data-action=\"shortcuts-reset\"]').click()");
  assert.equal(await evaluate("JSON.parse(localStorage.getItem('browser-ide-keyboard-shortcuts')).palette"), "Mod+P", "shortcut defaults can be restored and persist");
  await evaluate(`(() => {
    const bundle={schema:"browser-ide-settings",version:2,editor:JSON.parse(localStorage.getItem("browser-ide-editor-settings")),shortcuts:JSON.parse(localStorage.getItem("browser-ide-keyboard-shortcuts")),preview:JSON.parse(localStorage.getItem("browser-ide-preview-preferences")),layout:{sidebar:300,right:360,console:240,sidebarCollapsed:false,rightCollapsed:false}};
    bundle.editor.fontSize=16;
    bundle.shortcuts.palette="Mod+J";
    bundle.preview={mode:"custom",width:720,height:900};
    const transfer=new DataTransfer();
    transfer.items.add(new File([JSON.stringify(bundle)],"settings.json",{type:"application/json"}));
    const input=document.querySelector("#settings-import-file");
    input.files=transfer.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent"), (message) => message === "Settings and workspace layout imported and applied", 5000);
  await waitFor(() => evaluate("document.querySelector('#editor .cm-scroller') ? getComputedStyle(document.querySelector('#editor .cm-scroller')).fontSize : null"), (fontSize) => fontSize === "16px", 5000);
  assert.deepEqual(await evaluate("(() => {const scroller=document.querySelector('#editor .cm-scroller');return {fontSize:scroller?getComputedStyle(scroller).fontSize:null,shortcut:JSON.parse(localStorage.getItem('browser-ide-keyboard-shortcuts')).palette,previewWidth:document.querySelector('#preview-frame').style.width,previewMode:document.querySelector('#preview-viewport').value}})()"), { fontSize: "16px", shortcut: "Mod+J", previewWidth: "720px", previewMode: "custom" }, "validated settings import persists and applies editor, shortcut and preview preferences");
  assert.deepEqual(await evaluate("({sidebar:parseFloat(getComputedStyle(document.querySelector('.workspace')).getPropertyValue('--sidebar')),right:parseFloat(getComputedStyle(document.querySelector('.workspace')).getPropertyValue('--right')),console:parseFloat(getComputedStyle(document.querySelector('.main-column')).getPropertyValue('--console-height'))})"), { sidebar: 300, right: 360, console: 240 }, "imported layout preferences are applied to the active project");
  await evaluate("document.querySelector('[data-action=\"export-settings\"]')?.click()");
  const exportedSettings = await waitFor(async () => {
    try { return await readFile(path.join(downloadsPath, "browser-ide-settings.json"), "utf8"); }
    catch { return null; }
  }, Boolean, 5000);
  const settingsBundle = JSON.parse(exportedSettings);
  assert.equal(settingsBundle.schema, "browser-ide-settings", "settings export downloads a versioned JSON bundle");
  assert.equal(settingsBundle.editor.fontSize, 16, "settings export contains the imported editor preferences");
  assert.deepEqual(settingsBundle.layout, { sidebar: 300, right: 360, console: 240, sidebarCollapsed: false, rightCollapsed: false }, "settings export contains the current project layout");
  assert.equal(Object.hasOwn(settingsBundle, "runtimeEndpoint"), false, "settings export excludes remote runtime endpoints");
  await evaluate("document.querySelector('[data-action=\"editor-settings-reset\"]')?.click(); document.querySelector('#workspace-editor-settings').checked=false; document.querySelector('[data-action=\"save-editor-settings\"]')?.click(); document.querySelector('[data-action=\"shortcuts-reset\"]')?.click(); document.querySelector('[data-action=\"reset-preview-viewport\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#editor .cm-editor')?.dataset.theme === 'dark' && Boolean(document.querySelector('#editor .cm-lineNumbers'))"), Boolean, 5000);
  await evaluate("document.querySelector('[data-action=\"close-modal\"]')?.click()");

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
        async isSameEntry(other) { return other === root; },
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
  const importedBinary = await evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const read=tx.objectStore('projects').get(localStorage.getItem('browser-ide-last-project'));read.onsuccess=()=>{const entry=read.result.entries.find((item)=>item.path==='assets/logo.png');resolve(entry.content instanceof Uint8Array?[...entry.content]:null)};read.onerror=()=>reject(read.error)}})`);
  assert.deepEqual(importedBinary, [0, 255, 1], "directory picker imports binary bytes without decoding them as text");
  await evaluate("window.__pickerFixture.getDirectoryHandle('assets').then((folder)=>folder.getFileHandle('logo.png')).then((handle)=>{handle.data=new Uint8Array([9,8,7])}); window.__pickerFixture.getFileHandle('orphan.txt',{create:true}).then((handle)=>{handle.data='keep me';handle.type='text/plain'})");
  await evaluate("window.__confirmMessages=[]; window.confirm=(message)=>{window.__confirmMessages.push(message);return window.__confirmMessages.length>1}; document.querySelector('[data-action=\"save-project\"]')?.click()");
  try { await waitFor(() => evaluate("document.querySelector('#status-message').textContent"), (status) => status.includes("paused for conflicts"), 5000); }
  catch { throw new Error(`Host conflict prompt failed: ${JSON.stringify(await evaluate("({status:document.querySelector('#status-message').textContent,confirmMessages:window.__confirmMessages,output:document.querySelector('#console-output').textContent,workspaceState:window.__appState?.project?.workspaceState,pickerCalls:window.__pickerCalls})"))}`); }
  assert.match(await evaluate("window.__confirmMessages[0]"), /host files differ/i, "changed host-file contents are reported before any write");
  const externalBytes = await evaluate("window.__pickerFixture.getDirectoryHandle('assets').then((folder)=>folder.getFileHandle('logo.png')).then((handle)=>handle.getFile()).then(async(file)=>[...new Uint8Array(await file.arrayBuffer())])");
  assert.deepEqual(externalBytes, [9, 8, 7], "canceling a conflict leaves external host edits intact");
  await evaluate("document.querySelector('[data-action=\"save-project\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent"), (status) => status.includes("Workspace synced to selected folder"), 10000);
  const synced = await evaluate(`(async()=>{const image=await window.__pickerFixture.getDirectoryHandle("assets").then((folder)=>folder.getFileHandle("logo.png")).then((handle)=>handle.getFile()).then((value)=>value.arrayBuffer());const saved=await new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const read=tx.objectStore('projects').get(localStorage.getItem('browser-ide-last-project'));read.onsuccess=()=>resolve(read.result.entries.find((item)=>item.path==='assets/logo.png').content);read.onerror=()=>reject(read.error)}});const orphan=await window.__pickerFixture.getFileHandle("orphan.txt").then((handle)=>handle.getFile()).then((file)=>file.text());return {bytes:[...new Uint8Array(image)],savedType:typeof saved,savedPrefix:typeof saved==='string'?saved.slice(0,8):[...saved.slice(0,8)],savedLength:typeof saved==='string'?saved.length:saved.length,orphan}})()`);
  assert.deepEqual(synced.bytes, [0, 255, 1], `binary data survives browser picker import and folder synchronization; state=${JSON.stringify(synced)}`);
  assert.equal(synced.orphan, "keep me", "untracked host files are never deleted as stale");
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

  await evaluate("document.querySelector('[data-action=\"new-project\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('#new-project-modal').hidden"), Boolean, 3000);
  assert.equal(await evaluate("document.activeElement.id"), "new-project-name", "project template chooser focuses its name field");
  await evaluate("document.querySelector('#project-template').value='c'; document.querySelector('#project-template').dispatchEvent(new Event('change',{bubbles:true}))");
  assert.match(await evaluate("document.querySelector('#project-template-description').textContent"), /remote execution endpoint/i, "remote-only template requirements are explained before creation");
  await createTemplateProject("Browser Qualification", "html");
  await delay(250);
  assert.ok(await evaluate("document.querySelector('#file-tree [data-path=\"src/main.js\"]')"), "HTML template creates a local JavaScript entry file");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click()");
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-editor'))"), Boolean, 5000);
  await replaceEditor('<!doctype html><html><head><title>Qualification Home</title><link rel="stylesheet" href="./style.css"></head><body><h1 id="home">Home page</h1><a id="about-link" href="pages/about.html?tab=team#team">About</a></body></html>');
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent === 'Saved locally'"), Boolean, 10000);
  await createWorkspaceFile("pages/about.html", '<!doctype html><html><head><title>Qualification About</title><link rel="stylesheet" href="../style.css"></head><body><h1 id="team">About page</h1><img id="local-mark" src="../assets/mark.svg"><a id="home-link" href="/index.html?from=about#home">Home</a></body></html>');
  await createWorkspaceFile("assets/mark.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("index.html"), 10000);
  const beforeAboutNavigation = await evaluatePreview("({route:window.__BROWSER_IDE_ROUTE__,href:document.querySelector('#about-link')?.getAttribute('href')||null})");
  assert.deepEqual(beforeAboutNavigation, { route: { path: "index.html", search: "", hash: "" }, href: "pages/about.html?tab=team#team" }, `the active preview frame is the home page before local navigation: ${JSON.stringify(beforeAboutNavigation)}`);
  await evaluate("(()=>{const viewport=document.querySelector('#preview-viewport'); viewport.value='mobile'; viewport.dispatchEvent(new Event('change',{bubbles:true}))})()");
  assert.deepEqual(await evaluate("({mode:document.querySelector('.preview-frame-wrap').dataset.viewport,width:document.querySelector('#preview-frame').style.width,height:document.querySelector('#preview-frame').style.height})"), { mode: "mobile", width: "390px", height: "844px" }, "mobile simulation sets the preview frame's real CSS viewport");
  await evaluate("(()=>{const viewport=document.querySelector('#preview-viewport'); viewport.value='custom'; viewport.dispatchEvent(new Event('change',{bubbles:true})); const width=document.querySelector('#preview-viewport-width'); const height=document.querySelector('#preview-viewport-height'); width.value='640'; height.value='900'; width.dispatchEvent(new Event('change',{bubbles:true}))})()");
  assert.equal(await evaluate("document.querySelector('#preview-frame').style.width"), "640px", "custom preview dimensions affect iframe layout");
  assert.equal(await evaluate("JSON.parse(localStorage.getItem('browser-ide-preview-preferences')).width"), 640, "custom preview dimensions persist locally");
  await evaluate("document.querySelector('[data-action=\"settings\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('#settings-modal').hidden"), Boolean, 3000);
  await evaluate("document.querySelector('[data-action=\"reset-preview-viewport\"]')?.click()");
  assert.equal(await evaluate("document.querySelector('#preview-viewport').value"), "responsive", "settings restore resets the persisted preview viewport");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await waitFor(() => evaluate("document.querySelector('#modal-backdrop').hidden"), Boolean, 3000);
  await evaluatePreview("document.querySelector('#about-link').click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("pages/about.html?tab=team#team"), 10000)
    .catch(async (error) => { const frame = await evaluatePreview("({title:document.title,route:window.__BROWSER_IDE_ROUTE__,href:location.href,link:document.querySelector('#about-link')?.getAttribute('href')||null})").catch((inner) => ({error:inner.message})); throw new Error(`${error.message}; parent=${JSON.stringify(await evaluate("({address:document.querySelector('#preview-address').textContent,output:document.querySelector('#console-output').textContent.slice(-600),status:document.querySelector('#status-message').textContent})"))}; frame=${JSON.stringify(frame)}`); });
  assert.equal(await evaluate("document.querySelector('[data-action=\"preview-back\"]').disabled"), false, "local page navigation enables preview Back");
  const aboutPage = await evaluatePreview("({heading:document.querySelector('h1')?.textContent,imageWidth:document.querySelector('#local-mark')?.naturalWidth,bodyColor:getComputedStyle(document.body).color,route:window.__BROWSER_IDE_ROUTE__})");
  assert.deepEqual(aboutPage, { heading: "About page", imageWidth: 8, bodyColor: "rgb(35, 49, 92)", route: { path: "pages/about.html", search: "?tab=team", hash: "#team" } }, "nested local navigation resolves route state, stylesheet, and SVG asset");
  await evaluate("document.querySelector('[data-action=\"preview-back\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("index.html"), 10000);
  await evaluate("document.querySelector('[data-action=\"preview-forward\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("pages/about.html?tab=team#team"), 10000);
  const beforeRootNavigation = await evaluatePreview("({route:window.__BROWSER_IDE_ROUTE__,href:document.querySelector('#home-link')?.getAttribute('href')||null})");
  assert.deepEqual(beforeRootNavigation, { route: { path: "pages/about.html", search: "?tab=team", hash: "#team" }, href: "/index.html?from=about#home" }, `the active preview frame is the about page before root-relative navigation: ${JSON.stringify(beforeRootNavigation)}`);
  await evaluatePreview("document.querySelector('#home-link').click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("index.html?from=about#home"), 10000)
    .catch(async (error) => { throw new Error(`${error.message}; preview=${JSON.stringify(await evaluate("({address:document.querySelector('#preview-address').textContent,output:document.querySelector('#console-output').textContent.slice(-600),status:document.querySelector('#status-message').textContent})"))}`); });
  assert.equal(await evaluate("document.querySelector('[data-action=\"preview-back\"]').disabled"), false, "root-relative links are included in preview history");
  await evaluate("document.querySelector('[data-action=\"preview-back\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("pages/about.html?tab=team#team"), 10000);
  await evaluate("document.querySelector('[data-action=\"refresh-preview\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("pages/about.html?tab=team#team"), 10000);
  await evaluate("document.querySelector('#preview-viewport').value='responsive'; document.querySelector('#preview-viewport').dispatchEvent(new Event('change',{bubbles:true}))");
  assert.equal(await evaluate("document.querySelector('.preview-frame-wrap').classList.contains('simulated-viewport')"), false, "Responsive mode returns the preview to the panel size");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.js\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').textContent.includes('src/main.js')"), Boolean, 5000);
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "p", code: "KeyP", windowsVirtualKeyCode: 80, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "p", code: "KeyP", windowsVirtualKeyCode: 80, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  await waitFor(() => evaluate("!document.querySelector('#command-palette').hidden && document.querySelector('#command-palette-title').textContent"), (title) => title === "Command Palette", 3000);
  await evaluate("(()=>{const input=document.querySelector('#command-query');input.value='Quick Open File';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-command-id=\"quick-open\"]').click()})()");
  await waitFor(() => evaluate("document.querySelector('#command-palette-title').textContent"), (title) => title === "Quick Open", 3000);
  await evaluate("(()=>{const input=document.querySelector('#command-query');input.value='src/main.js';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-command-id=\"file:src/main.js\"]').click()})()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').textContent.includes('src/main.js')"), Boolean, 5000);
  assert.equal(await evaluate("document.querySelector('#command-palette').hidden"), true, "Quick Open closes after a workspace file is selected");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.js\"]')?.click()");
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-editor'))"), Boolean, 10000);
  await delay(120);
  await replaceEditor("con");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  const completions = await waitFor(() => evaluate("document.querySelector('.cm-tooltip-autocomplete')?.innerText"), (text) => text?.includes("const"), 3000);
  assert.match(completions, /const/, "JavaScript editor displays language-aware keyword completions");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await replaceEditor('console.log("Hello from your new project!");');
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  try { await waitFor(() => evaluate("document.querySelector('#console-output').textContent.includes('Hello from your new project!')"), Boolean, 10000); }
  catch { throw new Error(`JavaScript run failed: ${await evaluate("document.querySelector('#runtime-label').textContent + ' | ' + document.querySelector('#console-output').textContent")}`); }
  assert.match(await evaluate("document.querySelector('#console-output').textContent"), /exited with code 0/);
  await evaluate("document.querySelector('#stdin-input').value='first line\\nsecond line'");
  await replaceEditor("console.log(readLine()); console.log(readLine());");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').textContent.includes('second line')"), Boolean, 10000);
  assert.match(await evaluate("document.querySelector('#console-output').textContent"), /first line[\s\S]*second line[\s\S]*exited with code 0/, "JavaScript worker consumes multiple lines of program input");
  await evaluate("document.querySelector('#stdin-input').value=''");
  await replaceEditor("const answer = await readLine(); console.log('interactive ' + answer);");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent"), (label) => label.startsWith("Running main.js"), 5000);
  await evaluate("document.querySelector('#stdin-input').value='sent while running'; document.querySelector('[data-action=\"send-stdin\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').textContent.includes('interactive sent while running')"), Boolean, 10000);
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent === 'Ready'"), Boolean, 10000);
  await evaluate("document.querySelector('[data-console-tab=\"terminal\"]').click()");
  assert.match(await evaluate("document.querySelector('#terminal-history').textContent"), /interactive sent while running[\s\S]*Process exited with code 0/, "execution stdout and status persist in the active terminal session");
  await evaluate("document.querySelector('[data-console-tab=\"output\"]').click()");
  await replaceEditor("throw new Error('browser qualification failure');");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#console-output').textContent.includes('exited with code 1')"), Boolean, 10000);
  await evaluate("document.querySelector('[data-console-tab=\"problems\"]')?.click()");
  assert.match(await evaluate("document.querySelector('#problems-output').textContent"), /browser qualification failure/);
  await evaluate("document.querySelector('[data-console-tab=\"output\"]')?.click()");
  await replaceEditor('for (let index = 0; index < 1000; index += 1) console.error("x".repeat(2048));');
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent"), (label) => label === "Exit 1", 10000);
  const outputFlood = await evaluate("({outputLines:document.querySelectorAll('#console-output .console-line').length,problemLines:document.querySelectorAll('#runtime-problems .console-line.error').length,output:document.querySelector('#console-output').textContent})");
  assert.ok(outputFlood.outputLines <= 400, `console output flood remains bounded: ${JSON.stringify(outputFlood)}`);
  assert.ok(outputFlood.problemLines <= 200, `runtime problem flood remains bounded: ${JSON.stringify(outputFlood)}`);
  assert.match(outputFlood.output, /Output limit reached/, "JavaScript console.error output shares the runtime byte limit");
  assert.match(outputFlood.output, /Older output was omitted/, "the console explains when its retained history is capped");

  await replaceEditor("while (true) {}");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('[data-action=\"stop-run\"]').hidden"), Boolean, 5000);
  await evaluate("document.querySelector('[data-action=\"stop-run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent === 'Stopped'"), Boolean, 5000);

  await evaluate("document.querySelector('#stdin-input').value=''");
  await replaceEditor('console.log("Hello from your new project!");');

  await evaluate("window.prompt=()=> 'src/loop.py'; document.querySelector('[data-action=\"new-file\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#current-language').textContent"), (language) => language === "Python", 10000);
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-content'))"), Boolean, 10000);
  await replaceEditor("while True:\n    pass\n");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  const pythonStart = await waitFor(() => evaluate("({label:document.querySelector('#runtime-label').textContent,output:document.querySelector('#console-output').textContent})"), (result) => result.label.startsWith("Running Python:") || result.label.startsWith("Exit "), 60000);
  assert.ok(pythonStart.label.startsWith("Running Python:"), `Python worker failed before running: ${pythonStart.label} | ${pythonStart.output}`);
  assert.equal(await evaluate("Boolean(document.querySelector('#editor .cm-editor'))"), true, "Python execution in a worker leaves the editor responsive");
  await evaluate("document.querySelector('[data-action=\"stop-run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent === 'Stopped'"), Boolean, 5000);

  await evaluate("window.prompt=()=> 'src/helper.py'; document.querySelector('[data-action=\"new-file\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#current-language').textContent"), (language) => language === "Python", 10000);
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-content'))"), Boolean, 10000);
  await replaceEditor("value = 42\n");
  await evaluate("window.prompt=()=> 'src/main.py'; document.querySelector('[data-action=\"new-file\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#current-language').textContent"), (language) => language === "Python", 10000);
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-content'))"), Boolean, 10000);
  await replaceEditor("from helper import value\nprint(value)\n");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  const pythonResult = await waitFor(() => evaluate("({label:document.querySelector('#runtime-label').textContent,output:document.querySelector('#console-output').textContent})"), (result) => result.output.includes("exited with code 0") || result.label.startsWith("Exit "), 60000);
  assert.ok(pythonResult.output.includes("exited with code 0"), `Python worker did not run the multi-file program: ${pythonResult.label} | ${pythonResult.output}`);
  assert.match(await evaluate("document.querySelector('#console-output').textContent"), /42/, "Python imports a sibling workspace module after a canceled infinite loop");

  await evaluate("document.querySelector('[data-right-tab=\"runtime\"]')?.click(); document.querySelector('[data-action=\"python-list-packages\"]')?.click()");
  const packageIndex = await waitFor(() => evaluate("document.querySelector('#python-package-output').textContent"), (message) => message.startsWith("Found ") || message.includes("Could not load"), 30000);
  assert.match(packageIndex, /^Found \d+ packages/, `supported Pyodide package discovery failed: ${packageIndex}`);
  await evaluate("document.querySelector('#python-package-source').value='micropip'; document.querySelector('#python-package-name').value='more-itertools==10.5.0'; document.querySelector('[data-action=\"python-add-package\"]')?.click()");
  const packageInstall = await waitFor(() => evaluate("({status:document.querySelector('#python-package-output').textContent,label:document.querySelector('#runtime-label').textContent,requirements:document.querySelector('#python-package-list').textContent})"), (result) => result.status.includes("Installed and pinned more-itertools==10.5.0") || result.label.includes("install failed") || result.status.includes("canceled"), 180000);
  assert.ok(packageInstall.status.includes("Installed and pinned more-itertools==10.5.0"), `micropip package installation failed: ${packageInstall.status}`);
  assert.match(packageInstall.requirements, /more-itertools==10\.5\.0/);
  const cachedPackageResources = await evaluate("caches.open('browser-ide-external').then(async(cache)=>(await cache.keys()).map((request)=>request.url))");
  assert.ok(cachedPackageResources.some((url) => url.includes("cdn.jsdelivr.net/pyodide/v0.26.2/full/micropip-0.6.0-py3-none-any.whl")), "optional Pyodide package wheels are cached after use");
  assert.ok(cachedPackageResources.some((url) => url.includes("more_itertools")), "the micropip wheel is cached by the service worker when the package source permits it");
  const packageWorkspace = await evaluate(`new Promise((resolve,reject)=>{const projectId=localStorage.getItem('browser-ide-last-project');const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('settings','readonly');const read=tx.objectStore('settings').get('browser-ide-workspace-state:'+projectId);read.onsuccess=()=>resolve({projectId,packages:read.result?.value?.pythonPackages});read.onerror=()=>reject(read.error)}})`);
  const pythonPackageWorkspaceId = packageWorkspace.projectId;
  assert.deepEqual(packageWorkspace.packages, [{ name: "more-itertools==10.5.0", source: "micropip" }], "Python package requirements persist in the active workspace");

  await evaluate("document.querySelector('[data-panel=\"explorer\"]')?.click(); document.querySelector('#file-tree .tree-row[data-path=\"src/main.py\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#current-language').textContent === 'Python'"), Boolean, 10000);
  await replaceEditor("while True:\n    pass\n");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent.startsWith('Running Python:')"), Boolean, 30000);
  await evaluate("document.querySelector('[data-action=\"stop-run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#runtime-label').textContent === 'Stopped'"), Boolean, 5000);
  await replaceEditor("import more_itertools\nprint(list(more_itertools.windowed([1, 2, 3], 2)))\n");
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  const restoredPackage = await waitFor(() => evaluate("({label:document.querySelector('#runtime-label').textContent,output:document.querySelector('#console-output').textContent})"), (result) => result.output.includes("(1, 2)") || result.label.startsWith("Exit "), 120000);
  assert.match(restoredPackage.output, /\(1, 2\).+\(2, 3\)/, `pinned micropip package did not restore in a fresh worker: ${restoredPackage.label} | ${restoredPackage.output}`);

  await evaluate(`document.querySelector('[data-right-tab="runtime"]')?.click(); const endpoint=document.querySelector('#runtime-endpoint'); endpoint.value='http://127.0.0.1:${server.address().port}/executor'; endpoint.dispatchEvent(new Event('input',{bubbles:true})); const catalog=document.querySelector('#runtime-catalog-endpoint'); catalog.value='http://127.0.0.1:${server.address().port}/runtimes'; catalog.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-action="save-runtime"]')?.click(); document.querySelector('[data-action="discover-runtimes"]')?.click()`);
  await waitFor(() => evaluate("document.querySelector('#runtime-discovery-status').textContent"), (status) => status.includes("Connected to"), 5000);
  assert.deepEqual(runtimeDiscoveryRequests, [{ method: "GET", url: "/runtimes" }], "runtime discovery uses an explicit GET request without project files");
  await evaluate("document.querySelector('#pwa-storage-refresh').click()");
  await waitFor(() => evaluate("document.querySelector('#pwa-storage-status').textContent"), (status) => status.includes("app shell") && status.includes("origin storage"), 5000);
  await evaluate("window.axe ? Promise.resolve() : new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/axe-core.js';script.onload=resolve;script.onerror=()=>reject(new Error('Could not reload axe-core for the runtime accessibility audit'));document.head.append(script)})");
  const runtimeAccessibility = await evaluate(`axe.run(document,{runOnly:{type:"tag",values:${JSON.stringify(axeTags)}}}).then(({violations})=>violations.map(({id,impact,help,nodes})=>({id,impact,help,targets:nodes.map(({target,failureSummary,any})=>({target,failureSummary,checks:any?.map(({data})=>data)}))})))`);
  const seriousRuntimeViolations = runtimeAccessibility.filter((violation) => ["critical", "serious"].includes(violation.impact));
  assert.deepEqual(seriousRuntimeViolations, [], `runtime and offline controls have no critical or serious WCAG violations: ${JSON.stringify(seriousRuntimeViolations)}`);
  assert.match(await evaluate("document.querySelector('#pwa-install-status').textContent"), /browser|installed/i, "install controls report actual browser availability or guidance");
  await evaluate("const language=document.querySelector('#runtime-language'); language.value='c'; language.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('#runtime-version').value='1.2.3'; document.querySelector('[data-action=\"save-runtime\"]')?.click()");
  assert.equal(await evaluate("[...document.querySelector('#runtime-version-options').options].some((option)=>option.value==='1.2.3')"), true, "provider versions populate the selected language suggestions");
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
  assert.equal(remoteRequests[0].version, "1.2.3", "the discovered provider version reaches the execution request");
  assert.equal(remoteRequests[0].files[0].name, "examples/main.c");
  assert.match(remoteRequests[0].files[0].content, /puts\("fixture"\)/);
  await evaluate("document.querySelector('[data-action=\"toggle-preview-panel\"]')?.click()");
  assert.equal(await evaluate("document.querySelector('.right-panel').classList.contains('mobile-open')"), false, "the runtime panel can be dismissed before returning to the editor");

  await evaluate("document.querySelector('[data-panel=\"search\"]')?.click(); const q=document.querySelector('#search-query'); q.value='Hello from your new project'; q.dispatchEvent(new Event('input',{bubbles:true}))");
  await delay(100);
  assert.ok(await evaluate("document.querySelectorAll('#search-results .search-result').length") > 0, "workspace search returns project matches");
  assert.match(await evaluate("document.querySelector('#search-summary').textContent"), /\d+ match(?:es)? in \d+ files?/i, "workspace search reports exact occurrence and file totals");
  await evaluate("document.querySelector('#search-replace').value='Hello from the browser'; document.querySelector('[data-action=\"replace-search\"]').click()");
  assert.ok(await evaluate("!document.querySelector('#replace-preview').hidden && document.querySelector('#replace-preview-list').textContent.includes('src/main.js')"), "workspace replacement shows affected files before modifying them");
  await evaluate("document.querySelector('[data-action=\"apply-search-replace\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#undo-workspace-replace').hidden === false && document.querySelectorAll('#search-results .search-result').length === 0"), Boolean, 5000);
  await evaluate("document.querySelector('#undo-workspace-replace').click()");
  await waitFor(() => evaluate("document.querySelectorAll('#search-results .search-result').length > 0"), Boolean, 5000);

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
  await waitFor(() => evaluate("!document.querySelector('#dirty-indicator').hidden"), (dirty) => !dirty, 5000);
  const originalProjectId = await evaluate("localStorage.getItem('browser-ide-last-project')");
  const secondTarget = await openExtraPage(debugPort, url);
  const secondPage = secondTarget.page;
  extraPages.push(secondTarget);
  await secondPage.evaluate("document.querySelector('[data-panel=\"explorer\"]')?.click(); document.querySelector('#file-tree .tree-row[data-path=\"src/main.js\"]')?.click()");
  await waitFor(() => secondPage.evaluate("Boolean(document.querySelector('.cm-content'))"), Boolean, 10000);

  await replaceEditor("const tabEdit = 'tab one persisted';\n");
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent === 'Saved locally' && document.querySelector('#dirty-indicator').hidden"), Boolean, 10000);
  await secondPage.replaceEditor("const tabEdit = 'tab two conflicting';\n");
  await waitFor(() => secondPage.evaluate("!document.querySelector('#conflict-save-copy').hidden"), Boolean, 15000);
  assert.match(await secondPage.evaluate("document.querySelector('#status-message').textContent"), /changed in another tab/);
  const originalText = await secondPage.evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const read=tx.objectStore('projects').get('${originalProjectId}');read.onsuccess=()=>resolve(read.result.entries.find((entry)=>entry.path==='src/main.js').content);read.onerror=()=>reject(read.error)}})`);
  assert.match(originalText, /tab one persisted/, "the first live tab's write remains in the project");
  assert.doesNotMatch(originalText, /tab two conflicting/, "the stale live tab cannot overwrite the first tab");
  await secondPage.evaluate("document.querySelector('#conflict-save-copy').click()");
  await waitFor(() => secondPage.evaluate("document.querySelector('#status-message').textContent.includes('separate project')"), Boolean, 10000);
  const recoveryProjectId = await secondPage.evaluate("localStorage.getItem('browser-ide-last-project')");
  assert.notEqual(recoveryProjectId, originalProjectId, "conflicting edits are kept under a distinct project id");
  const copyText = await secondPage.evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const read=tx.objectStore('projects').get('${recoveryProjectId}');read.onsuccess=()=>resolve(read.result.entries.find((entry)=>entry.path==='src/main.js').content);read.onerror=()=>reject(read.error)}})`);
  assert.match(copyText, /tab two conflicting/, "the second tab's edits are retained in the conflict copy");

  await secondPage.replaceEditor("const crashRecovery = 'recovered after closing the tab';\n");
  await waitFor(() => secondPage.evaluate(`Object.keys(localStorage).some((key)=>key.startsWith('browser-ide-recovery:${recoveryProjectId}:'))`), Boolean, 5000);
  const beforeCrash = await secondPage.evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction(['projects','recovery'],'readonly');const projectRequest=tx.objectStore('projects').get('${recoveryProjectId}');let project;let recoveries;projectRequest.onsuccess=()=>project=projectRequest.result;const recoveryRequest=tx.objectStore('recovery').getAll();recoveryRequest.onsuccess=()=>recoveries=recoveryRequest.result;tx.oncomplete=()=>resolve({source:project.entries.find((entry)=>entry.path==='src/main.js').content,revision:project.workspaceState.recoveryRevision,recovery:recoveries.find((item)=>item.projectId==='${recoveryProjectId}')?.revision})}})`);
  assert.match(beforeCrash.source, /tab two conflicting/, "the unsaved edit has not reached the primary project before the crash");
  assert.ok(beforeCrash.recovery > beforeCrash.revision, "the recovery journal is newer than the primary project");
  // Crash the renderer without awaiting the Page.crash protocol response; that
  // response can be lost when Chromium terminates the renderer.
  secondTarget.socket.send(JSON.stringify({ id: 999, method: "Page.crash", params: {} }));
  await delay(80);
  await browserControl.command("Target.closeTarget", { targetId: secondTarget.targetId });
  secondTarget.socket.close();
  extraPages.splice(extraPages.indexOf(secondTarget), 1);
  const recoveryTarget = await openExtraPage(debugPort, url);
  extraPages.push(recoveryTarget);
  const recoveryPage = recoveryTarget.page;
  try { await waitFor(() => recoveryPage.evaluate("!document.querySelector('#recovery-modal').hidden"), Boolean, 10000); }
  catch {
    const recoveryState = await recoveryPage.evaluate(`(async()=>{const projectId=localStorage.getItem('browser-ide-last-project');const data=await new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction(['projects','recovery'],'readonly');const projectRequest=tx.objectStore('projects').get(projectId);let project;let recoveries;projectRequest.onsuccess=()=>project=projectRequest.result;const recoveryRequest=tx.objectStore('recovery').getAll();recoveryRequest.onsuccess=()=>recoveries=recoveryRequest.result;tx.oncomplete=()=>resolve({project,recoveries});tx.onerror=()=>reject(tx.error)}});return {keys:Object.keys(localStorage).filter((key)=>key.startsWith('browser-ide-recovery:')),projectId,workspaceState:data.project.workspaceState,source:data.project.entries.find((entry)=>entry.path==='src/main.js').content,recoveries:data.recoveries.map((item)=>({key:item.key,tabId:item.tabId,revision:item.revision,baseUpdatedAt:item.baseUpdatedAt,projectId:item.projectId})),modalHidden:document.querySelector('#recovery-modal').hidden,status:document.querySelector('#status-message').textContent}})()`);
    throw new Error(`Recovery UI did not appear: ${JSON.stringify(recoveryState)}`);
  }
  assert.match(await recoveryPage.evaluate("document.querySelector('#recovery-project-name').textContent"), /Browser Qualification/);
  await recoveryPage.evaluate("document.querySelector('[data-action=\"recovery-restore\"]').click()");
  try { await waitFor(() => recoveryPage.evaluate("document.querySelector('#editor .cm-content')?.textContent.includes('recovered after closing the tab')"), Boolean, 10000); }
  catch {
    const restoredState = await recoveryPage.evaluate(`(async()=>{const projectId=localStorage.getItem('browser-ide-last-project');const request=indexedDB.open('browser-ide-store');const project=await new Promise((resolve,reject)=>{request.onerror=()=>reject(request.error);request.onsuccess=()=>{const read=request.result.transaction('projects','readonly').objectStore('projects').get('${recoveryProjectId}');read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error)}});return {activeProjectId:projectId,source:project.entries.find((entry)=>entry.path==='src/main.js').content,editor:document.querySelector('#editor .cm-content')?.textContent,modalHidden:document.querySelector('#recovery-modal').hidden,status:document.querySelector('#status-message').textContent,console:document.querySelector('#console-output').textContent}})()`);
    throw new Error(`Recovery action did not restore the source: ${JSON.stringify(restoredState)}`);
  }
  const recoveredText = await recoveryPage.evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const read=tx.objectStore('projects').get('${recoveryProjectId}');read.onsuccess=()=>resolve(read.result.entries.find((entry)=>entry.path==='src/main.js').content);read.onerror=()=>reject(read.error)}})`);
  assert.match(recoveredText, /recovered after closing the tab/, "crash recovery restores the complete unsaved source");

  await recoveryPage.evaluate("document.querySelector('[data-console-tab=terminal]').click(); document.querySelector('#terminal-input').value='mkdir terminal-session-a'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => recoveryPage.evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes("created directory terminal-session-a"), 5000);
  await recoveryPage.evaluate("document.querySelector('#terminal-input').value='cd terminal-session-a'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})); document.querySelector('#terminal-input').value='pwd'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => recoveryPage.evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes("/terminal-session-a"), 5000);
  const firstTerminalId = await recoveryPage.evaluate("document.querySelector('#terminal-session-tabs [role=tab]').dataset.sessionId");
  await recoveryPage.evaluate("document.querySelector('[data-action=terminal-new-session]').click(); document.querySelector('#terminal-input').value='pwd'; document.querySelector('#terminal-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");
  await waitFor(() => recoveryPage.evaluate("document.querySelector('#terminal-history').innerText"), (text) => text.includes('/ $ pwd') && text.trim().endsWith('/'), 5000);
  await recoveryPage.evaluate("document.querySelector('#terminal-input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}))");
  assert.equal(await recoveryPage.evaluate("document.querySelector('#terminal-input').value"), "pwd", "terminal command history is available by keyboard");
  await recoveryPage.evaluate("document.querySelector('#terminal-search').value='pwd'; document.querySelector('#terminal-search').dispatchEvent(new Event('input',{bubbles:true}))");
  assert.match(await recoveryPage.evaluate("document.querySelector('#terminal-history').innerText"), /pwd/, "terminal transcript search filters the active session");
  const layoutBefore = await recoveryPage.evaluate("({sidebar:parseFloat(getComputedStyle(document.querySelector('.workspace')).getPropertyValue('--sidebar')),console:parseFloat(getComputedStyle(document.querySelector('.main-column')).getPropertyValue('--console-height'))})");
  await recoveryPage.evaluate("for(const name of ['sidebar','console']){const handle=document.querySelector('[data-resize='+name+']');handle.dispatchEvent(new KeyboardEvent('keydown',{key:name==='sidebar'?'ArrowRight':'ArrowDown',bubbles:true}))}");
  const layoutAfter = await recoveryPage.evaluate("({sidebar:parseFloat(getComputedStyle(document.querySelector('.workspace')).getPropertyValue('--sidebar')),console:parseFloat(getComputedStyle(document.querySelector('.main-column')).getPropertyValue('--console-height'))})");
  assert.equal(layoutAfter.sidebar, layoutBefore.sidebar + 10, "keyboard resizing changes the sidebar width");
  assert.equal(layoutAfter.console, layoutBefore.console - 10, "keyboard resizing changes the terminal height within its bounds");
  await delay(700);
  const terminalVerifyTarget = await openExtraPage(debugPort, url);
  extraPages.push(terminalVerifyTarget);
  const terminalVerifyPage = terminalVerifyTarget.page;
  await waitFor(() => terminalVerifyPage.evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 15000);
  assert.equal(await terminalVerifyPage.evaluate("document.querySelectorAll('#terminal-session-tabs [role=tab]').length"), 2, "multiple virtual terminal sessions persist across browser tabs");
  assert.match(await terminalVerifyPage.evaluate("document.querySelector('#terminal-history').innerText"), /pwd/, "session output persists across browser tabs");
  const restoredLayout = await terminalVerifyPage.evaluate("({sidebar:parseFloat(getComputedStyle(document.querySelector('.workspace')).getPropertyValue('--sidebar')),console:parseFloat(getComputedStyle(document.querySelector('.main-column')).getPropertyValue('--console-height'))})");
  assert.deepEqual(restoredLayout, layoutAfter, "resized panel layout restores in another browser tab");
  await terminalVerifyPage.evaluate(`document.querySelector('#terminal-session-tabs [data-session-id="${firstTerminalId}"]').click()`);
  assert.match(await terminalVerifyPage.evaluate("document.querySelector('#terminal-prompt').textContent"), /terminal-session-a/, "each persisted terminal retains its own virtual working directory");
  await browserControl.command("Target.closeTarget", { targetId: terminalVerifyTarget.targetId });
  terminalVerifyTarget.socket.close();
  extraPages.splice(extraPages.indexOf(terminalVerifyTarget), 1);

  await evaluate(`document.querySelector('#file-tree .tree-row[data-path="src/main.js"]')?.click()`);
  await delay(120);
  await replaceEditor(`var total = 1;
total = total + 1;
console.log(total);
`);
  assert.match(await evaluate("document.querySelector('#editor .cm-content').innerText"), /var total = 1;[\s\S]*console\.log\(total\)/, "debugger qualification edits the intended JavaScript file");
  const breakpointPoint = await evaluate("(() => { const gutter=document.querySelector('.cm-breakpoint-gutter'); const line=document.querySelectorAll('#editor .cm-content .cm-line')[1]; if(!gutter||!line) return {gutter:Boolean(gutter),line:Boolean(line),html:document.querySelector('#editor').innerHTML.slice(0,1000)}; const g=gutter.getBoundingClientRect(); const r=line.getBoundingClientRect(); return {x:g.left+1,y:r.top+r.height/2}; })()");
  assert.ok(Number.isFinite(breakpointPoint?.x), `CodeMirror renders a clickable breakpoint gutter: ${JSON.stringify(breakpointPoint)}`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: breakpointPoint.x, y: breakpointPoint.y, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: breakpointPoint.x, y: breakpointPoint.y, button: "left", clickCount: 1 });
  await delay(100);
  const breakpointState = await evaluate("({dots:document.querySelectorAll('.cm-breakpoint-dot').length,status:document.querySelector('#status-message').textContent,target:document.elementFromPoint(" + breakpointPoint.x + "," + breakpointPoint.y + ")?.outerHTML?.slice(0,240),gutter:document.querySelector('.cm-breakpoint-gutter')?.outerHTML,layout:(()=>{const rect=(selector)=>{const e=document.querySelector(selector);const r=e?.getBoundingClientRect();return r&&{left:r.left,width:r.width,top:r.top,height:r.height,scrollLeft:e.scrollLeft,clientWidth:e.clientWidth}};return {workspace:getComputedStyle(document.querySelector('.workspace')).gridTemplateColumns,main:rect('.main-column'),stage:rect('.editor-stage'),editor:rect('#editor'),cm:rect('.cm-editor'),scroller:rect('.cm-scroller'),gutters:rect('.cm-gutters'),sidebar:rect('.sidebar'),splitter:rect('[data-resize=sidebar]'),gutter:rect('.cm-breakpoint-gutter')}})()})");
  assert.equal(breakpointState.dots, 1, `gutter click installs a visible breakpoint: ${JSON.stringify({ breakpointPoint, breakpointState })}`);
  await evaluate(`document.querySelector('[data-action="debug-start"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:1:"), 10000);
  await evaluate(`document.querySelector('[data-action="debug-step-over"]').click()`);
  try { await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:2:") && text.includes("breakpoint"), 10000); }
  catch { throw new Error(`Debugger breakpoint pause failed: ${JSON.stringify(await evaluate("({location:document.querySelector('#debug-location').textContent,variables:document.querySelector('#debug-variables').innerText,stack:document.querySelector('#debug-call-stack').innerText,console:document.querySelector('#console-output').innerText,editor:document.querySelector('#editor .cm-content').innerText,markers:[...document.querySelectorAll('.cm-breakpoint-dot')].map((item)=>({parent:item.parentElement?.textContent,line:item.parentElement?.style.cssText}))})"))}`); }
  assert.equal(await evaluate("[...document.querySelectorAll('#debug-variables dt')].find((item)=>item.textContent==='total')?.nextElementSibling?.textContent"), "1", "paused variables reflect real interpreter state at a breakpoint");
  await evaluate(`document.querySelector('[data-action="debug-step-over"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:3:"), 10000);
  assert.equal(await evaluate("[...document.querySelectorAll('#debug-variables dt')].find((item)=>item.textContent==='total')?.nextElementSibling?.textContent"), "2", "step over executes the assignment before pausing at the next statement");
  await evaluate(`document.querySelector('[data-action="debug-resume"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Execution completed"), 10000);
  assert.match(await evaluate("document.querySelector('#console-output').textContent"), /2/, "resume completes the interpreted code and reports its output");

  await replaceEditor("function increment(value) {\n  return value + 1;\n}\nvar total = increment(1);\nconsole.log(total);\n");
  await evaluate("document.querySelector('[data-action=\"debug-start\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:1:"), 10000)
    .catch(async () => { throw new Error(`Debugger step-into setup failed: ${JSON.stringify(await evaluate("({source:document.querySelector('#editor .cm-content').innerText,location:document.querySelector('#debug-location').textContent,status:document.querySelector('#status-message').textContent,runtime:document.querySelector('#runtime-label').textContent,callStack:document.querySelector('#debug-call-stack').innerText,output:document.querySelector('#console-output').innerText})"))}`); });
  await evaluate("document.querySelector('[data-action=\"debug-step-over\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:4:"), 10000);
  await evaluate("document.querySelector('[data-action=\"debug-step-into\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:2:"), 10000);
  assert.match(await evaluate("document.querySelector('#debug-call-stack').innerText"), /increment/, "step into enters the actual function frame");
  await evaluate("document.querySelector('[data-action=\"debug-step-out\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:4:"), 10000);
  assert.doesNotMatch(await evaluate("document.querySelector('#debug-call-stack').innerText"), /increment/, "step out returns to the caller frame");
  await evaluate("document.querySelector('[data-action=\"debug-resume\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Execution completed"), 10000);

  await replaceEditor("throw new Error('debug exception check');\n");
  await evaluate(`document.querySelector('[data-action="debug-start"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:1:"), 10000);
  await evaluate(`document.querySelector('[data-action="debug-resume"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("debug exception check"), 10000);
  assert.match(await evaluate("document.querySelector('#console-output').textContent"), /debug exception check/, "interpreter exceptions are reported with source context");

  await replaceEditor("while (true) {}\n");
  await evaluate(`document.querySelector('[data-action="debug-start"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:1:"), 10000);
  await evaluate(`document.querySelector('[data-action="debug-resume"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Running in isolated interpreter"), 5000);
  await evaluate(`document.querySelector('[data-action="debug-pause"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:1:"), 5000);
  await evaluate(`document.querySelector('[data-action="debug-stop"]').click()`);
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text === "Debugging stopped.", 5000);
  assert.equal(await evaluate(`document.querySelector('[data-action="debug-stop"]').disabled`), true, "terminating debug execution cleans up its worker and controls");

  await createWorkspaceFile("src/debug-modern.ts", [
    "export interface Person { name: string }",
    "export const person: Person = { name: 'Ada' };",
    "export function greet(value: Person | null) {",
    "  const who = value?.name ?? 'guest';",
    "  return `Hello ${who}`;",
    "}",
    "const message = greet(person);",
    "console.log(message);"
  ].join("\n"));
  const tsBreakpoint = await evaluate("(() => {const gutter=document.querySelector('.cm-breakpoint-gutter');const line=document.querySelectorAll('#editor .cm-content .cm-line')[3];const g=gutter?.getBoundingClientRect();const r=line?.getBoundingClientRect();return g&&r?{x:g.left+1,y:r.top+r.height/2}:null})()");
  assert.ok(Number.isFinite(tsBreakpoint?.x), "TypeScript debugger source renders a breakpoint gutter");
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: tsBreakpoint.x, y: tsBreakpoint.y, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: tsBreakpoint.x, y: tsBreakpoint.y, button: "left", clickCount: 1 });
  assert.equal(await evaluate("document.querySelectorAll('.cm-breakpoint-dot').length"), 1, "TypeScript source breakpoint is set on original line 4");
  await evaluate("document.querySelector('[data-action=\"debug-start\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/debug-modern.ts:"), 10000);
  await evaluate("document.querySelector('[data-action=\"debug-resume\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/debug-modern.ts:4:") && text.includes("breakpoint"), 10000);
  assert.match(await evaluate("document.querySelector('#debug-call-stack').innerText"), /greet/, "TypeScript source map retains the real function call frame");
  assert.equal(await evaluate("[...document.querySelectorAll('#debug-variables dt')].find((item)=>item.textContent==='value')?.nextElementSibling?.textContent"), '{"name":"Ada"}', "modern TypeScript debugger inspects function locals");
  await evaluate("document.querySelector('[data-action=\"debug-step-over\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/debug-modern.ts:5:"), 10000);
  assert.equal(await evaluate("[...document.querySelectorAll('#debug-variables dt')].find((item)=>item.textContent==='who')?.nextElementSibling?.textContent"), "Ada", "step-over reports the TypeScript local after execution");
  await evaluate("document.querySelector('[data-action=\"debug-resume\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Execution completed"), 10000);
  assert.match(await evaluate("document.querySelector('#console-output').textContent"), /Hello Ada/, "modern TypeScript debugger executes compiler output in the isolated interpreter");

  await createTemplateProject("React Qualification", "react");
  await evaluate("window.__previewMessages=[]; window.__previewLoads=0; addEventListener('message',event=>window.__previewMessages.push(event.data)); document.querySelector('#preview-frame').addEventListener('load',()=>window.__previewLoads++)");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  try { await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("index.html"), 15000); }
  catch {
    const snapshot = await evaluate("({status:document.querySelector('#status-message').textContent,runtime:document.querySelector('#runtime-label').textContent,address:document.querySelector('#preview-address').textContent,output:document.querySelector('#console-output').innerText,loads:window.__previewLoads,messages:window.__previewMessages,srcdoc:document.querySelector('#preview-frame').srcdoc.slice(0,700)})");
    let frameState = null;
    try {
      const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json());
      const frameTarget = targets.find((target) => target.type === "iframe" && target.parentId === page.id);
      if (frameTarget) {
        const framePage = await Promise.race([
          connectToCdp(frameTarget.webSocketDebuggerUrl, browserErrors),
          delay(4000).then(() => { throw new Error("Timed out connecting to preview frame debugger."); })
        ]);
        try {
          await Promise.race([
            framePage.command("Runtime.enable"),
            delay(4000).then(() => { throw new Error("Timed out enabling preview frame debugging."); })
          ]);
          frameState = await Promise.race([
            framePage.evaluate("({title:document.title,ready:document.readyState,text:document.body?.innerText,origin:location.origin,scripts:[...document.scripts].map(script=>({type:script.type,src:script.src,length:script.textContent.length}))})"),
            delay(4000).then(() => { throw new Error("Timed out reading preview frame state."); })
          ]);
        } finally { framePage.socket.close(); }
      } else frameState = { error: "No preview frame target was available." };
    } catch (error) { frameState = { error: error.message || String(error) }; }
    const screenshot = await command("Page.captureScreenshot", { format: "png" });
    await writeFile("/tmp/browser-ide-react-qualification.png", Buffer.from(screenshot.data, "base64"));
    throw new Error(`React preview did not report readiness: ${JSON.stringify({ snapshot, frameState })} ${browserErrors.join("; ")}`);
  }
  let reactRender;
  try { reactRender = await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("React is running") && output.includes("Clicks: 0"), 15000); }
  catch { throw new Error(`React framework output did not arrive: ${JSON.stringify(await evaluate("({status:document.querySelector('#status-message').textContent,runtime:document.querySelector('#runtime-label').textContent,output:document.querySelector('#console-output').innerText,preview:document.querySelector('#preview-frame').srcdoc.slice(-700)})"))} ${browserErrors.join("; ")}`); }
  assert.match(reactRender, /Session [a-zA-Z0-9_-]+/, "the React JSX project resolves the local NanoID package");
  await clickPreviewAtAppButton();
  const reactInteraction = await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Clicks: 1"), 5000);
  assert.match(reactInteraction, /Clicks: 1/, "the multi-file React JSX app responds to a real preview-frame click");

  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await command("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await delay(80);
  await createTemplateProject("Vue Qualification", "vue");
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"index.html\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#preview-address').textContent"), (address) => address.includes("index.html"), 15000);
  await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Vue is running") && output.includes("Clicks: 0"), 15000);
  await clickPreviewAtAppButton();
  const vueInteraction = await waitFor(() => evaluate("document.querySelector('#console-output').innerText"), (output) => output.includes("Clicks: 1"), 5000);
  assert.match(vueInteraction, /Clicks: 1/, "the compiled Vue component responds to a real preview-frame click");

  await tapElement('[data-panel="search"]');
  assert.equal(await evaluate("!document.querySelector('#search-view').hidden && document.querySelector('.sidebar').classList.contains('mobile-open')"), true, "touch opens workspace search in the mobile sidebar");
  await tapElement('[data-panel="explorer"]');
  await tapElement('#file-tree .tree-row[data-path="src/App.vue"]');
  assert.equal(await evaluate("document.querySelector('#breadcrumbs').textContent.includes('src/App.vue')"), true, "touch navigation opens a Vue component from the mobile explorer");
  assert.equal(await evaluate("document.querySelector('.right-panel').classList.contains('mobile-open')"), true, "running a project opens the preview panel on a narrow viewport");
  await tapElement('[data-action="toggle-preview-panel"]');
  assert.equal(await evaluate("document.querySelector('.right-panel').classList.contains('mobile-open')"), false, "the mobile preview panel can be dismissed from primary navigation");
  await tapElement('[data-action="toggle-preview-panel"]');
  assert.equal(await evaluate("document.querySelector('.right-panel').classList.contains('mobile-open')"), true, "the mobile preview panel can be reopened through touch navigation");
  await command("Emulation.setTouchEmulationEnabled", { enabled: false });

  const persistenceBeforeUpdate = await readPersistentReleaseState();
  const cachesBeforeUpdate = await evaluate("caches.keys()");
  assert.ok(cachesBeforeUpdate.some((name) => name === "browser-ide-v1.3.0-app"), `release app cache must be active before update test: ${JSON.stringify(cachesBeforeUpdate)}`);
  serveUpdatedWorker = true;
  await evaluate("navigator.serviceWorker.getRegistration().then((registration)=>registration.update())");
  await waitFor(() => evaluate("(async()=>{const names=await caches.keys();return names.includes('browser-ide-e2e-update-app')&&!names.includes('browser-ide-v1.3.0-app')})()"), Boolean, 12000);
  assert.equal(await evaluate("document.querySelector('#pwa-update-reload').hidden"), false, "a ready update is announced with an accessible reload control");
  assert.equal(await evaluate("Boolean(document.querySelector('#editor .cm-editor'))"), true, "service worker update preserves the running workspace UI");
  assert.equal(await evaluate("caches.open('browser-ide-runtime').then(async(cache)=>(await cache.keys()).some((request)=>new URL(request.url).pathname.endsWith('/pyodide/pyodide.asm.wasm')) )"), true, "cached Python runtime resources survive service worker activation");
  const persistenceAfterUpdate = await readPersistentReleaseState();
  assert.equal(persistenceAfterUpdate.activeProject, persistenceBeforeUpdate.activeProject, "worker update retains the active project");
  assert.deepEqual(persistenceAfterUpdate.projectIds, persistenceBeforeUpdate.projectIds, "worker update preserves the project list");
  for (const [projectId, filePath, content] of persistenceBeforeUpdate.packageFiles) {
    assert.ok(persistenceAfterUpdate.packageFiles.some(([id, path, value]) => id === projectId && path === filePath && value === content), `worker update preserves ${filePath} in ${projectId}`);
  }
  assert.deepEqual(persistenceAfterUpdate.pythonRequirements, persistenceBeforeUpdate.pythonRequirements, "worker update preserves saved Python package requirements");
  assert.equal(persistenceAfterUpdate.editor, persistenceBeforeUpdate.editor, "worker update preserves editor settings");
  assert.equal(persistenceAfterUpdate.shortcuts, persistenceBeforeUpdate.shortcuts, "worker update preserves keyboard shortcuts");

  await waitFor(() => evaluate("navigator.serviceWorker?.controller !== null"), Boolean, 10000);
  const offlinePreflight = await evaluate("(async()=>{const registration=await navigator.serviceWorker.getRegistration();const cacheNames=await caches.keys();const appCache=await caches.open(cacheNames.find((name)=>name.endsWith('-app')));return {controller:navigator.serviceWorker.controller?.scriptURL,scope:registration?.scope,active:registration?.active?.state,cacheNames,appKeys:(await appCache.keys()).map((request)=>new URL(request.url).pathname)}})()");
  assert.ok(offlinePreflight.controller, `page must be controlled before offline reload: ${JSON.stringify(offlinePreflight)}`);
  assert.ok(offlinePreflight.appKeys.some((key) => key.endsWith("/index.html")), `offline app shell must be precached: ${JSON.stringify(offlinePreflight)}`);
  const offlineErrorStart = browserErrors.length;
  await evaluate(`localStorage.setItem('browser-ide-last-project', ${JSON.stringify(pythonPackageWorkspaceId)})`);
  networkUnavailable = true;
  for (const connection of serverSockets) connection.destroy();
  const offlineLoad = waitForProtocolEvent("Page.loadEventFired", 20000);
  await command("Page.reload");
  await offlineLoad;
  await waitFor(() => evaluate("Boolean(document.querySelector('#project-name')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 12000)
    .catch(async () => { throw new Error(`Offline startup failed: ${JSON.stringify({ preflight: offlinePreflight, page: await evaluate("({status:document.querySelector('#status-message')?.textContent,editor:Boolean(document.querySelector('#editor .cm-editor')),controller:Boolean(navigator.serviceWorker?.controller),project:document.querySelector('#project-name')?.textContent,body:document.body.innerText.slice(0,600)})") })} ${browserErrors.join("; ")}`); });
  assert.equal(await evaluate("Boolean(document.querySelector('#file-tree') && document.querySelector('#status-message').textContent === 'Ready')"), true, "offline reload restores the workspace shell and project navigation even when no file is open");
  await waitFor(() => evaluate("document.querySelector('#project-name').textContent === 'Browser Qualification'"), Boolean, 10000)
    .catch(async () => { throw new Error(`Expected the restored Python package workspace, got ${JSON.stringify(await evaluate("({name:document.querySelector('#project-name')?.textContent,id:localStorage.getItem('browser-ide-last-project'),status:document.querySelector('#status-message')?.textContent,body:document.body.innerText.slice(0,500)})"))}; browser errors: ${browserErrors.join("; ")}`); });

  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/debug-modern.ts\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#current-language').textContent === 'Javascript'"), Boolean, 5000);
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor'))"), Boolean, 5000);
  await evaluate("window.prompt=()=> 'src/offline-diagnostics.ts'; document.querySelector('[data-action=\"new-file\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').textContent.includes('src/offline-diagnostics.ts')"), Boolean, 5000);
  await replaceEditor('const answer: number = "wrong";\nconsole.log(answer);');
  const offlineTypeError = await waitFor(() => evaluate("document.querySelector('#editor-problems').textContent"), (text) => text.includes("not assignable to type 'number'"), 10000);
  assert.match(offlineTypeError, /offline-diagnostics\.ts/, "cached TypeScript declarations and diagnostics run without network access");
  await replaceEditor("const answer: number = 42;\nconsole.log(answer);");
  await waitFor(() => evaluate("!document.querySelector('#editor-problems').textContent.includes('not assignable to type')"), Boolean, 10000);
  await evaluate("document.querySelector('[data-action=\"run\"]')?.click()");
  const offlineTypeScript = await waitFor(() => evaluate("document.querySelector('#console-output').textContent"), (output) => output.includes("42") && output.includes("exited with code 0"), 15000)
    .catch(async () => { throw new Error(`Offline TypeScript execution failed: ${await evaluate("document.querySelector('#runtime-label').textContent + ' | ' + document.querySelector('#console-output').textContent")}`); });
  assert.match(offlineTypeScript, /42/, "TypeScript compiles and executes offline after its worker is cached");

  await evaluate("window.prompt=()=> 'src/offline-diagnostics.py'; document.querySelector('[data-action=\"new-file\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').textContent.includes('src/offline-diagnostics.py')"), Boolean, 5000);
  await replaceEditor("def greet(:\n    pass");
  const offlinePythonSyntaxError = await waitFor(() => evaluate("document.querySelector('#editor-problems').textContent"), (text) => text.includes("incomplete Python syntax"), 10000);
  assert.match(offlinePythonSyntaxError, /offline-diagnostics\.py/, "cached Python grammar reports source syntax errors offline");

  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.py\"]')?.click(); document.querySelector('[data-action=\"run\"]')?.click()");
  const offlinePython = await waitFor(() => evaluate("document.querySelector('#console-output').textContent"), (output) => output.includes("(1, 2)") && output.includes("(2, 3)"), 30000)
    .catch(async () => { throw new Error(`Offline Python package execution failed: ${await evaluate("document.querySelector('#runtime-label').textContent + ' | ' + document.querySelector('#console-output').textContent")}`); });
  assert.match(offlinePython, /exited with code 0/, "Python runs with the previously installed and cached micropip package while offline");
  await evaluate("document.querySelector('[data-right-tab=runtime]').click(); window.confirm=()=>true; document.querySelector('#pwa-cache-clear').click()");
  await waitFor(() => evaluate("document.querySelector('#pwa-storage-status').textContent"), (status) => status.includes("projects, and settings were preserved"), 5000);
  assert.ok(await evaluate("caches.keys().then((names)=>names.some((name)=>name.endsWith('-app')) && !names.includes('browser-ide-runtime') && !names.includes('browser-ide-external'))"), "optional runtime/package cache cleanup preserves the application shell");
  assert.equal(await evaluate(`new Promise((resolve,reject)=>{const request=indexedDB.open('browser-ide-store');request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('projects','readonly');const project=tx.objectStore('projects').get('${pythonPackageWorkspaceId}');project.onsuccess=()=>resolve(Boolean(project.result));project.onerror=()=>reject(project.error)}})`), true, "optional cache cleanup preserves user projects in IndexedDB");
  const appErrors = browserErrors.slice(0, offlineErrorStart);
  const offlineTransportErrors = browserErrors.slice(offlineErrorStart);
  assert.deepEqual(appErrors, [], `browser emitted application errors before offline simulation: ${appErrors.join("; ")}`);
  assert.ok(offlineTransportErrors.every((error) => error.includes("net::ERR_FAILED")), `unexpected errors while simulating an origin outage: ${offlineTransportErrors.join("; ")}`);
  console.log(JSON.stringify({ result: "PASS", browser: "Chromium", basePath: "/Browser-IDE/", viewports: viewportResults, checks: ["startup", "lazy-runtime-initial-transfer", "settings-persistence-after-reload", "settings-schema-import-and-json-export", "custom-shortcut-conflict-persistence-and-reset", "pointer-keyboard-and-fullscreen-panel-controls-with-cross-tab-layout-persistence", "multi-session-virtual-terminal-history-search-and-cross-tab-persistence", "responsive-overflow", "mobile-touch-search-explorer-and-preview-navigation", "accessible-buttons", "dialog-focus-and-escape", "startup-settings-runtime-axe-audits", "multi-page-preview-query-hash-history-refresh-local-assets-and-responsive-viewports", "folder-picker-cancel-denial-import-binary-and-sync-adapter", "new-project-javascript-run-and-stdin", "JavaScript-live-stdin-and-session-output", "runtime-error-and-problems-panel", "JavaScript-error-output-flood-limits", "JavaScript-infinite-loop-stop", "Python-worker-infinite-loop-stop-and-recovery", "Python-multi-file-import", "Python-micropip-package-install-persistence-cancellation-and-worker-restoration", "remote-runtime-discovery-version-selection-local-fixture", "remote-source-consent-and-local-controlled-executor", "workspace-search", "local-Git-init-stage-commit", "JavaScript-and-TypeScript-debugger-breakpoint-pause-resume-step-over-into-out-variables-exception-and-stop", "two-live-tab-save-conflict-and-copy", "crash-recovery-after-closing-a-tab", "service-worker-update-and-runtime-cache-migration", "service-worker-offline-reload", "offline-TypeScript-diagnostics-and-execution", "offline-Python-syntax-diagnostics", "offline-Python-installed-package-execution"], browserErrors: appErrors, expectedOfflineTransportErrors: offlineTransportErrors, limitation: "The native operating-system picker dialog is not opened by this adapter integration test." }, null, 2));
} finally {
  socket?.close();
  browserControl?.socket.close();
  for (const page of extraPages) page.socket.close();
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
  const result = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} did not respond within 30 seconds`)); }, 30000);
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
  });
  socket.send(JSON.stringify({ id, method, params }));
  return result;
}

async function evaluate(expression) {
  const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}

async function readPersistentReleaseState() {
  return evaluate("(async()=>{const open=indexedDB.open('browser-ide-store');const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});const projects=await new Promise((resolve,reject)=>{const request=db.transaction('projects','readonly').objectStore('projects').getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});const settings=await new Promise((resolve,reject)=>{const request=db.transaction('settings','readonly').objectStore('settings').getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});return {activeProject:localStorage.getItem('browser-ide-last-project'),projectIds:projects.map(({id})=>id).sort(),packageFiles:projects.flatMap(({id,entries})=>(entries||[]).filter(({path})=>['package.json','browser-ide.lock.json'].includes(path)).map(({path,content})=>[id,path,content])).sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1])),pythonRequirements:settings.filter(({key,value})=>key.startsWith('browser-ide-workspace-state:')&&value?.pythonPackages?.length).map(({key,value})=>[key,value.pythonPackages]).sort((a,b)=>a[0].localeCompare(b[0])),editor:localStorage.getItem('browser-ide-editor-settings'),shortcuts:localStorage.getItem('browser-ide-keyboard-shortcuts')}})()");
}

function waitForProtocolEvent(method, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.removeEventListener("message", listener); reject(new Error(`${method} did not arrive within ${timeoutMs} ms`)); }, timeoutMs);
    const listener = (event) => {
      const message = JSON.parse(event.data);
      if (message.method !== method) return;
      clearTimeout(timer);
      socket.removeEventListener("message", listener);
      resolve(message.params);
    };
    socket.addEventListener("message", listener);
  });
}

async function replaceEditor(text) {
  await evaluate("document.querySelector('.cm-content')?.focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  await command("Input.insertText", { text });
}

async function tapElement(selector) {
  const point = await evaluate(`(() => {const element=document.querySelector(${JSON.stringify(selector)});if(!element)throw new Error('Touch target not found: '+${JSON.stringify(selector)});const bounds=element.getBoundingClientRect();return {x:bounds.left+bounds.width/2,y:bounds.top+bounds.height/2,visible:bounds.width>0&&bounds.height>0&&!element.closest('[hidden]')}})()`);
  assert.equal(point.visible, true, `touch target ${selector} is visible`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1, pointerType: "touch" });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1, pointerType: "touch" });
  await delay(50);
}

async function createWorkspaceFile(path, contents) {
  await evaluate(`window.prompt=()=>${JSON.stringify(path)}; document.querySelector('[data-action="new-file"]')?.click()`);
  await waitFor(() => evaluate("document.querySelector('#breadcrumbs').textContent"), (breadcrumbs) => breadcrumbs.includes(path), 5000);
  await waitFor(() => evaluate("Boolean(document.querySelector('.cm-editor'))"), Boolean, 5000);
  await replaceEditor(contents);
  await waitFor(() => evaluate("document.querySelector('#status-message').textContent === 'Saved locally'"), Boolean, 10000);
}

async function evaluatePreview(expression) {
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json());
  const { frameTree } = await command("Page.getFrameTree");
  const frames = [];
  const visit = (node) => {
    if (node?.frame?.url === "about:srcdoc") frames.push(node.frame);
    for (const child of node?.childFrames || []) visit(child);
  };
  visit(frameTree);
  const liveFrameId = frames.at(-1)?.id;
  const candidates = targets.filter((target) => target.type === "iframe" && (target.url === "about:srcdoc" || !target.url));
  const frame = candidates.find((target) => target.id === liveFrameId) || candidates.at(-1);
  if (!frame?.webSocketDebuggerUrl) throw new Error(`The isolated preview target was not exposed by Chromium: ${JSON.stringify(targets.map(({ type, url }) => ({ type, url })))}`);
  const preview = await connectToCdp(frame.webSocketDebuggerUrl, browserErrors);
  try { return await preview.evaluate(expression); }
  finally { preview.socket.close(); }
}

async function clickPreviewAtAppButton() {
  await activatePreviewButton(debugPort);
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

async function createTemplateProject(name, template) {
  await evaluate("document.querySelector('[data-action=\"new-project\"]')?.click()");
  await delay(100);
  if (await evaluate("document.querySelector('#new-project-modal').hidden")) await evaluate("document.querySelector('[data-action=\"new-project\"]')?.click()");
  await waitFor(() => evaluate("!document.querySelector('#new-project-modal').hidden"), Boolean, 5000)
    .catch(async (error) => { throw new Error(`${error.message} New-project dialog state: ${JSON.stringify(await evaluate("({modal:document.querySelector('#new-project-modal')?.hidden,backdrop:document.querySelector('#modal-backdrop')?.hidden,button:document.querySelector('[data-action=\\\"new-project\\\"]')?.outerHTML,status:document.querySelector('#status-message')?.textContent,active:document.activeElement?.outerHTML?.slice(0,160),body:document.body.innerText.slice(0,400)})"))}; browser errors: ${browserErrors.slice(-5).join("; ")}`); });
  await evaluate(`(() => {
    const nameField = document.querySelector('#new-project-name');
    nameField.value = ${JSON.stringify(name)};
    nameField.dispatchEvent(new Event('input', { bubbles: true }));
    const templateField = document.querySelector('#project-template');
    templateField.value = ${JSON.stringify(template)};
    templateField.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-action="create-project-template"]').click();
  })()`);
  await waitFor(() => evaluate("document.querySelector('#project-name')?.textContent"), (projectName) => projectName === name, 10000);
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function connectToCdp(webSocketUrl, errors = []) {
  const cdpSocket = new WebSocket(webSocketUrl);
  const cdpPending = new Map();
  let cdpNextId = 0;
  await new Promise((resolve, reject) => {
    cdpSocket.addEventListener("open", resolve, { once: true });
    cdpSocket.addEventListener("error", reject, { once: true });
  });
  cdpSocket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params.exceptionDetails;
      errors.push(details.exception?.description || details.text || "Uncaught browser exception");
    }
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") errors.push(message.params.entry.text);
    if (!message.id || !cdpPending.has(message.id)) return;
    const { resolve, reject, method } = cdpPending.get(message.id);
    cdpPending.delete(message.id);
    if (message.error) reject(new Error(`${method}: ${message.error.message}`));
    else resolve(message.result);
  });
  const command = (method, params = {}, sessionId = undefined) => {
    const id = ++cdpNextId;
    const result = new Promise((resolve, reject) => cdpPending.set(id, { resolve, reject, method }));
    cdpSocket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return result;
  };
  const evaluate = async (expression) => {
    const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const replaceEditor = async (text) => {
    await evaluate("document.querySelector('.cm-content')?.focus()");
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
    await command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
    await command("Input.insertText", { text });
  };
  return { socket: cdpSocket, command, evaluate, replaceEditor };
}

async function openExtraPage(debugPort, url) {
  const { targetId } = await browserControl.command("Target.createTarget", { url: "about:blank" });
  const targets = await waitFor(async () => {
    try { return await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json()); }
    catch { return null; }
  }, (items) => items?.find((item) => item.id === targetId && item.webSocketDebuggerUrl), 10000);
  const page = await connectToCdp(targets.find((item) => item.id === targetId).webSocketDebuggerUrl, browserErrors);
  await page.command("Runtime.enable");
  await page.command("Page.enable");
  await page.command("Log.enable");
  await page.command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.command("Page.navigate", { url });
  await waitFor(() => page.evaluate("Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 25000);
  return { targetId, socket: page.socket, page };
}

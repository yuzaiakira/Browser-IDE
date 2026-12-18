import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = path.resolve("dist");
const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".wasm": "application/wasm", ".zip": "application/zip" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const relative = decodeURIComponent(url.pathname).replace(/^\/Browser-IDE\/?/, "") || "index.html";
    const absolute = path.resolve(root, relative);
    if (!absolute.startsWith(`${root}${path.sep}`) && absolute !== path.join(root, "index.html")) throw new Error("Unsafe path");
    const info = await stat(absolute);
    const target = info.isDirectory() ? path.join(absolute, "index.html") : absolute;
    response.writeHead(200, { "content-type": mime[path.extname(target)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(await readFile(target));
  } catch { response.writeHead(404); response.end("Not found"); }
});
const temp = await import("node:fs/promises").then(({ mkdtemp }) => mkdtemp(path.join(os.tmpdir(), "browser-ide-debug-")));
let browser;
let socket;
let nextId = 0;
const pending = new Map();

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/Browser-IDE/`;
  const debugPort = await freePort();
  browser = spawn(process.env.CHROMIUM_BIN || "/usr/bin/chromium", ["--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--remote-allow-origins=*", `--user-data-dir=${path.join(temp, "profile")}`, `--remote-debugging-port=${debugPort}`, url], { stdio: "ignore", detached: process.platform !== "win32" });
  const targets = await waitFor(async () => fetch(`http://127.0.0.1:${debugPort}/json/list`).then((res) => res.json()).catch(() => null), (items) => items?.find((item) => item.type === "page" && item.webSocketDebuggerUrl));
  socket = new WebSocket(targets.find((item) => item.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, method } = pending.get(message.id); pending.delete(message.id);
      message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result);
    }
  });
  await command("Runtime.enable"); await command("Page.enable");
  await waitFor(() => evaluate("Boolean(document.querySelector('#editor .cm-editor'))"), Boolean);
  await evaluate("document.querySelector('#file-tree .tree-row[data-path=\"src/main.js\"]')?.click()");
  await waitFor(() => evaluate("document.querySelector('#editor .cm-content')?.innerText"), (source) => source?.includes('const button'));
  await replaceEditor("var total = 1;\ntotal = total + 1;\nconsole.log(total);\n");
  const editedSource = await evaluate("document.querySelector('#editor .cm-content')?.innerText");
  assert.match(editedSource, /var total = 1;/, `debugger smoke source was replaced: ${JSON.stringify(editedSource)}`);
  const geometry = await evaluate("(() => {const gutter=document.querySelector('.cm-breakpoint-gutter');const line=document.querySelectorAll('#editor .cm-content .cm-line')[1];const g=gutter?.getBoundingClientRect();const r=line?.getBoundingClientRect();const x=g&&g.left+g.width/2,y=r&&r.top+r.height/2;return {gutter:!!g,line:!!r,x,y,width:g?.width,classes:gutter?.className,element:document.elementFromPoint(x,y)?.outerHTML?.slice(0,300),editor:document.querySelector('#editor').getBoundingClientRect().toJSON(),html:document.querySelector('#editor').innerHTML.slice(0,800)}})()");
  assert.ok(Number.isFinite(geometry.x), `breakpoint gutter rendered: ${JSON.stringify(geometry)}`);
  await command("Input.dispatchMouseEvent", { type: "mousePressed", x: geometry.x, y: geometry.y, button: "left", clickCount: 1 });
  await command("Input.dispatchMouseEvent", { type: "mouseReleased", x: geometry.x, y: geometry.y, button: "left", clickCount: 1 });
  await delay(100);
  const markerState = await evaluate("({dots:document.querySelectorAll('.cm-breakpoint-dot').length,workspace:document.querySelector('#status-message').textContent,html:document.querySelector('.cm-breakpoint-gutter')?.outerHTML})");
  assert.equal(markerState.dots, 1, `gutter click installs breakpoint: ${JSON.stringify({ geometry, markerState })}`);
  await evaluate("document.querySelector('[data-action=\"debug-start\"]').click()");
  try { await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:1:")); }
  catch { throw new Error(`Debugger did not pause at entry: ${JSON.stringify(await evaluate("({location:document.querySelector('#debug-location').textContent,status:document.querySelector('#status-message').textContent,runtime:document.querySelector('#runtime-label').textContent,output:document.querySelector('#console-output').textContent})"))}`); }
  await evaluate("document.querySelector('[data-action=\"debug-step-over\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:2:") && text.includes("breakpoint"));
  assert.equal(await evaluate("[...document.querySelectorAll('#debug-variables dt')].find((item)=>item.textContent==='total')?.nextElementSibling?.textContent"), "1");
  await evaluate("document.querySelector('[data-action=\"debug-step-over\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Paused at src/main.js:3:"));
  assert.equal(await evaluate("[...document.querySelectorAll('#debug-variables dt')].find((item)=>item.textContent==='total')?.nextElementSibling?.textContent"), "2");
  await evaluate("document.querySelector('[data-action=\"debug-resume\"]').click()");
  await waitFor(() => evaluate("document.querySelector('#debug-location').textContent"), (text) => text.includes("Execution completed"));
  console.log("Debugger Chromium smoke passed: breakpoint, variables, stepping, and resume.");
} finally {
  socket?.close();
  if (browser?.pid) {
    if (process.platform !== "win32") process.kill(-browser.pid, "SIGTERM"); else browser.kill();
  }
  server.close();
  const { rm } = await import("node:fs/promises");
  await rm(temp, { recursive: true, force: true });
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
async function replaceEditor(text) {
  await evaluate("document.querySelector('.cm-content')?.focus()");
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 });
  await command("Input.insertText", { text });
}
async function waitFor(read, accept, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (accept(value)) return value;
    await delay(50);
  }
  throw new Error("Timed out waiting for debugger smoke condition.");
}
async function freePort() {
  const socketServer = createServer();
  await new Promise((resolve) => socketServer.listen(0, "127.0.0.1", resolve));
  const { port } = socketServer.address();
  await new Promise((resolve) => socketServer.close(resolve));
  return port;
}

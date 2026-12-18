import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = path.resolve("dist");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  try {
    const relative = decodeURIComponent(new URL(request.url, "http://localhost").pathname).replace(/^\/Browser-IDE\/?/, "") || "index.html";
    const absolute = path.resolve(root, relative);
    if (!absolute.startsWith(`${root}${path.sep}`)) throw new Error("Unsafe path");
    const info = await stat(absolute);
    const file = info.isDirectory() ? path.join(absolute, "index.html") : absolute;
    response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end("Not found"); }
});

const temp = await mkdtemp(path.join(os.tmpdir(), "browser-ide-firefox-"));
let firefox;
let socket;
let commandId = 0;
const pending = new Map();

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = await freePort();
  const profile = path.join(temp, "profile");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(profile));
  firefox = spawn(process.env.FIREFOX_BIN || "/usr/bin/firefox", ["--no-remote", "--headless", "--remote-debugging-port", String(port), "--remote-allow-hosts", "127.0.0.1", "--profile", profile, `http://127.0.0.1:${server.address().port}/Browser-IDE/`], { stdio: "inherit" });
  socket = await connectBiDi(port, firefox);
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id); pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error}: ${message.message}`)); else resolve(message);
    }
  });
  await bidi("session.new", { capabilities: { alwaysMatch: {} } });
  const { result: contextResult } = await bidi("browsingContext.create", { type: "tab" });
  const context = contextResult.context;
  const address = `http://127.0.0.1:${server.address().port}/Browser-IDE/`;
  await bidi("browsingContext.navigate", { context, url: address, wait: "complete" });
  await waitFor(() => evaluate(context, "Boolean(document.querySelector('#editor .cm-editor')) && document.querySelector('#status-message')?.textContent === 'Ready'"), Boolean, 25000);
  assert.equal(await evaluate(context, "location.pathname"), "/Browser-IDE/");
  assert.ok(await evaluate(context, "document.querySelectorAll('#file-tree [role=treeitem]').length") > 0);

  const viewportResults = [];
  for (const [width, height] of [[1920,1080], [1440,900], [1280,720], [1024,768], [768,1024], [390,844]]) {
    await bidi("browsingContext.setViewport", { context, viewport: { width, height }, devicePixelRatio: 1 });
    await delay(80);
    const metrics = await evaluate(context, "({width:innerWidth,height:innerHeight,documentWidth:document.documentElement.scrollWidth,workspaceWidth:document.querySelector('.workspace').clientWidth,workspaceScrollWidth:document.querySelector('.workspace').scrollWidth})");
    assert.ok(metrics.documentWidth <= width, `Firefox page overflow at ${width}x${height}: ${JSON.stringify(metrics)}`);
    assert.ok(metrics.workspaceScrollWidth <= metrics.workspaceWidth + 2, `Firefox workspace overflow at ${width}x${height}: ${JSON.stringify(metrics)}`);
    viewportResults.push(`${width}x${height}`);
  }
  await bidi("browsingContext.setViewport", { context, viewport: { width: 1440, height: 900 }, devicePixelRatio: 1 });
  await evaluate(context, "document.querySelector('[data-action=\"new-project\"]')?.click()");
  await waitFor(() => evaluate(context, "!document.querySelector('#new-project-modal').hidden"), Boolean, 5000);
  await evaluate(context, "document.querySelector('#new-project-name').value='Firefox Qualification'; const template=document.querySelector('#project-template'); template.value='javascript'; template.dispatchEvent(new Event('change',{bubbles:true})); document.querySelector('[data-action=\"create-project-template\"]').click()");
  await waitFor(() => evaluate(context, "document.querySelector('#project-name')?.textContent"), (value) => value === "Firefox Qualification", 5000);
  await evaluate(context, "document.querySelector('[data-panel=\"source\"]')?.click()");
  await waitFor(() => evaluate(context, "!document.querySelector('#git-init').hidden"), Boolean, 10000);
  await evaluate(context, "document.querySelector('#git-init').click()");
  await waitFor(() => evaluate(context, "!document.querySelector('#git-controls').hidden"), Boolean, 15000);
  try { await waitFor(() => evaluate(context, "document.querySelector('#git-branch-label').textContent"), (label) => label === "Branch: main", 15000); }
  catch { throw new Error(`Firefox Git initialization failed: ${await evaluate(context, "document.querySelector('#git-output').textContent")}`); }
  assert.equal(await evaluate(context, "document.querySelector('#git-branch-label').textContent"), "Branch: main");
  console.log(JSON.stringify({ result: "PASS", browser: "Firefox", basePath: "/Browser-IDE/", viewports: viewportResults, checks: ["startup", "responsive-overflow", "project-template", "local-Git-init"] }, null, 2));
} finally {
  socket?.close();
  if (firefox && firefox.exitCode === null) {
    firefox.kill("SIGTERM");
    await Promise.race([new Promise((resolve) => firefox.once("exit", resolve)), delay(3000)]);
  }
  await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}

async function bidi(method, params = {}) {
  const id = ++commandId;
  const response = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  socket.send(JSON.stringify({ id, method, params }));
  return response;
}

async function evaluate(context, expression) {
  const response = await bidi("script.evaluate", { expression, target: { context }, awaitPromise: true, resultOwnership: "none" });
  const remoteValue = response.result?.result;
  if (remoteValue?.type === "exception") throw new Error(remoteValue.exceptionDetails?.text || "Firefox evaluation failed.");
  return deserialize(remoteValue);
}

function deserialize(value) {
  if (!value) return undefined;
  if (["undefined", "null"].includes(value.type)) return undefined;
  if (["string", "number", "boolean"].includes(value.type)) return value.value;
  if (value.type === "array") return value.value.map(deserialize);
  if (value.type === "object" && Array.isArray(value.value)) return Object.fromEntries(value.value.map(([key, item]) => [typeof key === "string" ? key : key?.value, deserialize(item)]));
  if (value.type === "node") return true;
  return value.value;
}

async function waitFor(read, accept, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await read();
    if (accept(value)) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for Firefox after ${timeoutMs} ms.`);
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function connectBiDi(port, processHandle) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    if (processHandle.exitCode !== null) throw new Error(`Firefox exited before starting WebDriver BiDi (code ${processHandle.exitCode}).`);
    const candidate = new WebSocket(`ws://127.0.0.1:${port}/session`);
    try {
      await Promise.race([
        new Promise((resolve, reject) => { candidate.addEventListener("open", resolve, { once: true }); candidate.addEventListener("error", reject, { once: true }); }),
        delay(700).then(() => { throw new Error("WebDriver BiDi did not respond yet."); })
      ]);
      return candidate;
    } catch { candidate.close(); await delay(150); }
  }
  throw new Error("Firefox WebDriver BiDi endpoint was not available.");
}

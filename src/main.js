import { basicSetup } from "https://esm.sh/codemirror@6.0.1";
import { EditorState } from "https://esm.sh/@codemirror/state@6.5.2";
import { EditorView, keymap } from "https://esm.sh/@codemirror/view@6.36.5";
import { indentWithTab } from "https://esm.sh/@codemirror/commands@6.8.1";
import { javascript } from "https://esm.sh/@codemirror/lang-javascript@6.2.2";
import { python } from "https://esm.sh/@codemirror/lang-python@6.1.6";
import { html } from "https://esm.sh/@codemirror/lang-html@6.4.9";
import { css } from "https://esm.sh/@codemirror/lang-css@6.3.1";
import { json } from "https://esm.sh/@codemirror/lang-json@6.0.1";
import { markdown } from "https://esm.sh/@codemirror/lang-markdown@6.3.3";
import { java } from "https://esm.sh/@codemirror/lang-java@6.0.1";
import { cpp } from "https://esm.sh/@codemirror/lang-cpp@6.0.2";
import { rust } from "https://esm.sh/@codemirror/lang-rust@6.0.2";
import { go } from "https://esm.sh/@codemirror/lang-go@6.0.1";

const DB_NAME = "browser-ide-store";
const DB_VERSION = 1;
const DEFAULT_RUNTIME_ENDPOINT = "https://emkc.org/api/v2/piston/execute";
const PYODIDE_VERSION = "0.26.2";
const MAX_IMPORTED_FILES = 2000;
const MAX_IMPORTED_TEXT = 25 * 1024 * 1024;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const now = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const uid = () => globalThis.crypto?.randomUUID?.() || `project-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const clone = (value) => JSON.parse(JSON.stringify(value));

const languageByExtension = {
  js: "javascript", mjs: "javascript", cjs: "javascript", ts: "javascript", jsx: "javascript",
  py: "python", html: "html", htm: "html", css: "css", scss: "css", json: "json",
  md: "markdown", markdown: "markdown", java: "java", c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp",
  rs: "rust", go: "go", rb: "ruby", php: "php", sh: "shell", bash: "shell", txt: "text"
};

const defaultFiles = [
  { path: "index.html", kind: "file", content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Browser IDE demo</title>
    <link rel="stylesheet" href="src/styles.css" />
  </head>
  <body>
    <main class="card">
      <span class="eyebrow">Your first workspace</span>
      <h1>Hello from the browser.</h1>
      <p>Edit <code>index.html</code>, <code>src/styles.css</code>, or <code>src/main.js</code>, then press Run.</p>
      <button id="hello">Say hello</button>
      <output id="message"></output>
    </main>
    <script type="module" src="src/main.js"></script>
  </body>
</html>` },
  { path: "src/styles.css", kind: "file", content: `:root { color-scheme: dark; font-family: system-ui, sans-serif; }
body { min-height: 100vh; margin: 0; display: grid; place-items: center; background: #111827; color: #f8fafc; }
.card { width: min(560px, calc(100% - 40px)); padding: 42px; border: 1px solid #334155; border-radius: 24px; background: #1e293b; box-shadow: 0 24px 80px #02061766; }
.eyebrow { color: #93c5fd; font-size: .75rem; font-weight: 700; letter-spacing: .14em; text-transform: uppercase; }
h1 { margin: 12px 0; font-size: clamp(2rem, 8vw, 4rem); line-height: .98; letter-spacing: -.06em; }
p { color: #cbd5e1; line-height: 1.7; }
code { color: #c4b5fd; } button { margin-top: 16px; padding: 10px 15px; border: 0; border-radius: 999px; color: #0f172a; background: #93c5fd; cursor: pointer; font-weight: 700; }
output { display: block; margin-top: 16px; color: #86efac; }` },
  { path: "src/main.js", kind: "file", content: `const button = document.querySelector("#hello");
const message = document.querySelector("#message");

button?.addEventListener("click", () => {
  message.textContent = " Nice! This page is running inside Browser IDE.";
  console.log("The preview button was clicked.");
});` },
  { path: "examples/hello.py", kind: "file", content: `name = "Browser IDE"
print(f"Hello from {name}!")
print("Python is running through Pyodide / WebAssembly.")` },
  { path: "examples/hello.c", kind: "file", content: `#include <stdio.h>

int main(void) {
    printf("Hello from C!\\n");
    return 0;
}` },
  { path: "examples/Hello.java", kind: "file", content: `public class Hello {
    public static void main(String[] args) {
        System.out.println("Hello from Java!");
    }
}` },
  { path: "README.md", kind: "file", content: `# Browser IDE

This workspace is persisted in your browser. Try the demo files, create folders, or open a local project from the toolbar.

- **Run** HTML, CSS and JavaScript in the isolated preview.
- **Run** Python in the browser with Pyodide.
- **Run** C, C++, Java, Go and Rust through the configured execution bridge.
- **Export** your whole workspace as a ZIP archive at any time.
` }
];

const state = {
  project: null,
  baselineEntries: [],
  currentPath: null,
  openFiles: [],
  expandedPaths: new Set(["src", "examples"]),
  sidebarView: "explorer",
  commandSelection: 0,
  editorView: null,
  saveTimer: null,
  dirty: false,
  consoleCollapsed: false,
  pyodidePromise: null,
  typescriptPromise: null,
  activeRun: null,
  runSequence: 0,
  settings: {
    runtimeEndpoint: localStorage.getItem("browser-ide-runtime-endpoint") || DEFAULT_RUNTIME_ENDPOINT,
    runtimeLanguage: localStorage.getItem("browser-ide-runtime-language") || "auto",
    runtimeVersion: localStorage.getItem("browser-ide-runtime-version") || "*"
  }
};

function createProject(name = "starter-project", entries = defaultFiles) {
  return { id: uid(), name: name || "untitled-project", entries: clone(entries), updatedAt: Date.now() };
}

function setProjectBaseline() {
  state.baselineEntries = clone(state.project?.entries || []);
}

function normalizePath(path) {
  const parts = String(path || "").replaceAll("\\", "/").split("/");
  const normalized = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") { if (normalized.length) normalized.pop(); else return ""; continue; }
    normalized.push(part);
  }
  return normalized.join("/");
}

function normalizeArchivePath(path) {
  const parts = String(path || "").replaceAll("\\", "/").split("/");
  if (parts.some((part) => part === "..")) return "";
  return normalizePath(path);
}

function fileName(path) { return path.split("/").pop() || path; }
function parentPath(path) { const parts = path.split("/"); parts.pop(); return parts.join("/"); }
function extension(path) { return fileName(path).split(".").pop().toLowerCase(); }
function fileLanguage(path) { return languageByExtension[extension(path)] || "text"; }
function isFile(entry) { return entry?.kind === "file"; }
function findEntry(path) { return state.project?.entries.find((entry) => entry.path === path); }

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error("IndexedDB is unavailable")); return; }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("projects")) db.createObjectStore("projects", { keyPath: "id" });
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let databasePromise = null;
function database() { databasePromise ||= openDatabase(); return databasePromise; }

async function dbRequest(storeName, mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    const request = action(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function putProject(project) {
  try { await dbRequest("projects", "readwrite", (store) => store.put(project)); }
  catch { localStorage.setItem(`browser-ide-project:${project.id}`, JSON.stringify(project)); }
  localStorage.setItem("browser-ide-last-project", project.id);
}

async function listProjects() {
  try { return await dbRequest("projects", "readonly", (store) => store.getAll()); }
  catch {
    return Object.keys(localStorage).filter((key) => key.startsWith("browser-ide-project:")).map((key) => JSON.parse(localStorage.getItem(key)));
  }
}

async function deleteProjectRecord(id) {
  try { await dbRequest("projects", "readwrite", (store) => store.delete(id)); }
  catch { localStorage.removeItem(`browser-ide-project:${id}`); }
  localStorage.removeItem(`browser-ide-project:${id}`);
}

function projectDate(project) {
  return new Date(project.updatedAt || Date.now()).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

async function renderProjectList() {
  const list = $("#project-list");
  if (!list) return;
  list.replaceChildren();
  const projects = (await listProjects()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!projects.length) {
    const empty = document.createElement("div");
    empty.className = "project-list-empty";
    empty.textContent = "No saved projects yet.";
    list.append(empty);
    return;
  }
  for (const project of projects) {
    const row = document.createElement("article");
    row.className = `project-item ${project.id === state.project?.id ? "current" : ""}`;
    const icon = document.createElement("span");
    icon.className = "project-item-icon";
    icon.textContent = "▱";
    const copy = document.createElement("div");
    copy.className = "project-item-copy";
    const name = document.createElement("div");
    name.className = "project-item-name";
    const nameText = document.createElement("span");
    nameText.textContent = project.name || "untitled-project";
    name.append(nameText);
    if (project.id === state.project?.id) {
      const badge = document.createElement("span");
      badge.className = "project-current-badge";
      badge.textContent = "active";
      name.append(badge);
    }
    const meta = document.createElement("div");
    meta.className = "project-item-meta";
    meta.textContent = `${(project.entries || []).filter(isFile).length} files · ${projectDate(project)}`;
    copy.append(name, meta);
    const actions = document.createElement("div");
    actions.className = "project-item-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = project.id === state.project?.id ? "Active" : "Open";
    open.disabled = project.id === state.project?.id;
    open.addEventListener("click", () => switchProject(project.id));
    const rename = document.createElement("button");
    rename.type = "button";
    rename.textContent = "Rename";
    rename.addEventListener("click", () => renameProject(project.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "delete";
    remove.textContent = "Delete";
    remove.addEventListener("click", () => deleteSavedProject(project.id));
    actions.append(open, rename, remove);
    row.append(icon, copy, actions);
    list.append(row);
  }
}

async function switchProject(id) {
  const target = (await listProjects()).find((project) => project.id === id);
  if (!target || target.id === state.project?.id) return;
  syncEditorToFile();
  if (!await saveWorkspace(true)) return;
  state.project = clone(target);
  setProjectBaseline();
  localStorage.setItem("browser-ide-last-project", state.project.id);
  state.currentPath = firstFile()?.path || null;
  state.openFiles = state.currentPath ? [state.currentPath] : [];
  state.expandedPaths = new Set(state.project.entries.filter((entry) => entry.kind === "folder").map((entry) => entry.path));
  renderAll();
  if (state.currentPath) openFile(state.currentPath); else createEditor(null);
  clearConsole();
  closeModal();
  appendConsole(`Opened ${state.project.name}.`, "success");
}

async function renameProject(id) {
  const target = (await listProjects()).find((project) => project.id === id);
  if (!target) return;
  const next = prompt("Project name", target.name);
  if (!next?.trim() || next.trim() === target.name) return;
  target.name = next.trim();
  target.updatedAt = Date.now();
  await putProject(target);
  if (target.id !== state.project?.id) localStorage.setItem("browser-ide-last-project", state.project.id);
  if (target.id === state.project?.id) {
    state.project.name = target.name;
    state.project.updatedAt = target.updatedAt;
    renderProjectMeta();
  }
  await renderProjectList();
  setStatus("Project renamed", "success");
}

async function deleteSavedProject(id) {
  if (id === state.project?.id) {
    alert("Open another project before deleting the active one.");
    return;
  }
  const target = (await listProjects()).find((project) => project.id === id);
  if (!target || !confirm(`Delete ${target.name}?`)) return;
  await deleteProjectRecord(id);
  await renderProjectList();
  setStatus("Project deleted", "success");
}

async function loadWorkspace() {
  const projects = await listProjects();
  const lastId = localStorage.getItem("browser-ide-last-project");
  const saved = projects.find((project) => project.id === lastId) || projects.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  state.project = saved || createProject();
  if (!saved) await putProject(state.project);
  setProjectBaseline();
  state.currentPath = firstFile()?.path || null;
  if (state.currentPath) state.openFiles = [state.currentPath];
}

function firstFile() { return state.project?.entries.find(isFile); }

function setStatus(message, tone = "") {
  const status = $("#status-message");
  if (status) { status.textContent = message; status.dataset.tone = tone; }
}

function setDirty(value) {
  state.dirty = value;
  $("#dirty-indicator").hidden = !value;
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => saveWorkspace(true).catch(() => {}), 550);
}

async function saveWorkspace(silent = false) {
  try {
    syncEditorToFile();
    state.project.updatedAt = Date.now();
    await putProject(state.project);
    setDirty(false);
    renderSourceChanges();
    if (!silent) setStatus("Saved to this browser", "success");
    else setStatus("Saved locally");
    return true;
  } catch (error) {
    setStatus("Could not save workspace", "error");
    appendConsole(`Could not save workspace: ${error.message || error}`, "error");
    return false;
  }
}

function syncEditorToFile() {
  if (!state.editorView || !state.currentPath) return;
  const entry = findEntry(state.currentPath);
  if (entry && isFile(entry)) entry.content = state.editorView.state.doc.toString();
}

function iconForPath(path) {
  const ext = extension(path);
  const symbols = { js: "JS", mjs: "JS", ts: "TS", py: "PY", html: "◇", htm: "◇", css: "#", scss: "#", json: "{}", md: "M", markdown: "M", java: "☕", c: "C", h: "C", cpp: "C+", rs: "R", go: "G" };
  const icon = document.createElement("span");
  icon.className = `tree-icon file-icon-${languageByExtension[ext] || "default"}`;
  icon.textContent = symbols[ext] || "·";
  return icon;
}

function treeFromEntries(entries) {
  const root = { name: "", path: "", kind: "folder", children: new Map() };
  for (const entry of entries) {
    const parts = entry.path.split("/").filter(Boolean);
    let node = root;
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join("/");
      if (!node.children.has(part)) node.children.set(part, { name: part, path, kind: index === parts.length - 1 ? entry.kind : "folder", children: new Map(), content: entry.content });
      node = node.children.get(part);
      if (index === parts.length - 1) { node.kind = entry.kind; node.content = entry.content; }
    });
  }
  return root;
}

function renderTree() {
  const tree = $("#file-tree");
  tree.replaceChildren();
  if (!state.project) return;
  const root = treeFromEntries(state.project.entries);
  const children = [...root.children.values()].sort(sortTreeNodes);
  children.forEach((node) => tree.append(renderTreeNode(node)));
}

function sortTreeNodes(a, b) { if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1; return a.name.localeCompare(b.name); }

function renderTreeNode(node) {
  const wrapper = document.createElement("div");
  wrapper.className = "tree-node";
  const row = document.createElement("div");
  row.className = `tree-row ${node.kind === "folder" ? "folder" : "file"} ${node.path === state.currentPath ? "active" : ""}`;
  row.setAttribute("role", "treeitem");
  row.title = node.path;
  const chevron = document.createElement("span");
  chevron.className = "tree-chevron";
  chevron.textContent = node.kind === "folder" ? (state.expandedPaths.has(node.path) ? "▾" : "▸") : "";
  row.append(chevron);
  if (node.kind === "folder") {
    const folderIcon = document.createElement("span"); folderIcon.className = "tree-icon"; folderIcon.textContent = state.expandedPaths.has(node.path) ? "▱" : "▰"; row.append(folderIcon);
  } else row.append(iconForPath(node.path));
  const label = document.createElement("span"); label.className = "tree-label"; label.textContent = node.name; row.append(label);
  row.addEventListener("click", () => node.kind === "folder" ? toggleFolder(node.path) : openFile(node.path));
  row.addEventListener("dblclick", () => node.kind === "file" && renameEntry(node.path));
  wrapper.append(row);
  if (node.kind === "folder" && state.expandedPaths.has(node.path)) {
    const children = document.createElement("div"); children.className = "tree-children";
    [...node.children.values()].sort(sortTreeNodes).forEach((child) => children.append(renderTreeNode(child)));
    wrapper.append(children);
  }
  return wrapper;
}

function toggleFolder(path) { state.expandedPaths.has(path) ? state.expandedPaths.delete(path) : state.expandedPaths.add(path); renderTree(); }

function setSidebarView(view) {
  const next = ["explorer", "search", "source"].includes(view) ? view : "explorer";
  state.sidebarView = next;
  $(".sidebar").classList.remove("is-hidden");
  $("#explorer-view").hidden = next !== "explorer";
  $("#search-view").hidden = next !== "search";
  $("#source-view").hidden = next !== "source";
  $$(`[data-panel]`).forEach((button) => button.classList.toggle("active", button.dataset.panel === next));
  if (next === "search") { renderSearchResults(); $("#search-query")?.focus(); }
  if (next === "source") renderSourceChanges();
}

function searchPattern(query, { caseSensitive = false, wholeWord = false } = {}) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const source = wholeWord ? `\\b${escaped}\\b` : escaped;
  return new RegExp(source, caseSensitive ? "g" : "gi");
}

function findSearchMatches(content, query, options = {}, limit = 200) {
  if (!query) return [];
  const regex = searchPattern(query, options);
  const matches = [];
  let match;
  while ((match = regex.exec(content)) && matches.length < limit) {
    const before = content.slice(0, match.index);
    const lineNumber = before.split("\n").length;
    const lineStart = before.lastIndexOf("\n") + 1;
    const lineEnd = content.indexOf("\n", match.index);
    const line = content.slice(lineStart, lineEnd < 0 ? content.length : lineEnd).trim();
    matches.push({ index: match.index, lineNumber, line: line || "(empty line)" });
    if (match[0] === "") regex.lastIndex += 1;
  }
  return matches;
}

function renderSearchResults() {
  const results = $("#search-results");
  if (!results || !state.project) return;
  const query = $("#search-query")?.value || "";
  results.replaceChildren();
  if (!query.trim()) {
    const empty = document.createElement("div");
    empty.className = "sidebar-empty";
    empty.textContent = "Type a search query to scan this workspace.";
    results.append(empty);
    return;
  }
  const options = { caseSensitive: $("#search-case")?.checked, wholeWord: $("#search-word")?.checked };
  let total = 0;
  for (const entry of state.project.entries.filter(isFile)) {
    const matches = findSearchMatches(entry.content || "", query, options);
    for (const match of matches) {
      total += 1;
      const result = document.createElement("button");
      result.type = "button";
      result.className = "search-result";
      const path = document.createElement("span");
      path.className = "search-result-path";
      const pathText = document.createElement("span");
      pathText.textContent = `${entry.path}:${match.lineNumber}`;
      const count = document.createElement("span");
      count.className = "search-result-count";
      count.textContent = "match";
      path.append(pathText, count);
      const line = document.createElement("span");
      line.className = "search-result-line";
      line.textContent = match.line;
      result.append(path, line);
      result.addEventListener("click", () => openSearchResult(entry.path, match.lineNumber));
      results.append(result);
    }
  }
  if (!total) {
    const empty = document.createElement("div");
    empty.className = "sidebar-empty";
    empty.textContent = "No matches in this workspace.";
    results.append(empty);
  } else if (total >= 200) {
    const note = document.createElement("div");
    note.className = "sidebar-empty";
    note.textContent = "Showing the first 200 matches.";
    results.append(note);
  }
}

function openSearchResult(path, lineNumber) {
  openFile(path);
  if (!state.editorView) return;
  const line = state.editorView.state.doc.line(Math.min(lineNumber, state.editorView.state.doc.lines));
  state.editorView.dispatch({ selection: { anchor: line.from } });
  state.editorView.focus();
}

function replaceSearchMatches() {
  syncEditorToFile();
  const query = $("#search-query")?.value || "";
  if (!query.trim()) { setStatus("Enter a search query first", "error"); return; }
  const replacement = $("#search-replace")?.value || "";
  const options = { caseSensitive: $("#search-case")?.checked, wholeWord: $("#search-word")?.checked };
  const regex = searchPattern(query, options);
  let replacements = 0;
  for (const entry of state.project.entries.filter(isFile)) {
    const matches = entry.content?.match(regex);
    if (!matches?.length) continue;
    replacements += matches.length;
    entry.content = entry.content.replace(regex, replacement);
  }
  if (!replacements) { setStatus("No matches to replace", "info"); return; }
  if (state.currentPath) createEditor(findEntry(state.currentPath));
  renderTree(); renderSearchResults(); renderSourceChanges(); setDirty(true); scheduleSave();
  appendConsole(`Replaced ${replacements} match${replacements === 1 ? "" : "es"}.`, "success");
  setStatus("Workspace updated", "success");
}

function renderSourceChanges() {
  const list = $("#source-list");
  if (!list || !state.project) return;
  list.replaceChildren();
  const before = new Map(state.baselineEntries.filter(isFile).map((entry) => [entry.path, entry.content]));
  const after = new Map(state.project.entries.filter(isFile).map((entry) => [entry.path, entry.content]));
  const changes = [];
  for (const [path, content] of after) {
    if (!before.has(path)) changes.push({ path, kind: "new", symbol: "A" });
    else if (before.get(path) !== content) changes.push({ path, kind: "modified", symbol: "M" });
  }
  for (const path of before.keys()) if (!after.has(path)) changes.push({ path, kind: "deleted", symbol: "D" });
  changes.sort((a, b) => a.path.localeCompare(b.path));
  if (!changes.length) {
    const empty = document.createElement("div");
    empty.className = "source-empty";
    empty.textContent = "✓ No changes in this session.";
    list.append(empty);
    return;
  }
  for (const change of changes) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `source-item ${change.kind}`;
    const status = document.createElement("span");
    status.className = "source-status";
    status.textContent = change.symbol;
    const path = document.createElement("span");
    path.className = "source-path";
    path.textContent = change.path;
    row.append(status, path);
    if (change.kind !== "deleted") row.addEventListener("click", () => openFile(change.path));
    list.append(row);
  }
}

function markAllClean() {
  syncEditorToFile();
  state.baselineEntries = clone(state.project.entries);
  renderSourceChanges();
  setDirty(false);
  setStatus("Workspace marked clean", "success");
}

function commandDefinitions() {
  return [
    { id: "new-project", label: "New project", hint: "Create a workspace", run: newProject },
    { id: "open-project", label: "Open folder", hint: "Import a local directory", run: openProject },
    { id: "save-project", label: "Save locally", hint: "Persist in this browser", run: () => saveWorkspace() },
    { id: "export-project", label: "Export ZIP", hint: "Download the workspace", run: exportProject },
    { id: "search", label: "Search in workspace", hint: "Find files and replace matches", run: () => setSidebarView("search") },
    { id: "changes", label: "Show workspace changes", hint: "Review this session", run: () => setSidebarView("source") },
    { id: "format-file", label: "Format active file", hint: "Normalize the current document", run: formatActiveFile },
    { id: "run", label: "Run active file", hint: "Execute or preview the current file", run: runActiveFile },
    { id: "toggle-console", label: "Toggle terminal", hint: "Show or hide output", run: () => { state.consoleCollapsed = !state.consoleCollapsed; $("#console-body").style.display = state.consoleCollapsed ? "none" : "block"; } },
    { id: "toggle-preview", label: "Toggle preview", hint: "Show or hide the preview panel", run: () => $(".right-panel").classList.toggle("is-hidden") },
    { id: "help", label: "Open keyboard shortcuts", hint: "Learn the essential commands", run: () => showModal("help-modal") }
  ];
}

function renderCommandList() {
  const list = $("#command-list");
  const query = $("#command-query")?.value.trim().toLowerCase() || "";
  if (!list) return;
  list.replaceChildren();
  const commands = commandDefinitions().filter((command) => !query || `${command.label} ${command.hint}`.toLowerCase().includes(query));
  state.commandSelection = Math.min(state.commandSelection, Math.max(0, commands.length - 1));
  if (!commands.length) {
    const empty = document.createElement("div");
    empty.className = "command-empty";
    empty.textContent = "No matching commands.";
    list.append(empty);
    return;
  }
  commands.forEach((command, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `command-item ${index === state.commandSelection ? "selected" : ""}`;
    button.dataset.commandId = command.id;
    const label = document.createElement("span");
    label.textContent = command.label;
    const hint = document.createElement("small");
    hint.textContent = command.hint;
    button.append(label, hint);
    button.addEventListener("click", () => runCommand(command.id));
    list.append(button);
  });
}

function openCommandPalette() {
  const palette = $("#command-palette");
  if (!palette) return;
  closeModal();
  palette.hidden = false;
  state.commandSelection = 0;
  $("#command-query").value = "";
  renderCommandList();
  $("#command-query").focus();
}

function closeCommandPalette() { $("#command-palette").hidden = true; }

function runCommand(id) {
  const command = commandDefinitions().find((item) => item.id === id);
  closeCommandPalette();
  command?.run();
}

function renderProjectMeta() {
  $("#project-name").textContent = state.project.name;
  $("#breadcrumbs").innerHTML = `<span class="muted">Workspace</span><span>/</span><strong>${escapeHtml(state.project.name)}</strong>${state.currentPath ? `<span>/</span><strong>${escapeHtml(state.currentPath)}</strong>` : ""}`;
}

function renderTabs() {
  const tabs = $("#tabs"); tabs.replaceChildren();
  state.openFiles.forEach((path) => {
    const entry = findEntry(path); if (!entry) return;
    const tab = document.createElement("button"); tab.className = `tab ${path === state.currentPath ? "active" : ""}`; tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", path === state.currentPath);
    const icon = iconForPath(path); icon.className += " tab-icon"; tab.append(icon);
    const name = document.createElement("span"); name.className = "tab-name"; name.textContent = fileName(path); tab.append(name);
    const close = document.createElement("span"); close.className = "tab-close"; close.textContent = "×"; close.title = "Close tab"; close.addEventListener("click", (event) => { event.stopPropagation(); closeFile(path); }); tab.append(close);
    tab.addEventListener("click", () => openFile(path)); tabs.append(tab);
  });
}

function languageExtension(path) {
  const language = fileLanguage(path);
  if (language === "javascript") return javascript({ jsx: ["jsx", "tsx"].includes(extension(path)), typescript: ["ts", "tsx"].includes(extension(path)) });
  if (language === "python") return python();
  if (language === "html") return html();
  if (language === "css") return css();
  if (language === "json") return json();
  if (language === "markdown") return markdown();
  if (language === "java") return java();
  if (language === "cpp" || language === "c") return cpp();
  if (language === "rust") return rust();
  if (language === "go") return go();
  return [];
}

const editorTheme = EditorView.theme({
  "&": { backgroundColor: "#0e141f", color: "#d7deed" },
  ".cm-content": { padding: "18px 0 42px" },
  ".cm-line": { padding: "0 18px" },
  ".cm-gutters": { paddingRight: "7px" },
  ".cm-activeLine": { backgroundColor: "rgba(123, 149, 255, .045)" }
}, { dark: true });

function createEditor(entry) {
  if (state.editorView) state.editorView.destroy();
  const editorHost = $("#editor"); editorHost.replaceChildren();
  if (!entry || !isFile(entry)) { $("#empty-editor").hidden = false; return; }
  $("#empty-editor").hidden = true;
  const updateListener = EditorView.updateListener.of((update) => {
    if (!update.docChanged) return;
    const current = findEntry(state.currentPath); if (current) current.content = update.state.doc.toString();
    setDirty(true); scheduleSave(); updateCursor(update.state);
  });
  const stateConfig = EditorState.create({ doc: entry.content || "", extensions: [basicSetup, keymap.of([indentWithTab]), languageExtension(entry.path), editorTheme, updateListener] });
  state.editorView = new EditorView({ state: stateConfig, parent: editorHost });
  updateCursor(state.editorView.state);
}

function updateCursor(editorState) {
  const position = editorState.selection.main.head;
  const line = editorState.doc.lineAt(position);
  $("#cursor-position").textContent = `Ln ${line.number}, Col ${position - line.from + 1}`;
}

function openFile(path) {
  const entry = findEntry(path); if (!entry || !isFile(entry)) return;
  syncEditorToFile(); state.currentPath = path;
  if (!state.openFiles.includes(path)) state.openFiles.push(path);
  createEditor(entry); renderTree(); renderTabs(); renderProjectMeta(); updateFileStatus(path); setDirty(false);
}

function closeFile(path) {
  const index = state.openFiles.indexOf(path); if (index < 0) return;
  state.openFiles.splice(index, 1);
  if (path === state.currentPath) { const next = state.openFiles[index] || state.openFiles[index - 1] || null; state.currentPath = null; next ? openFile(next) : (createEditor(null), renderTabs(), renderProjectMeta(), updateFileStatus(null)); }
  else renderTabs();
}

function updateFileStatus(path) {
  $("#current-language").textContent = path ? fileLanguage(path).replace(/^./, (letter) => letter.toUpperCase()) : "Plain Text";
  $("#file-encoding").textContent = "UTF-8";
}

function addFile(path, content = "") {
  path = normalizePath(path); if (!path || state.project.entries.some((entry) => entry.path === path)) return false;
  const parent = parentPath(path); if (parent && !state.project.entries.some((entry) => entry.path === parent && entry.kind === "folder")) state.project.entries.push({ path: parent, kind: "folder" });
  state.project.entries.push({ path, kind: "file", content });
  if (parent) state.expandedPaths.add(parent); renderTree(); openFile(path); scheduleSave(); return true;
}

function addFolder(path) {
  path = normalizePath(path); if (!path || state.project.entries.some((entry) => entry.path === path)) return false;
  const pieces = path.split("/"); for (let i = 1; i <= pieces.length; i++) { const folder = pieces.slice(0, i).join("/"); if (!state.project.entries.some((entry) => entry.path === folder)) state.project.entries.push({ path: folder, kind: "folder" }); }
  state.expandedPaths.add(path); renderTree(); scheduleSave(); return true;
}

function askNewFile() {
  const path = prompt("File path", state.currentPath ? `${parentPath(state.currentPath) || "src"}/new-file.js` : "src/new-file.js");
  if (!path) return; if (!addFile(path)) alert("A file or folder with that path already exists.");
}

function askNewFolder() {
  const path = prompt("Folder path", "src/components");
  if (!path) return; if (!addFolder(path)) alert("A file or folder with that path already exists.");
}

function renameEntry(path) {
  const entry = findEntry(path); if (!entry) return;
  const next = normalizePath(prompt("Rename path", path) || ""); if (!next || next === path) return;
  if (state.project.entries.some((item) => item.path === next)) { alert("That path already exists."); return; }
  const targets = entry.kind === "folder" ? state.project.entries.filter((item) => item.path === path || item.path.startsWith(`${path}/`)) : [entry];
  targets.forEach((item) => { item.path = `${next}${item.path.slice(path.length)}`; });
  if (state.currentPath === path || (entry.kind === "folder" && state.currentPath?.startsWith(`${path}/`))) state.currentPath = `${next}${state.currentPath.slice(path.length)}`;
  state.openFiles = state.openFiles.map((item) => item === path || (entry.kind === "folder" && item.startsWith(`${path}/`)) ? `${next}${item.slice(path.length)}` : item);
  renderTree(); renderTabs(); renderProjectMeta(); if (state.currentPath) createEditor(findEntry(state.currentPath)); scheduleSave();
}

function deleteEntry(path) {
  const entry = findEntry(path); if (!entry) return;
  if (!confirm(`Delete ${path}?`)) return;
  state.project.entries = state.project.entries.filter((item) => item.path !== path && !(entry.kind === "folder" && item.path.startsWith(`${path}/`)));
  state.openFiles = state.openFiles.filter((item) => item !== path && !(entry.kind === "folder" && item.startsWith(`${path}/`)));
  if (state.currentPath === path || (entry.kind === "folder" && state.currentPath?.startsWith(`${path}/`))) { state.currentPath = state.openFiles[0] || firstFile()?.path || null; state.currentPath ? openFile(state.currentPath) : (createEditor(null), renderTabs(), renderProjectMeta()); }
  renderTree(); renderTabs(); scheduleSave();
}

function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[character])); }

function appendConsole(message, type = "output") {
  const output = $("#console-output");
  if (output.querySelector(".console-welcome")) output.replaceChildren();
  const line = document.createElement("div"); line.className = `console-line ${type}`;
  const time = document.createElement("span"); time.className = "console-time"; time.textContent = now();
  const content = document.createElement("span"); content.className = "console-message"; content.textContent = String(message);
  line.append(time, content); output.append(line); output.scrollTop = output.scrollHeight;
}

function clearConsole() { $("#console-output").innerHTML = `<div class="console-welcome"><span class="console-prompt">›</span> Run a file to open its terminal output here.</div>`; $("#problems-output").innerHTML = `<div class="console-welcome"><span class="console-prompt">✓</span> No problems detected.</div>`; $("#problem-count").hidden = true; }
function setRuntimeLabel(value) { $("#runtime-label").textContent = value; }

function showOutputTab() {
  $("#console-output").hidden = false;
  $("#problems-output").hidden = true;
  $$(`[data-console-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.consoleTab === "output"));
}

function updateRunControls(running) {
  const runButton = $(".run-button");
  runButton.classList.toggle("running", running);
  runButton.title = running ? "Stop the current run" : "Run the active file";
  $("#run-label").textContent = running ? "Running" : "Run";
  $(".stop-button").hidden = !running;
}

function isRunActive(run) { return state.activeRun?.id === run.id && !run.canceled; }

function startRun(entry) {
  const run = {
    id: ++state.runSequence,
    entryPath: entry.path,
    startedAt: performance.now(),
    controller: new AbortController(),
    canceled: false,
    cancel: null
  };
  state.activeRun = run;
  updateRunControls(true);
  return run;
}

function stopActiveRun() {
  const run = state.activeRun;
  if (!run) return;
  showOutputTab();
  run.canceled = true;
  run.controller.abort();
  run.cancel?.();
  state.activeRun = null;
  updateRunControls(false);
  setRuntimeLabel("Stopped");
  setStatus("Run stopped");
  appendConsole("Process stopped by user.", "info");
}

function finishRun(run, code = 0) {
  if (!isRunActive(run)) return;
  const elapsed = Math.max(1, Math.round(performance.now() - run.startedAt));
  appendConsole(`Process exited with code ${code} · ${elapsed} ms.`, code === 0 ? "success" : "error");
  state.activeRun = null;
  updateRunControls(false);
  setRuntimeLabel(code === 0 ? "Ready" : `Exit ${code}`);
  setStatus(code === 0 ? "Run completed" : "Run failed", code === 0 ? "success" : "error");
}

function getStdin() { return $("#stdin-input").value.replace(/\r\n/g, "\n"); }

function showPreview(html) { const frame = $("#preview-frame"); frame.srcdoc = html; $("#preview-empty").hidden = true; }

function workspaceFile(...names) { return names.map((name) => state.project.entries.find((entry) => entry.path === name && isFile(entry))).find(Boolean); }

function workspaceEntryForReference(reference, basePath = "") {
  const raw = String(reference || "").split(/[?#]/)[0];
  if (!raw || raw.startsWith("#") || /^(?:[a-z]+:|\/\/)/i.test(raw)) return null;
  const base = raw.startsWith("/") ? raw.slice(1) : `${parentPath(basePath)}/${raw}`;
  const candidates = [normalizePath(base), normalizePath(raw), `src/${normalizePath(raw)}`].filter(Boolean);
  return candidates.map((path) => findEntry(path)).find((entry) => entry && isFile(entry)) || null;
}

function inlineWorkspaceAssets(html, basePath) {
  html = html.replace(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi, (tag, reference) => {
    if (!/\bstylesheet\b/i.test(tag)) return tag;
    const entry = workspaceEntryForReference(reference, basePath);
    return entry ? `<style data-browser-ide-source="${escapeHtml(entry.path)}">${entry.content}</style>` : tag;
  });
  html = html.replace(/<script\b([^>]*)\bsrc=["']([^"']+)["'][^>]*><\/script>/gi, (tag, attributes, reference) => {
    const entry = workspaceEntryForReference(reference, basePath);
    if (!entry) return tag;
    const safeScript = entry.content.replace(/<\/script/gi, "<\\/script");
    const moduleType = /\btype=["']module["']/i.test(attributes) ? " type=\"module\"" : "";
    return `<script${moduleType} data-browser-ide-source="${escapeHtml(entry.path)}">${safeScript}</script>`;
  });
  return html;
}

function buildPreviewDocument(activeEntry = findEntry(state.currentPath)) {
  const activeLanguage = activeEntry ? fileLanguage(activeEntry.path) : "";
  const index = workspaceFile("index.html", "src/index.html");
  const page = activeLanguage === "html" ? activeEntry : index;
  let html = page?.content || "";
  if (!html && activeEntry && activeLanguage === "css") html = `<!doctype html><html><head><meta charset='utf-8'><title>Browser IDE preview</title><style>${activeEntry.content}</style></head><body></body></html>`;
  if (!html && activeEntry && activeLanguage === "javascript") {
    const safeScript = activeEntry.content.replace(/<\/script/gi, "<\\/script");
    html = `<!doctype html><html><head><meta charset='utf-8'><title>Browser IDE preview</title></head><body><script type="module">${safeScript}</script></body></html>`;
  }
  if (!html) html = "<!doctype html><html><head><meta charset='utf-8'><title>Browser IDE preview</title></head><body></body></html>";
  html = inlineWorkspaceAssets(html, page?.path || activeEntry?.path || "index.html");
  const cssFile = workspaceFile("src/styles.css", "styles.css", "style.css");
  const jsFile = workspaceFile("src/main.js", "main.js", "script.js");
  if (cssFile && !html.includes(`data-browser-ide-source="${cssFile.path}"`) && !html.includes(cssFile.content)) html = html.replace(/<\/head>/i, `<style data-browser-ide-source="${escapeHtml(cssFile.path)}">${cssFile.content}</style></head>`);
  if (jsFile && !html.includes(`data-browser-ide-source="${jsFile.path}"`) && !html.includes(jsFile.content)) {
    const safeScript = jsFile.content.replace(/<\/script/gi, "<\\/script");
    html = html.replace(/<\/body>/i, `<script type="module" data-browser-ide-source="${escapeHtml(jsFile.path)}">${safeScript}</script></body>`);
  }
  return html;
}

async function runActiveFile() {
  if (state.activeRun) { stopActiveRun(); return; }
  syncEditorToFile();
  const entry = findEntry(state.currentPath);
  if (!entry || !isFile(entry)) { appendConsole("Select a file to run.", "error"); return; }
  const run = startRun(entry);
  showOutputTab();
  clearConsole();
  setRuntimeLabel(`Running ${fileName(entry.path)}`);
  setStatus("Running…");
  appendConsole(`› ${entry.path}`, "info");
  const language = fileLanguage(entry.path);
  try {
    let exitCode = 0;
    if (language === "html" || language === "css") { showPreview(buildPreviewDocument(entry)); appendConsole("Preview updated.", "success"); }
    else if (language === "javascript") {
      const executable = ["ts", "tsx"].includes(extension(entry.path)) ? await transpileTypeScript(entry.content, entry.path) : entry.content;
      await runJavaScript(executable, run);
    }
    else if (language === "python") await runPython(entry.content, run);
    else exitCode = await runRemote(entry, run);
    if (isRunActive(run)) finishRun(run, exitCode);
  } catch (error) {
    if (run.canceled || error?.name === "AbortError") return;
    appendConsole(error.message || error, "error");
    if (isRunActive(run)) {
      state.activeRun = null;
      updateRunControls(false);
      setRuntimeLabel("Error");
      setStatus("Run failed", "error");
    }
  }
}

function runJavaScript(code, run) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId;
    const frame = $("#preview-frame");
    const safeCode = code.replace(/<\/script/gi, "<\\/script");
    const srcdoc = `<!doctype html><html><body><script type="module">
      const send = (level, args) => parent.postMessage({ source: "browser-ide-runtime", runId: ${run.id}, level, args: args.map((value) => { try { return typeof value === "string" ? value : JSON.stringify(value, null, 2); } catch { return String(value); } }) }, "*");
      for (const level of ["log", "info", "warn", "error"]) { const original = console[level]; console[level] = (...args) => { send(level === "warn" ? "info" : level, args); original(...args); }; }
      window.addEventListener("error", (event) => send("error", [event.message]));
      window.addEventListener("unhandledrejection", (event) => send("error", [event.reason]));
      try { await (async () => { ${safeCode}\n })(); parent.postMessage({ source: "browser-ide-runtime", runId: ${run.id}, done: true }, "*"); } catch (error) { send("error", [error.stack || error.message || error]); parent.postMessage({ source: "browser-ide-runtime", runId: ${run.id}, done: true }, "*"); }
    <\/script></body></html>`;
    const cleanup = () => { window.removeEventListener("message", handler); clearTimeout(timeoutId); };
    const settle = (value) => { if (settled) return; settled = true; cleanup(); value instanceof Error ? reject(value) : resolve(value); };
    const handler = (event) => {
      if (event.source !== frame.contentWindow || event.data?.source !== "browser-ide-runtime" || event.data.runId !== run.id) return;
      if (event.data.done) { settle(0); return; }
      const type = event.data.level === "error" ? "error" : event.data.level === "info" ? "info" : "output";
      appendConsole(event.data.args.join(" "), type);
    };
    run.cancel = () => { frame.srcdoc = "<!doctype html><title>Stopped</title>"; settle(null); };
    window.addEventListener("message", handler);
    frame.srcdoc = srcdoc;
    $("#preview-empty").hidden = true;
    timeoutId = setTimeout(() => settle(new Error("JavaScript runtime timed out after 8 seconds.")), 8000);
  });
}

async function loadPyodide() {
  if (!state.pyodidePromise) {
    appendConsole("Loading Python runtime (WebAssembly)…", "info");
    state.pyodidePromise = import(`https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/pyodide.mjs`).then(({ loadPyodide: load }) => load({ indexURL: `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/` }));
  }
  return state.pyodidePromise;
}

async function runPython(code, run) {
  const pyodide = await loadPyodide();
  const inputLines = getStdin().split("\n");
  let inputIndex = 0;
  pyodide.setStdin({ stdin: () => inputLines[inputIndex++] ?? "" });
  pyodide.setStdout({ batched: (text) => isRunActive(run) && appendConsole(text, "output") });
  pyodide.setStderr({ batched: (text) => isRunActive(run) && appendConsole(text, "error") });
  const result = await pyodide.runPythonAsync(code);
  if (isRunActive(run) && result !== undefined && result !== null) appendConsole(String(result), "output");
}

async function transpileTypeScript(code, path) {
  if (!state.typescriptPromise) {
    appendConsole("Loading TypeScript compiler…", "info");
    state.typescriptPromise = import("https://esm.sh/typescript@5.7.2?bundle");
  }
  const module = await state.typescriptPromise;
  const compiler = module.transpileModule ? module : module.default;
  if (!compiler?.transpileModule) throw new Error("The TypeScript compiler could not be loaded.");
  const result = compiler.transpileModule(code, {
    fileName: path,
    reportDiagnostics: true,
    compilerOptions: {
      target: compiler.ScriptTarget?.ES2022 || 7,
      module: compiler.ModuleKind?.ESNext || 99,
      jsx: compiler.JsxEmit?.ReactJSX || 4,
      sourceMap: false
    }
  });
  const diagnostic = result.diagnostics?.find((item) => item.category === compiler.DiagnosticCategory?.Error);
  if (diagnostic) {
    const message = compiler.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
    throw new Error(`TypeScript error: ${message}`);
  }
  return result.outputText;
}

const remoteLanguages = {
  c: { language: "c", version: "*" }, cpp: { language: "c++", version: "*" }, java: { language: "java", version: "*" },
  go: { language: "go", version: "*" }, rust: { language: "rust", version: "*" }, ruby: { language: "ruby", version: "*" },
  php: { language: "php", version: "*" }, shell: { language: "bash", version: "*" }
};

function runtimeTargetFor(entry) {
  const automatic = remoteLanguages[fileLanguage(entry.path)];
  const selectedLanguage = $("#runtime-language").value || state.settings.runtimeLanguage;
  const language = selectedLanguage === "auto" ? automatic?.language : selectedLanguage;
  if (!language) return null;
  return { language, version: $("#runtime-version").value.trim() || "*" };
}

async function runRemote(entry, run) {
  const target = runtimeTargetFor(entry);
  if (!target) throw new Error(`No runtime is configured for ${fileLanguage(entry.path)} yet.`);
  appendConsole(`Sending ${fileName(entry.path)} to the configured executor…`, "info");
  const response = await fetch(state.settings.runtimeEndpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: run.controller.signal, body: JSON.stringify({ language: target.language, version: target.version, files: [{ name: fileName(entry.path), content: entry.content }], stdin: getStdin() }) });
  const raw = await response.text();
  if (!response.ok) throw new Error(`Executor returned HTTP ${response.status}. ${raw.slice(0, 180) || "Check the Runtime endpoint."}`);
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("Executor returned an invalid JSON response."); }
  const compile = data.compile || {};
  const result = data.run || data;
  if (compile.stdout) appendConsole(compile.stdout, "output");
  if (compile.stderr) appendConsole(compile.stderr, "error");
  if (compile.message) appendConsole(compile.message, "error");
  if (result.stdout) appendConsole(result.stdout, "output");
  if (result.stderr) appendConsole(result.stderr, "error");
  if (result.message) appendConsole(result.message, "error");
  const code = Number(result.code);
  return Number.isFinite(code) ? code : result.signal ? 1 : compile.code ? Number(compile.code) || 1 : 0;
}

function refreshPreview() { showPreview(buildPreviewDocument()); appendConsole("Preview refreshed.", "info"); }

function formatActiveFile() {
  const entry = findEntry(state.currentPath); if (!entry || !state.editorView) return;
  const language = fileLanguage(entry.path); let content = state.editorView.state.doc.toString();
  if (language === "json") { try { content = JSON.stringify(JSON.parse(content), null, 2); } catch { appendConsole("JSON is not valid yet, so it was not formatted.", "error"); return; } }
  else content = content.split("\n").map((line) => line.replace(/[ \t]+$/g, "")).join("\n").trimEnd() + "\n";
  state.editorView.dispatch({ changes: { from: 0, to: state.editorView.state.doc.length, insert: content } }); appendConsole("Active file formatted.", "success");
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportProject() {
  syncEditorToFile();
  if (!window.JSZip) { appendConsole("ZIP export is still loading. Try again in a moment.", "error"); return; }
  const zip = new window.JSZip();
  state.project.entries.filter((entry) => entry.kind === "folder").forEach((entry) => zip.folder(entry.path));
  state.project.entries.filter(isFile).forEach((entry) => zip.file(entry.path, entry.content));
  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
  downloadBlob(blob, `${state.project.name.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase() || "browser-project"}.zip`); appendConsole("Project exported as ZIP.", "success"); setStatus("Exported project", "success");
}

async function importZip(file) {
  if (!window.JSZip) { appendConsole("ZIP support is still loading. Try again in a moment.", "error"); return; }
  try {
    const zip = await window.JSZip.loadAsync(file);
    const entries = [];
    const seen = new Set();
    let totalText = 0;
    for (const [path, item] of Object.entries(zip.files)) {
      if (entries.length >= MAX_IMPORTED_FILES) throw new Error(`ZIP contains more than ${MAX_IMPORTED_FILES} entries.`);
      const clean = normalizeArchivePath(path).replace(/\/$/, "");
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      if (item.dir) entries.push({ path: clean, kind: "folder" });
      else {
        const content = await item.async("string");
        totalText += content.length;
        if (totalText > MAX_IMPORTED_TEXT) throw new Error("ZIP text content is larger than 25 MB.");
        entries.push({ path: clean, kind: "file", content });
      }
    }
    const name = file.name.replace(/\.zip$/i, "") || "imported-project";
    state.project = createProject(name, entries);
    setProjectBaseline();
    state.currentPath = firstFile()?.path || null;
    state.openFiles = state.currentPath ? [state.currentPath] : [];
    await putProject(state.project);
    renderAll();
    if (state.currentPath) openFile(state.currentPath);
    appendConsole(`Imported ${file.name}.`, "success");
  } catch (error) {
    appendConsole(`Could not import ZIP: ${error.message || error}`, "error");
  }
  $("#zip-input").value = "";
}

async function importDirectoryFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  try {
    if (files.length > MAX_IMPORTED_FILES) throw new Error(`Folder contains more than ${MAX_IMPORTED_FILES} files.`);
    const root = files[0].webkitRelativePath?.split("/")[0] || "imported-project";
    const entries = [];
    const seen = new Set();
    let totalText = 0;
    for (const file of files) {
      const relative = file.webkitRelativePath || file.name;
      const parts = normalizePath(relative).split("/");
      const path = parts.slice(1).join("/") || parts[0];
      if (!path || seen.has(path)) continue;
      seen.add(path);
      totalText += file.size || 0;
      if (totalText > MAX_IMPORTED_TEXT) throw new Error("Folder text content is larger than 25 MB.");
      entries.push({ path, kind: "file", content: await file.text() });
      for (let i = 1; i < parts.length; i++) {
        const folder = parts.slice(1, i).join("/");
        if (folder && !entries.some((entry) => entry.path === folder)) entries.push({ path: folder, kind: "folder" });
      }
    }
    state.project = createProject(root, entries);
    setProjectBaseline();
    state.currentPath = firstFile()?.path || null;
    state.openFiles = state.currentPath ? [state.currentPath] : [];
    await putProject(state.project);
    renderAll();
    if (state.currentPath) openFile(state.currentPath);
    appendConsole(`Opened ${root}.`, "success");
  } catch (error) {
    appendConsole(`Could not open folder: ${error.message || error}`, "error");
  }
  $("#directory-input").value = "";
}

async function openProject() {
  if (window.showDirectoryPicker) {
    try {
      const handle = await window.showDirectoryPicker({ mode: "read" }); const entries = [];
      async function readDirectory(directory, prefix = "") { for await (const [name, child] of directory.entries()) { const path = prefix ? `${prefix}/${name}` : name; if (child.kind === "directory") { entries.push({ path, kind: "folder" }); await readDirectory(child, path); } else { const file = await child.getFile(); entries.push({ path, kind: "file", content: await file.text() }); } } }
      await readDirectory(handle); state.project = createProject(handle.name, entries); setProjectBaseline(); state.currentPath = firstFile()?.path || null; state.openFiles = state.currentPath ? [state.currentPath] : []; await putProject(state.project); renderAll(); if (state.currentPath) openFile(state.currentPath); appendConsole(`Opened ${handle.name}.`, "success"); return;
    } catch (error) { if (error?.name === "AbortError") return; appendConsole(`Could not open folder: ${error.message}`, "error"); }
  }
  $("#directory-input").click();
}

async function saveProjectToDisk() {
  if (!await saveWorkspace()) return;
  if (!window.showDirectoryPicker) { appendConsole("Local save is complete. Use Export to download a ZIP for your filesystem.", "info"); return; }
  try {
    const directory = await window.showDirectoryPicker({ mode: "readwrite" });
    for (const entry of state.project.entries.filter(isFile)) { const parts = entry.path.split("/"); const filename = parts.pop(); let target = directory; for (const part of parts) target = await target.getDirectoryHandle(part, { create: true }); const handle = await target.getFileHandle(filename, { create: true }); const writable = await handle.createWritable(); await writable.write(entry.content); await writable.close(); }
    appendConsole("Workspace written to the selected folder.", "success");
  } catch (error) { if (error?.name !== "AbortError") appendConsole(`Could not save folder: ${error.message}`, "error"); }
}

async function newProject() {
  const name = prompt("Project name", "untitled-project"); if (!name) return;
  if (!await saveWorkspace(true)) return;
  state.project = createProject(name, [{ path: "README.md", kind: "file", content: `# ${name}\n\nA new Browser IDE project.\n` }, { path: "src", kind: "folder" }, { path: "src/main.js", kind: "file", content: 'console.log("Hello from your new project!");\n' }]);
  setProjectBaseline(); state.currentPath = "src/main.js"; state.openFiles = [state.currentPath]; state.expandedPaths = new Set(["src"]); await putProject(state.project); renderAll(); openFile(state.currentPath); clearConsole(); closeModal(); appendConsole(`Created ${name}.`, "success");
}

function renderAll() { renderTree(); renderTabs(); renderProjectMeta(); updateFileStatus(state.currentPath); renderSourceChanges(); }

function showModal(id) { $("#modal-backdrop").hidden = false; $$(".modal", $("#modal-backdrop")).forEach((modal) => { modal.hidden = modal.id !== id; }); }
function closeModal() { $("#modal-backdrop").hidden = true; }

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
}

function switchRightTab(tab) {
  $("#preview-view").hidden = tab !== "preview"; $("#runtime-view").hidden = tab !== "runtime";
  $$(`[data-right-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.rightTab === tab));
}

function setupEvents() {
  document.addEventListener("click", (event) => {
    const panel = event.target.closest("[data-panel]")?.dataset.panel;
    if (panel) { setSidebarView(panel); return; }
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action) {
      const actions = { "new-project": newProject, "open-project": openProject, "import-zip": () => $("#zip-input").click(), "save-project": saveProjectToDisk, "export-project": exportProject, "new-file": askNewFile, "new-folder": askNewFolder, "refresh-tree": renderTree, run: runActiveFile, "stop-run": stopActiveRun, "clear-console": clearConsole, "refresh-preview": refreshPreview, "format-file": formatActiveFile, "replace-search": replaceSearchMatches, "mark-clean": markAllClean, settings: () => showModal("settings-modal"), help: () => showModal("help-modal"), "close-modal": closeModal, "open-runtime": () => { closeModal(); switchRightTab("runtime"); }, "toggle-console": () => { state.consoleCollapsed = !state.consoleCollapsed; $("#console-body").style.display = state.consoleCollapsed ? "none" : "block"; }, "toggle-sidebar": () => { $(".sidebar").classList.toggle("is-hidden"); }, "toggle-right-panel": () => { $(".right-panel").classList.toggle("is-hidden"); }, "project-menu": async () => { syncEditorToFile(); await saveWorkspace(true); showModal("projects-modal"); await renderProjectList(); }, "save-runtime": () => { state.settings.runtimeEndpoint = $("#runtime-endpoint").value.trim() || DEFAULT_RUNTIME_ENDPOINT; state.settings.runtimeLanguage = $("#runtime-language").value || "auto"; state.settings.runtimeVersion = $("#runtime-version").value.trim() || "*"; localStorage.setItem("browser-ide-runtime-endpoint", state.settings.runtimeEndpoint); localStorage.setItem("browser-ide-runtime-language", state.settings.runtimeLanguage); localStorage.setItem("browser-ide-runtime-version", state.settings.runtimeVersion); setStatus("Runtime settings saved", "success"); appendConsole("Runtime settings saved.", "success"); } }; actions[action]?.(); return;
    }
    if (event.target === $("#modal-backdrop")) { closeModal(); return; }
    if (event.target === $("#command-palette")) { closeCommandPalette(); return; }
    const rightTab = event.target.closest("[data-right-tab]")?.dataset.rightTab; if (rightTab) switchRightTab(rightTab);
    const consoleTab = event.target.closest("[data-console-tab]")?.dataset.consoleTab; if (consoleTab) { $("#console-output").hidden = consoleTab !== "output"; $("#problems-output").hidden = consoleTab !== "problems"; $$(`[data-console-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.consoleTab === consoleTab)); }
  });
  $("#directory-input").addEventListener("change", (event) => importDirectoryFiles(event.target.files));
  $("#zip-input").addEventListener("change", (event) => event.target.files[0] && importZip(event.target.files[0]));
  $("#runtime-endpoint").value = state.settings.runtimeEndpoint;
  $("#runtime-language").value = state.settings.runtimeLanguage;
  $("#runtime-version").value = state.settings.runtimeVersion;
  ["search-query", "search-replace", "search-case", "search-word"].forEach((id) => { const field = $(`#${id}`); field?.addEventListener(field.type === "checkbox" ? "change" : "input", renderSearchResults); });
  $("#command-query").addEventListener("input", () => { state.commandSelection = 0; renderCommandList(); });
  $("#command-query").addEventListener("keydown", (event) => {
    const items = $$(".command-item");
    if (event.key === "ArrowDown") { event.preventDefault(); state.commandSelection = Math.min(state.commandSelection + 1, Math.max(0, items.length - 1)); renderCommandList(); }
    if (event.key === "ArrowUp") { event.preventDefault(); state.commandSelection = Math.max(0, state.commandSelection - 1); renderCommandList(); }
    if (event.key === "Enter") { event.preventDefault(); items[state.commandSelection]?.click(); }
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!$("#command-palette").hidden) { closeCommandPalette(); return; }
      if (!$("#modal-backdrop").hidden) { closeModal(); return; }
    }
    const modifier = event.ctrlKey || event.metaKey; if (!modifier) return;
    if (event.key.toLowerCase() === "p") { event.preventDefault(); openCommandPalette(); return; }
    if (event.key.toLowerCase() === "f" && event.shiftKey) { event.preventDefault(); setSidebarView("search"); return; }
    if (event.key.toLowerCase() === "s") { event.preventDefault(); event.shiftKey ? exportProject() : saveWorkspace(); }
    if (event.key === "Enter") { event.preventDefault(); runActiveFile(); }
    if (event.key.toLowerCase() === "w") { event.preventDefault(); if (state.currentPath) closeFile(state.currentPath); }
  });
  window.addEventListener("beforeunload", () => { syncEditorToFile(); if (state.project) localStorage.setItem(`browser-ide-project:${state.project.id}`, JSON.stringify(state.project)); });
}

async function boot() {
  registerServiceWorker();
  try { await loadWorkspace(); } catch { state.project = createProject(); setProjectBaseline(); state.currentPath = firstFile()?.path || null; state.openFiles = state.currentPath ? [state.currentPath] : []; }
  setupEvents(); renderAll(); if (state.currentPath) openFile(state.currentPath); setStatus("Ready");
}

boot();

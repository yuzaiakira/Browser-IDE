import { createAppState, DEFAULT_RUNTIME_ENDPOINT } from "./core/state.js";
import { createProjectStore } from "./storage/project-store.js";
import { extension, fileName, parentPath, validateWorkspacePath } from "./shared/paths.js";
import { byteLength, contentEquals, isBinaryContent } from "./shared/files.js";
import { VirtualFileSystem } from "./workspace/virtual-file-system.js";
import { ProjectLifecycle } from "./workspace/project-lifecycle.js";
import { findSearchMatches, searchPattern } from "./search/workspace-search.js";
import { buildPreviewDocument as buildWorkspacePreview, getPreviewDiagnostics } from "./preview/preview-builder.js";
import { runJavaScriptInSandbox } from "./runtime/javascript-runner.js";
import { runPythonLocally } from "./runtime/python-runtime.js";
import { transpileTypeScript } from "./runtime/typescript-runtime.js";
import { describeRemoteEndpoint, executeRemote, remoteLanguages, remoteSourceFiles } from "./runtime/remote-executor.js";
import { entriesFromDirectoryFiles, entriesFromZipFile, readDirectoryHandle } from "./workspace/project-import.js";
import { writeDirectoryHandle } from "./workspace/project-export.js";
import { createProjectTemplate, projectTemplateNames } from "./workspace/project-templates.js";
import { fileLanguage, languageByExtension } from "./editor/languages.js";
import { renderFileTree } from "./ui/file-tree.js";
import { saveRuntimeSettings as persistRuntimeSettings } from "./settings/runtime-settings.js";
import { ConsoleView } from "./terminal/console-view.js";
import { RuntimeRunController } from "./runtime/run-controller.js";
import { DialogManager } from "./ui/dialog-manager.js";
import { registerApplicationEvents } from "./ui/app-events.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const dialogManager = new DialogManager($("#modal-backdrop"), document);
const uid = () => globalThis.crypto?.randomUUID?.() || `project-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const clone = (value) => {
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)]));
  return value;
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

const state = createAppState();
const runtimeRuns = new RuntimeRunController();
const projectStore = createProjectStore();
const projectLifecycle = new ProjectLifecycle(projectStore);
let gitRepository = null;
let gitRepositoryProjectId = null;
const consoleView = new ConsoleView({
  output: $("#console-output"),
  problems: $("#problems-output"),
  problemCount: $("#problem-count"),
  runtimeLabel: $("#runtime-label")
});

function attachFileSystem(project) {
  state.fileSystem = new VirtualFileSystem(project.entries || []);
  project.entries = state.fileSystem.snapshot();
}

function syncProjectEntries() {
  if (state.project && state.fileSystem) state.project.entries = state.fileSystem.entries;
}

function workspaceEntries() {
  return state.fileSystem?.snapshot() || state.project?.entries || [];
}

function findEntry(path) {
  try {
    return state.fileSystem ? state.fileSystem.get(path) : state.project?.entries.find((entry) => entry.path === path) || null;
  } catch {
    return null;
  }
}

async function activateProject(project, message = "", { saveCurrent = true, persist = true } = {}) {
  if (saveCurrent && state.project && !await saveWorkspace(true)) return false;
  // Detach the prior editor before changing the project model; openFile() syncs
  // the current editor first, so leaving it attached could overwrite a same-
  // named file in the incoming project with text from the outgoing project.
  createEditor(null);
  const nextProject = clone(project);
  const nextFileSystem = new VirtualFileSystem(nextProject.entries || []);
  nextProject.entries = nextFileSystem.entries;
  if (persist) await projectLifecycle.put(nextProject);
  clearTimeout(state.saveTimer);
  state.project = nextProject;
  state.fileSystem = nextFileSystem;
  state.projectConflict = false;
  $("#conflict-save-copy").hidden = true;
  setProjectBaseline();
  state.currentPath = firstFile()?.path || null;
  state.openFiles = state.currentPath ? [state.currentPath] : [];
  state.expandedPaths = new Set(state.project.entries.filter((entry) => entry.kind === "folder").map((entry) => entry.path));
  renderAll();
  if (state.currentPath) openFile(state.currentPath); else createEditor(null);
  clearConsole();
  closeModal();
  if (message) appendConsole(message, "success");
  return true;
}

function createProject(name = "starter-project", entries = defaultFiles) {
  return { id: uid(), name: name || "untitled-project", entries: clone(entries), updatedAt: Date.now() };
}

function setProjectBaseline() {
  syncProjectEntries();
  state.baselineEntries = clone(state.project?.entries || []);
}

function isFile(entry) { return entry?.kind === "file"; }

function projectDate(project) {
  return new Date(project.updatedAt || Date.now()).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

async function renderProjectList() {
  const list = $("#project-list");
  if (!list) return;
  list.replaceChildren();
  const projects = (await projectLifecycle.list()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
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
  if (id === state.project?.id) return;
  try {
    const target = await projectLifecycle.switchTo(id, () => state.project ? saveWorkspace(true) : true);
    if (target) await activateProject(target, `Opened ${target.name}.`, { saveCurrent: false, persist: false });
  } catch (error) {
    setStatus("Could not switch projects", "error");
    appendConsole(`Could not switch projects: ${error.message || error}`, "error");
  }
}

async function renameProject(id) {
  const target = await projectLifecycle.get(id);
  if (!target) return;
  const next = prompt("Project name", target.name);
  if (!next?.trim() || next.trim() === target.name) return;
  try {
    const renamed = await projectLifecycle.rename(id, next);
    if (!renamed) return;
    if (renamed.id === state.project?.id) {
      state.project.name = renamed.name;
      state.project.updatedAt = renamed.updatedAt;
      renderProjectMeta();
    }
    await renderProjectList();
    setStatus("Project renamed", "success");
  } catch (error) {
    setStatus("Could not rename project", "error");
    appendConsole(`Could not rename project: ${error.message || error}`, "error");
  }
}

async function deleteSavedProject(id) {
  if (id === state.project?.id) {
    alert("Open another project before deleting the active one.");
    return;
  }
  const target = (await projectLifecycle.list()).find((project) => project.id === id);
  if (!target || !confirm(`Delete ${target.name}?`)) return;
  await projectLifecycle.remove(id);
  await renderProjectList();
  setStatus("Project deleted", "success");
}

async function loadWorkspace() {
  state.project = await projectLifecycle.load(() => createProject());
  attachFileSystem(state.project);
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
  if (state.projectConflict) { setStatus("Project changed in another tab · save a copy before leaving", "error"); return false; }
  const expectedUpdatedAt = state.project.updatedAt ?? null;
  const nextUpdatedAt = Math.max(Date.now(), Number(expectedUpdatedAt || 0) + 1);
  try {
    syncEditorToFile();
    syncProjectEntries();
    state.project.updatedAt = nextUpdatedAt;
    await projectLifecycle.save(state.project, expectedUpdatedAt);
    setDirty(false);
    $("#conflict-save-copy").hidden = true;
    renderSourceChanges();
    if (!silent) setStatus("Saved to this browser", "success");
    else setStatus("Saved locally");
    return true;
  } catch (error) {
    state.project.updatedAt = expectedUpdatedAt;
    if (error.code === "PROJECT_CONFLICT") {
      state.projectConflict = true;
      $("#conflict-save-copy").hidden = false;
      setDirty(true);
      setStatus("Project changed in another tab · save a copy to keep these edits", "error");
      appendConsole(`Could not save workspace: ${error.message}`, "error");
      return false;
    }
    setStatus("Could not save workspace", "error");
    appendConsole(`Could not save workspace: ${error.message || error}`, "error");
    return false;
  }
}

async function saveConflictCopy() {
  if (!state.projectConflict) return;
  try {
    syncEditorToFile(); syncProjectEntries();
    const copy = clone(state.project);
    copy.id = uid();
    copy.name = `${copy.name || "untitled-project"} (conflict copy)`;
    copy.updatedAt = Date.now();
    await projectLifecycle.put(copy);
    state.project = copy;
    state.projectConflict = false;
    $("#conflict-save-copy").hidden = true;
    setDirty(false);
    setProjectBaseline();
    renderAll();
    setStatus("Saved your edits as a separate project", "success");
    appendConsole(`Saved this tab's edits as ${copy.name}.`, "success");
  } catch (error) {
    appendConsole(`Could not save a conflict copy: ${error.message || error}`, "error");
  }
}

function syncEditorToFile() {
  if (!state.editorView || !state.currentPath) return;
  const entry = findEntry(state.currentPath);
  if (entry && isFile(entry)) {
    state.fileSystem.updateFile(state.currentPath, state.editorView.state.doc.toString());
  }
}

function iconForPath(path) {
  const ext = extension(path);
  const symbols = { js: "JS", mjs: "JS", ts: "TS", py: "PY", html: "◇", htm: "◇", css: "#", scss: "#", json: "{}", md: "M", markdown: "M", java: "☕", c: "C", h: "C", cpp: "C+", rs: "R", go: "G" };
  const icon = document.createElement("span");
  icon.className = `tree-icon file-icon-${languageByExtension[ext] || "default"}`;
  icon.textContent = symbols[ext] || "·";
  return icon;
}

function renderTree() {
  if (!state.project) return;
  renderFileTree({
    container: $("#file-tree"),
    entries: workspaceEntries(),
    expandedPaths: state.expandedPaths,
    currentPath: state.currentPath,
    clipboard: state.clipboard,
    iconForPath,
    onOpen: openFile,
    onToggle: toggleFolder,
    onFocus: focusTreePath,
    onRename: renameEntry,
    onContextMenu: openFileContextMenu,
    onMove: (path, folderPath) => moveEntry(path || state.draggedPath, folderPath),
    isDragging: () => Boolean(state.draggedPath),
    onDragStart: (path, dataTransfer) => {
      state.draggedPath = path;
      state.contextTargetPath = path;
      dataTransfer?.setData("text/plain", path);
      if (dataTransfer) dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => {
      state.draggedPath = null;
      $$(".tree-row.drop-target").forEach((item) => item.classList.remove("drop-target"));
    }
  });
}

function closeFileContextMenu() {
  $("#file-context-menu").hidden = true;
  state.contextTargetPath = null;
}

function openFileContextMenu(path, x, y) {
  const entry = findEntry(path);
  const menu = $("#file-context-menu");
  if (!entry || !menu) return;
  state.contextTargetPath = path;
  menu.replaceChildren();
  const commands = [
    ...(entry.kind === "file" ? [{ id: "open", label: "Open" }] : []),
    { id: "new-file", label: "New file here" },
    { id: "new-folder", label: "New folder here" },
    { id: "rename", label: "Rename" },
    { id: "duplicate", label: "Duplicate" },
    { id: "cut", label: "Cut" },
    { id: "copy", label: "Copy" },
    ...(state.clipboard ? [{ id: "paste", label: entry.kind === "folder" ? "Paste into folder" : "Paste beside" }] : []),
    { id: "delete", label: "Delete" }
  ];
  for (const command of commands) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.dataset.contextAction = command.id;
    button.textContent = command.label;
    menu.append(button);
  }
  menu.hidden = false;
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - 210))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - Math.min(commands.length * 34 + 12, 340)))}px`;
  menu.querySelector("button")?.focus();
}

function runFileContextAction(action) {
  const path = state.contextTargetPath;
  const target = path ? findEntry(path) : null;
  closeFileContextMenu();
  if (!target && action !== "paste") return;
  const parent = target?.kind === "folder" ? target.path : parentPath(path || "");
  if (action === "open") openFile(path);
  else if (action === "new-file") askNewFile(parent ? `${parent}/new-file.js` : "new-file.js");
  else if (action === "new-folder") askNewFolder(parent ? `${parent}/new-folder` : "new-folder");
  else if (action === "rename") renameEntry(path);
  else if (action === "duplicate") duplicateEntry(path);
  else if (action === "cut") cutEntry(path);
  else if (action === "copy") copyEntry(path);
  else if (action === "paste") pasteEntry(path);
  else if (action === "delete") deleteEntry(path);
}

function focusTreePath(path) {
  $$("#file-tree .tree-row").find((row) => row.dataset.path === path)?.focus({ preventScroll: true });
}

function toggleFolder(path) { state.expandedPaths.has(path) ? state.expandedPaths.delete(path) : state.expandedPaths.add(path); renderTree(); }

function remapEntryPath(candidate, source, destination, isFolder) {
  return candidate === source || (isFolder && candidate?.startsWith(`${source}/`))
    ? `${destination}${candidate.slice(source.length)}`
    : candidate;
}

function expandPathParents(path) {
  let parent = parentPath(path);
  while (parent) {
    state.expandedPaths.add(parent);
    parent = parentPath(parent);
  }
}

function setSidebarView(view) {
  const next = ["explorer", "search", "source"].includes(view) ? view : "explorer";
  const sidebar = $(".sidebar");
  const mobile = matchMedia("(max-width: 760px)").matches;
  if (mobile && state.sidebarView === next && sidebar.classList.contains("mobile-open")) {
    sidebar.classList.remove("mobile-open");
    $$(`[data-panel]`).forEach((button) => button.classList.remove("active"));
    return;
  }
  state.sidebarView = next;
  sidebar.classList.remove("is-hidden");
  sidebar.classList.toggle("mobile-open", mobile);
  $("#explorer-view").hidden = next !== "explorer";
  $("#search-view").hidden = next !== "search";
  $("#source-view").hidden = next !== "source";
  $$(`[data-panel]`).forEach((button) => button.classList.toggle("active", button.dataset.panel === next));
  if (next === "search") { renderSearchResults(); $("#search-query")?.focus(); }
  if (next === "source") { renderSourceChanges(); renderGitStatus(); }
}

async function activeGitRepository() {
  if (!state.project) throw new Error("Open a workspace before using Git.");
  if (!gitRepository || gitRepositoryProjectId !== state.project.id) {
    const { getBrowserGitRepository } = await import("./workspace/local-git.js");
    gitRepository = await getBrowserGitRepository(state.project.id);
    gitRepositoryProjectId = state.project.id;
  }
  return gitRepository;
}

function showGitMessage(message, tone = "") {
  const output = $("#git-output");
  output.textContent = message;
  output.classList.toggle("error", tone === "error");
}

async function renderGitStatus() {
  try {
    const repository = await activeGitRepository();
    const initialized = await repository.isInitialized();
    $("#git-init").hidden = initialized;
    $("#git-controls").hidden = !initialized;
    if (!initialized) { showGitMessage("Initialize a browser-local repository for this project."); return; }
    const [status, branches, history] = await Promise.all([
      repository.status(workspaceEntries()), repository.branches(), repository.log(8)
    ]);
    $("#git-branch-label").textContent = `Branch: ${branches.current || "detached HEAD"}`;
    const branchSelect = $("#git-branch-select");
    branchSelect.replaceChildren();
    for (const name of branches.names) {
      const option = document.createElement("option"); option.value = name; option.textContent = name;
      option.selected = name === branches.current; branchSelect.append(option);
    }
    const list = $("#git-status");
    list.replaceChildren();
    if (!status.length) {
      const empty = document.createElement("p"); empty.className = "git-empty"; empty.textContent = "Working tree clean."; list.append(empty);
    }
    for (const row of status) {
      const item = document.createElement("div"); item.className = "git-file-row";
      const name = document.createElement("span"); name.className = "git-file-name"; name.textContent = row.path; name.title = row.path;
      item.append(name);
      if (row.worktree !== row.stage) item.append(gitButton("Stage", "git-stage", row.path));
      if (row.stage !== row.head && row.stage !== 0) item.append(gitButton("Unstage", "git-unstage", row.path));
      const diff = gitButton("Diff", "git-show-diff", row.path); item.append(diff);
      item.append(gitButton("Discard", "git-discard", row.path));
      list.append(item);
    }
    const historyList = $("#git-history");
    historyList.replaceChildren();
    for (const item of history) {
      const row = document.createElement("li");
      row.textContent = `${item.oid.slice(0, 7)} ${item.commit.message.trim()} · ${item.commit.author.name}`;
      historyList.append(row);
    }
    showGitMessage(`${status.length} changed file(s) · local Git data stays in this browser.`);
  } catch (error) {
    showGitMessage(error.message || String(error), "error");
  }
}

function gitButton(label, action, path) {
  const button = document.createElement("button");
  button.type = "button"; button.className = "git-small-button"; button.dataset.action = action;
  button.dataset.gitPath = path; button.textContent = label; button.title = `${label} ${path}`;
  return button;
}

async function reloadWorkspaceFromGit(repository) {
  const previousPath = state.currentPath;
  state.fileSystem = new VirtualFileSystem(await repository.readWorkspace());
  syncProjectEntries();
  state.currentPath = findEntry(previousPath)?.kind === "file" ? previousPath : firstFile()?.path || null;
  state.openFiles = state.openFiles.filter((path) => findEntry(path)?.kind === "file");
  if (state.currentPath && !state.openFiles.includes(state.currentPath)) state.openFiles.push(state.currentPath);
  createEditor(findEntry(state.currentPath));
  renderAll();
  setDirty(true);
  scheduleSave();
}

async function runGitAction(action, path = "") {
  try {
    const repository = await activeGitRepository();
    if (action === "git-init") {
      await repository.initialize(workspaceEntries());
      showGitMessage("Local repository initialized.");
    } else if (action === "git-stage") {
      await repository.status(workspaceEntries()); await repository.stage(path);
    } else if (action === "git-unstage") {
      await repository.unstage(path);
    } else if (action === "git-commit") {
      const message = $("#git-commit-message").value;
      const author = { name: $("#git-author-name").value, email: $("#git-author-email").value };
      const oid = await repository.commit(message, author);
      $("#git-commit-message").value = "";
      showGitMessage(`Created commit ${oid.slice(0, 7)}.`);
    } else if (action === "git-new-branch") {
      const name = window.prompt("New branch name");
      if (name === null) return;
      await repository.createBranch(name);
      await repository.checkout(name);
    } else if (action === "git-checkout") {
      const name = $("#git-branch-select").value;
      if (name && name !== (await repository.branches()).current) {
        if (!window.confirm(`Switch to ${name}? Git will keep its normal safeguards for uncommitted changes.`)) return;
        await repository.checkout(name);
        await reloadWorkspaceFromGit(repository);
      }
    } else if (action === "git-show-diff") {
      const result = await repository.diff(path);
      const output = $("#git-diff"); output.hidden = false;
      output.textContent = result.binary ? `${path}\nBinary file · ${result.beforeBytes} bytes → ${result.afterBytes} bytes` :
        [`--- HEAD/${path}`, `+++ WORKTREE/${path}`, ...result.lines.map((line) => `${line.type === "addition" ? "+" : line.type === "deletion" ? "-" : " "}${line.text}`)].join("\n");
    } else if (action === "git-discard") {
      if (!window.confirm(`Discard changes to ${path}? This restores the committed version and cannot be undone.`)) return;
      const restored = await repository.discard(path);
      if (restored.deleted) state.fileSystem.delete(path);
      else state.fileSystem.updateFile(path, restored.content);
      syncProjectEntries();
      if (state.currentPath === path) {
        if (restored.deleted) { state.currentPath = firstFile()?.path || null; if (state.currentPath && !state.openFiles.includes(state.currentPath)) state.openFiles.push(state.currentPath); }
        createEditor(findEntry(state.currentPath));
      }
      renderAll(); setDirty(true); scheduleSave();
    }
    await renderGitStatus();
  } catch (error) {
    showGitMessage(error.message || String(error), "error");
    appendConsole(`Git: ${error.message || error}`, "error");
  }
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
  for (const entry of workspaceEntries().filter(isFile)) {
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
  for (const entry of workspaceEntries().filter(isFile)) {
    const matches = entry.content?.match(regex);
    if (!matches?.length) continue;
    replacements += matches.length;
    state.fileSystem.updateFile(entry.path, entry.content.replace(regex, replacement));
  }
  if (!replacements) { setStatus("No matches to replace", "info"); return; }
  syncProjectEntries();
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
  const after = new Map(workspaceEntries().filter(isFile).map((entry) => [entry.path, entry.content]));
  const changes = [];
  for (const [path, content] of after) {
    if (!before.has(path)) changes.push({ path, kind: "new", symbol: "A" });
    else if (!contentEquals(before.get(path), content)) changes.push({ path, kind: "modified", symbol: "M" });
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
  state.baselineEntries = clone(workspaceEntries());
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

function createEditor(entry) {
  const generation = ++state.editorGeneration;
  if (state.editorView) state.editorView.destroy();
  state.editorView = null;
  const editorHost = $("#editor"); editorHost.replaceChildren();
  if (!entry || !isFile(entry)) { $("#empty-editor").hidden = false; return; }
  if (isBinaryContent(entry.content)) {
    $("#empty-editor").hidden = true;
    const notice = document.createElement("div");
    notice.className = "binary-file-notice";
    notice.textContent = `Binary file · ${byteLength(entry.content).toLocaleString()} bytes · preserved in the workspace`;
    editorHost.append(notice);
    state.editorView = null;
    return;
  }
  $("#empty-editor").hidden = true;
  import("./editor/code-editor.js").then(({ createCodeEditor }) => {
    if (generation !== state.editorGeneration || state.currentPath !== entry.path) return;
    state.editorView = createCodeEditor({
      host: editorHost,
      entry,
      onDocumentChange: (content) => {
        const current = findEntry(state.currentPath);
        if (current) state.fileSystem.updateFile(state.currentPath, content);
        setDirty(true);
        scheduleSave();
      },
      onCursorChange: updateCursor,
      onLanguageError: (error) => appendConsole(`Could not load syntax highlighting: ${error.message || error}`, "error")
    });
  }).catch((error) => appendConsole(`Could not load the code editor: ${error.message || error}`, "error"));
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
  try {
    syncEditorToFile();
    const entry = state.fileSystem.createFile(path, content);
    syncProjectEntries();
    const parent = parentPath(entry.path);
    if (parent) state.expandedPaths.add(parent);
    renderTree();
    openFile(entry.path);
    setDirty(true);
    renderSourceChanges();
    scheduleSave();
    return true;
  } catch (error) {
    reportFileSystemError(error);
    return false;
  }
}

function addFolder(path) {
  try {
    const entry = state.fileSystem.createFolder(path);
    syncProjectEntries();
    let current = "";
    for (const part of entry.path.split("/")) {
      current = current ? `${current}/${part}` : part;
      state.expandedPaths.add(current);
    }
    renderTree();
    renderSourceChanges();
    setDirty(true);
    scheduleSave();
    return true;
  } catch (error) {
    reportFileSystemError(error);
    return false;
  }
}

function askNewFile(defaultPath = state.currentPath ? `${parentPath(state.currentPath) || "src"}/new-file.js` : "src/new-file.js") {
  const path = prompt("File path", defaultPath);
  if (!path) return;
  addFile(path);
}

function askNewFolder(defaultPath = "src/components") {
  const path = prompt("Folder path", defaultPath);
  if (!path) return;
  addFolder(path);
}

function renameEntry(path) {
  const entry = findEntry(path); if (!entry) return;
  const requested = prompt("Rename path", path);
  if (!requested) return;
  try {
    syncEditorToFile();
    const next = validateWorkspacePath(requested);
    if (next === path) return;
    state.fileSystem.rename(path, next);
    syncProjectEntries();
    state.currentPath = remapEntryPath(state.currentPath, path, next, entry.kind === "folder");
    state.openFiles = state.openFiles.map((item) => remapEntryPath(item, path, next, entry.kind === "folder"));
    const wasExpanded = state.expandedPaths.has(path);
    state.expandedPaths = new Set([...state.expandedPaths].map((item) => remapEntryPath(item, path, next, entry.kind === "folder")));
    if (wasExpanded) state.expandedPaths.add(next);
    expandPathParents(next);
    renderTree(); renderTabs(); renderProjectMeta();
    if (state.currentPath) createEditor(findEntry(state.currentPath));
    renderSourceChanges();
    setDirty(true);
    scheduleSave();
  } catch (error) {
    reportFileSystemError(error);
  }
}

function deleteEntry(path) {
  const entry = findEntry(path); if (!entry) return;
  if (!confirm(`Delete ${path}?`)) return;
  syncEditorToFile();
  state.fileSystem.delete(path);
  syncProjectEntries();
  state.openFiles = state.openFiles.filter((item) => item !== path && !(entry.kind === "folder" && item.startsWith(`${path}/`)));
  if (state.currentPath === path || (entry.kind === "folder" && state.currentPath?.startsWith(`${path}/`))) { state.currentPath = state.openFiles[0] || firstFile()?.path || null; state.currentPath ? openFile(state.currentPath) : (createEditor(null), renderTabs(), renderProjectMeta()); }
  renderTree(); renderTabs(); renderProjectMeta(); renderSourceChanges(); setDirty(true); scheduleSave();
}

function reportFileSystemError(error) {
  const message = error?.message || String(error);
  setStatus(message, "error");
  appendConsole(message, "error");
}

function uniqueCopyPath(sourcePath, destinationFolder = "") {
  const entry = findEntry(sourcePath);
  const name = fileName(sourcePath);
  const ext = entry?.kind === "file" ? extension(sourcePath) : "";
  const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
  let sequence = 1;
  while (true) {
    const suffix = sequence === 1 ? " copy" : ` copy ${sequence}`;
    const candidateName = `${stem}${suffix}${ext ? `.${ext}` : ""}`;
    const candidate = destinationFolder ? `${destinationFolder}/${candidateName}` : candidateName;
    if (!state.fileSystem.has(candidate)) return candidate;
    sequence += 1;
  }
}

function copyEntry(path) {
  syncEditorToFile();
  state.clipboard = { path, mode: "copy" };
  setStatus(`Copied ${path}`);
}

function cutEntry(path) {
  syncEditorToFile();
  state.clipboard = { path, mode: "cut" };
  renderTree();
  setStatus(`Ready to move ${path}`);
}

function pasteEntry(targetPath = state.contextTargetPath) {
  const clipboard = state.clipboard;
  if (!clipboard || !state.fileSystem.has(clipboard.path)) {
    setStatus("Copy or cut a file or folder first", "error");
    return false;
  }
  const target = targetPath ? findEntry(targetPath) : null;
  const destinationFolder = target?.kind === "folder" ? target.path : targetPath ? parentPath(target.path) : "";
  const requestedPath = clipboard.mode === "copy"
    ? uniqueCopyPath(clipboard.path, destinationFolder)
    : destinationFolder ? `${destinationFolder}/${fileName(clipboard.path)}` : fileName(clipboard.path);
  try {
    syncEditorToFile();
    if (clipboard.mode === "copy") state.fileSystem.copy(clipboard.path, requestedPath);
    else state.fileSystem.move(clipboard.path, requestedPath);
    syncProjectEntries();
    if (clipboard.mode === "cut") {
      state.openFiles = state.openFiles.map((openPath) => openPath === clipboard.path || openPath.startsWith(`${clipboard.path}/`)
        ? `${requestedPath}${openPath.slice(clipboard.path.length)}` : openPath);
      if (state.currentPath === clipboard.path || state.currentPath?.startsWith(`${clipboard.path}/`)) {
        state.currentPath = `${requestedPath}${state.currentPath.slice(clipboard.path.length)}`;
      }
      state.clipboard = null;
      if (state.currentPath) createEditor(findEntry(state.currentPath));
    }
    renderAll();
    setDirty(true);
    scheduleSave();
    return true;
  } catch (error) {
    reportFileSystemError(error);
    return false;
  }
}

function duplicateEntry(path) {
  try {
    syncEditorToFile();
    const duplicate = state.fileSystem.duplicate(path);
    syncProjectEntries();
    if (duplicate.kind === "file") openFile(duplicate.path);
    renderAll();
    setDirty(true);
    scheduleSave();
  } catch (error) {
    reportFileSystemError(error);
  }
}

function moveEntry(path, folderPath = "") {
  try {
    syncEditorToFile();
    const source = findEntry(path);
    const destinationPath = folderPath ? `${folderPath}/${fileName(path)}` : fileName(path);
    if (destinationPath === path) return;
    state.fileSystem.move(path, destinationPath);
    syncProjectEntries();
    state.openFiles = state.openFiles.map((openPath) => remapEntryPath(openPath, path, destinationPath, source.kind === "folder"));
    const nextCurrentPath = remapEntryPath(state.currentPath, path, destinationPath, source.kind === "folder");
    const currentPathChanged = nextCurrentPath !== state.currentPath;
    state.currentPath = nextCurrentPath;
    state.expandedPaths = new Set([...state.expandedPaths].map((openPath) => remapEntryPath(openPath, path, destinationPath, source.kind === "folder")));
    if (source.kind === "folder") state.expandedPaths.add(destinationPath);
    if (folderPath) state.expandedPaths.add(folderPath);
    expandPathParents(destinationPath);
    if (currentPathChanged && state.currentPath) createEditor(findEntry(state.currentPath));
    renderAll();
    setDirty(true);
    scheduleSave();
    return true;
  } catch (error) {
    reportFileSystemError(error);
    return false;
  }
}

function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[character])); }

function appendConsole(message, type = "output") {
  consoleView.append(message, type);
}

function clearConsole() { consoleView.clear(); }
function setRuntimeLabel(value) { consoleView.setRuntimeLabel(value); }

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

function isRunActive(run) { return runtimeRuns.isActive(run); }

function startRun(entry) {
  const run = runtimeRuns.start(entry);
  updateRunControls(true);
  return run;
}

function stopActiveRun() {
  const run = runtimeRuns.active;
  if (!run) return;
  showOutputTab();
  runtimeRuns.cancel(run);
  updateRunControls(false);
  setRuntimeLabel("Stopped");
  setStatus("Run stopped");
  appendConsole("Process stopped by user.", "info");
}

function finishRun(run, code = 0) {
  if (!isRunActive(run)) return;
  const elapsed = Math.max(1, Math.round(performance.now() - run.startedAt));
  appendConsole(`Process exited with code ${code} · ${elapsed} ms.`, code === 0 ? "success" : "error");
  runtimeRuns.finish(run);
  updateRunControls(false);
  setRuntimeLabel(code === 0 ? "Ready" : `Exit ${code}`);
  setStatus(code === 0 ? "Run completed" : "Run failed", code === 0 ? "success" : "error");
}

function getStdin() { return $("#stdin-input").value.replace(/\r\n/g, "\n"); }

function showPreview(html) { const frame = $("#preview-frame"); frame.srcdoc = html; $("#preview-empty").hidden = true; }

function buildPreviewDocument(activeEntry = findEntry(state.currentPath)) {
  return buildWorkspacePreview(workspaceEntries(), activeEntry);
}

async function runActiveFile() {
  if (runtimeRuns.active) { stopActiveRun(); return; }
  syncEditorToFile();
  const entry = findEntry(state.currentPath);
  if (!entry || !isFile(entry)) { appendConsole("Select a file to run.", "error"); return; }
  if (isBinaryContent(entry.content)) { appendConsole("Binary assets cannot be run as source code.", "error"); return; }
  const run = startRun(entry);
  showOutputTab();
  clearConsole();
  setRuntimeLabel(`Running ${fileName(entry.path)}`);
  setStatus("Running…");
  appendConsole(`› ${entry.path}`, "info");
  const language = fileLanguage(entry.path);
  try {
    let exitCode = 0;
    if (language === "html" || language === "css") {
      showPreview(buildPreviewDocument(entry));
      reportPreviewDiagnostics(entry);
      appendConsole("Preview updated.", "success");
    }
    else if (language === "javascript") {
      const executable = ["ts", "tsx"].includes(extension(entry.path)) ? await transpileTypeScript(entry.content, entry.path, {
        isActive: () => isRunActive(run),
        onLoading: () => appendConsole("Loading TypeScript compiler…", "info")
      }) : entry.content;
      if (!isRunActive(run)) return;
      exitCode = await runJavaScript(executable, run);
    }
    else if (language === "python") await runPython(entry.content, run);
    else exitCode = await runRemote(entry, run);
    if (isRunActive(run)) finishRun(run, exitCode);
  } catch (error) {
    if (run.canceled || error?.name === "AbortError") return;
    appendConsole(error.message || error, "error");
    if (isRunActive(run)) finishRun(run, 1);
  }
}

function runJavaScript(code, run) {
  $("#preview-empty").hidden = true;
  return runJavaScriptInSandbox({
    frame: $("#preview-frame"),
    windowObject: window,
    code,
    run,
    runId: run.id,
    isActive: () => isRunActive(run),
    onOutput: appendConsole
  });
}

async function runPython(code, run) {
  await runPythonLocally(code, {
    getStdin,
    isActive: () => isRunActive(run),
    onOutput: appendConsole,
    onLoading: () => appendConsole("Loading Python runtime (WebAssembly)…", "info")
  });
}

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
  const files = remoteSourceFiles(workspaceEntries(), entry, target.language);
  const names = files.map((file) => file.name).join("\n");
  const approved = window.confirm(`This run will send ${files.length} source file(s) and program input to ${describeRemoteEndpoint(state.settings.runtimeEndpoint)}. Continue?\n\n${names}`);
  if (!approved) {
    runtimeRuns.cancel(run);
    updateRunControls(false);
    setRuntimeLabel("Canceled");
    setStatus("Remote run canceled");
    appendConsole("Remote run canceled. No source was sent.", "info");
    return 0;
  }
  appendConsole(`Sending ${files.length} source file(s) to ${describeRemoteEndpoint(state.settings.runtimeEndpoint)}…`, "info");
  const result = await executeRemote(entry, target, {
    endpoint: state.settings.runtimeEndpoint,
    stdin: getStdin(),
    signal: run.controller.signal,
    files
  });
  result.output.forEach(({ text, type }) => appendConsole(text, type));
  return result.exitCode;
}

function reportPreviewDiagnostics(activeEntry) {
  for (const diagnostic of getPreviewDiagnostics(workspaceEntries(), activeEntry)) appendConsole(`Preview warning: ${diagnostic}`, "info");
}

function refreshPreview() {
  const activeEntry = findEntry(state.currentPath);
  showPreview(buildPreviewDocument(activeEntry));
  reportPreviewDiagnostics(activeEntry);
  appendConsole("Preview refreshed.", "info");
}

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
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  workspaceEntries().filter((entry) => entry.kind === "folder").forEach((entry) => zip.folder(entry.path));
  workspaceEntries().filter(isFile).forEach((entry) => zip.file(entry.path, entry.content));
  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
  downloadBlob(blob, `${state.project.name.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase() || "browser-project"}.zip`); appendConsole("Project exported as ZIP.", "success"); setStatus("Exported project", "success");
}

async function importZip(file) {
  try {
    const entries = await entriesFromZipFile(file);
    const name = file.name.replace(/\.zip$/i, "") || "imported-project";
    if (await activateProject(createProject(name, entries), `Imported ${file.name}.`)) setStatus("Project imported", "success");
  } catch (error) {
    appendConsole(`Could not import ZIP: ${error.message || error}`, "error");
  }
  $("#zip-input").value = "";
}

async function importDirectoryFiles(fileList) {
  if (!fileList?.length) return;
  try {
    const { rootName, entries } = await entriesFromDirectoryFiles(fileList);
    if (await activateProject(createProject(rootName, entries), `Opened ${rootName}.`)) setStatus("Folder imported", "success");
  } catch (error) {
    appendConsole(`Could not open folder: ${error.message || error}`, "error");
  }
  $("#directory-input").value = "";
}

async function openProject() {
  if (window.showDirectoryPicker) {
    try {
      const handle = await window.showDirectoryPicker({ mode: "read" });
      const entries = await readDirectoryHandle(handle);
      await activateProject(createProject(handle.name, entries), `Opened ${handle.name}.`);
      return;
    } catch (error) { if (error?.name === "AbortError") return; appendConsole(`Could not open folder: ${error.message}`, "error"); }
  }
  $("#directory-input").click();
}

async function saveProjectToDisk() {
  if (!await saveWorkspace()) return;
  if (!window.showDirectoryPicker) { appendConsole("The browser copy is saved. Use Export to download a ZIP for your filesystem.", "info"); return; }
  try {
    const directory = await window.showDirectoryPicker({ mode: "readwrite" });
    const result = await writeDirectoryHandle(directory, workspaceEntries(), {
      confirmDelete: (staleFiles) => {
        const sample = staleFiles.slice(0, 8).map((path) => `• ${path}`).join("\n");
        const remainder = staleFiles.length > 8 ? `\n… and ${staleFiles.length - 8} more` : "";
        return confirm(`The selected folder has ${staleFiles.length} file(s) that are not in this workspace. Syncing will delete them, including any binary or hidden files. Continue?\n\n${sample}${remainder}`);
      }
    });
    if (result.cancelled) {
      setStatus("Folder sync cancelled; no folder files were changed", "info");
      appendConsole(`Folder sync cancelled. ${result.staleFiles.length} extra file(s) were left untouched.`, "info");
      return;
    }
    setStatus("Workspace synced to selected folder", "success");
    appendConsole(`Folder sync complete: wrote ${result.writtenFiles} file(s), ensured ${result.createdOrEnsuredFolders} folder(s), and removed ${result.removedFiles} stale file(s).`, "success");
  } catch (error) { if (error?.name !== "AbortError") appendConsole(`Could not save folder: ${error.message}`, "error"); }
}

async function newProject() {
  const name = prompt("Project name", "untitled-project"); if (!name) return;
  const template = prompt(`Choose a starter template (${projectTemplateNames.join(", ")})`, "vanilla");
  if (!template) return;
  let entries;
  try { entries = createProjectTemplate(name, template); }
  catch (error) { alert(error.message); return; }
  const project = createProject(name, entries);
  await activateProject(project, `Created ${name}.`);
}

function renderAll() { renderTree(); renderTabs(); renderProjectMeta(); updateFileStatus(state.currentPath); renderSourceChanges(); }

function showModal(id) { dialogManager.show(id); }
function closeModal() { dialogManager.close(); }

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
}

function saveRuntimeSettings() {
  state.settings.runtimeEndpoint = $("#runtime-endpoint").value.trim() || DEFAULT_RUNTIME_ENDPOINT;
  state.settings.runtimeLanguage = $("#runtime-language").value || "auto";
  state.settings.runtimeVersion = $("#runtime-version").value.trim() || "*";
  const result = persistRuntimeSettings(undefined, state.settings);
  if (result.saved) {
    setStatus("Runtime settings saved", "success");
    appendConsole("Runtime settings saved.", "success");
  } else {
    const error = result.error;
    setStatus("Runtime settings apply until this tab closes", "error");
    appendConsole(`Could not persist runtime settings: ${error.message || error}`, "error");
  }
}

function switchRightTab(tab) {
  $("#preview-view").hidden = tab !== "preview"; $("#runtime-view").hidden = tab !== "runtime";
  $$(`[data-right-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.rightTab === tab));
}

function setupEvents() {
  const actions = {
    "new-project": newProject,
    "open-project": openProject,
    "import-zip": () => $("#zip-input").click(),
    "save-project": saveProjectToDisk,
    "export-project": exportProject,
    "new-file": askNewFile,
    "new-folder": askNewFolder,
    "refresh-tree": renderTree,
    run: runActiveFile,
    "stop-run": stopActiveRun,
    "clear-console": clearConsole,
    "refresh-preview": refreshPreview,
    "format-file": formatActiveFile,
    "replace-search": replaceSearchMatches,
    "mark-clean": markAllClean,
    settings: () => showModal("settings-modal"),
    help: () => showModal("help-modal"),
    "close-modal": closeModal,
    "open-runtime": () => { closeModal(); switchRightTab("runtime"); },
    "toggle-console": () => { state.consoleCollapsed = !state.consoleCollapsed; $("#console-body").style.display = state.consoleCollapsed ? "none" : "block"; },
    "toggle-sidebar": () => $(".sidebar").classList.toggle("is-hidden"),
    "toggle-right-panel": () => $(".right-panel").classList.toggle("is-hidden"),
    "toggle-preview-panel": () => $(".right-panel").classList.toggle("mobile-open"),
    "project-menu": async () => { syncEditorToFile(); await saveWorkspace(true); showModal("projects-modal"); await renderProjectList(); },
    "save-runtime": saveRuntimeSettings
  };
  for (const action of ["git-init", "git-commit", "git-new-branch", "git-checkout"]) {
    actions[action] = () => runGitAction(action);
  }
  actions["git-refresh"] = renderGitStatus;
  for (const action of ["git-stage", "git-unstage", "git-show-diff", "git-discard"]) {
    actions[action] = (event) => runGitAction(action, event.target.closest("[data-action]")?.dataset.gitPath);
  }
  actions["save-conflict-copy"] = saveConflictCopy;
  registerApplicationEvents({
    $, $$, documentObject: document, windowObject: window, state, dialogManager, actions,
    runFileContextAction, closeFileContextMenu, setSidebarView, moveEntry,
    importDirectoryFiles, importZip, renderSearchResults, renderCommandList,
    openCommandPalette, closeCommandPalette, copyEntry, cutEntry, pasteEntry,
    exportProject, saveWorkspace, runActiveFile, closeFile, switchRightTab
  });
}

async function boot() {
  registerServiceWorker();
  let loadError = null;
  try { await loadWorkspace(); } catch (error) {
    loadError = error;
    state.project = createProject();
    attachFileSystem(state.project);
    setProjectBaseline();
    state.currentPath = firstFile()?.path || null;
    state.openFiles = state.currentPath ? [state.currentPath] : [];
    setStatus("Could not load a saved project; opened a new workspace", "error");
    appendConsole(`Could not load a saved project: ${error.message || error}`, "error");
  }
  setupEvents(); renderAll(); if (state.currentPath) openFile(state.currentPath);
  if (loadError) setStatus("Loaded a new workspace; saved data could not be opened", "error");
  else setStatus("Ready");
}

boot();

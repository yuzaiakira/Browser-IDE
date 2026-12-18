import { createAppState, DEFAULT_RUNTIME_ENDPOINT } from "./core/state.js";
import { createProjectStore } from "./storage/project-store.js";
import { extension, fileName, normalizePath, parentPath, validateWorkspacePath } from "./shared/paths.js";
import { byteLength, contentEquals, isBinaryContent } from "./shared/files.js";
import { VirtualFileSystem } from "./workspace/virtual-file-system.js";
import { ProjectLifecycle } from "./workspace/project-lifecycle.js";
import { prepareWorkspaceReplacement, searchPattern, searchWorkspace } from "./search/workspace-search.js";
import { buildPreviewDocument as buildWorkspacePreview, getPreviewDiagnostics } from "./preview/preview-builder.js";
import { createPreviewController } from "./preview/preview-controller.js";
import { createPreviewViewportController } from "./preview/viewport-controller.js";
import { readWorkspacePackage } from "./workspace/browser-dependencies.js";
import { removePackageDependency, updatePackageManifest } from "./workspace/package-manager.js";
import { entriesFromDirectoryFiles, entriesFromZipFile, readDirectoryHandleSnapshot } from "./workspace/project-import.js";
import { writeDirectoryHandle } from "./workspace/project-export.js";
import { createProjectTemplate, projectTemplateDescriptions } from "./workspace/project-templates.js";
import { fileLanguage, languageByExtension } from "./editor/languages.js";
import { typeScriptWorkerController } from "./editor/typescript-analysis.js";
import { createLanguageNavigationController } from "./editor/language-navigation-controller.js";
import { renderFileTree } from "./ui/file-tree.js";
import { saveRuntimeSettings as persistRuntimeSettings } from "./settings/runtime-settings.js";
import { normalizeEditorSettings, saveEditorSettings } from "./settings/editor-settings.js";
import { createEditorSettingsController } from "./settings/settings-controller.js";
import { createKeyboardShortcutsController } from "./settings/keyboard-shortcuts-controller.js";
import { saveKeyboardShortcuts } from "./settings/keyboard-shortcuts.js";
import { createSettingsBundle, persistSettingsBundle } from "./settings/settings-transfer.js";
import { ConsoleView } from "./terminal/console-view.js";
import { VirtualShell } from "./terminal/virtual-shell.js";
import { RuntimeRunController } from "./runtime/run-controller.js";
import { createRemoteRuntimeController } from "./runtime/remote-runtime-controller.js";
import { pythonRuntime } from "./runtime/python-runtime.js";
import { createPythonPackageController } from "./runtime/python-package-controller.js";
import { PYODIDE_VERSION } from "./runtime/python-version.js";
import { createRuntimeOrchestrator } from "./runtime/runtime-orchestrator.js";
import { DebugRuntime } from "./runtime/debug-runtime.js";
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
const debugRuntime = new DebugRuntime();
const projectStore = createProjectStore();
const projectLifecycle = new ProjectLifecycle(projectStore);
const editorSettings = createEditorSettingsController({
  $, state,
  persistGlobal: (preferences) => saveEditorSettings(undefined, preferences),
  scheduleWorkspaceStateSave,
  persistWorkspaceStateNow,
  recreateEditor: (entry) => createEditor(entry),
  findEntry,
  setStatus,
  appendConsole,
  closeModal
});
const keyboardShortcuts = createKeyboardShortcutsController({ $, state, persist: saveKeyboardShortcuts });
keyboardShortcuts.bind();
let gitRepository = null;
let gitRepositoryProjectId = null;
let shellProjectId = null;
let workspaceShell = null;
const diagnosticsCache = new Map();
const diagnosticsTimers = new Map();
const diagnosticsRevisions = new Map();
let typeScriptAnalysisTimer = null;
const typeScriptAnalysis = typeScriptWorkerController;
typeScriptAnalysis.setCallbacks({
  onDiagnostics: ({ diagnostics, context }) => {
    const projectId = context?.projectId;
    if (!projectId || state.project?.id !== projectId) return;
    const byPath = new Map();
    for (const diagnostic of diagnostics) {
      const items = byPath.get(diagnostic.path) || [];
      items.push(diagnostic);
      byPath.set(diagnostic.path, items);
    }
    for (const entry of workspaceEntries()) {
      if (!isFile(entry) || !/\.tsx?$/i.test(entry.path) || typeof entry.content !== "string") continue;
      const key = `${projectId}\u0000${entry.path}`;
      const current = diagnosticsCache.get(key) || [];
      const syntax = current.filter((diagnostic) => diagnostic.source !== "typescript");
      diagnosticsCache.set(key, [...syntax, ...(byPath.get(entry.path) || [])]);
    }
    renderEditorDiagnostics();
    if (state.currentPath && state.editorView) {
      const diagnostics = diagnosticsCache.get(`${projectId}\u0000${state.currentPath}`) || [];
      import("./editor/code-editor.js").then(({ updateCodeEditorDiagnostics }) => updateCodeEditorDiagnostics(state.editorView, diagnostics));
    }
  },
  onError: (error, context) => {
    if (context?.projectId === state.project?.id) setStatus(`TypeScript analysis unavailable: ${error.message || error}`, "error");
  }
});
const consoleView = new ConsoleView({
  output: $("#console-output"),
  problems: $("#runtime-problems"),
  problemCount: $("#problem-count"),
  runtimeLabel: $("#runtime-label")
});
const pythonPackages = createPythonPackageController({
  $, documentObject: document, state, projectStore, runtime: pythonRuntime,
  runtimeVersion: PYODIDE_VERSION, captureWorkspaceState, setRuntimeLabel
});
const remoteRuntimeController = createRemoteRuntimeController({
  $, documentObject: document,
  getExecutionEndpoint: () => $("#runtime-endpoint").value.trim() || DEFAULT_RUNTIME_ENDPOINT
});

function attachFileSystem(project) {
  state.fileSystem = new VirtualFileSystem(project.entries || []);
  project.entries = state.fileSystem.snapshot();
}

function syncProjectEntries() {
  if (state.project && state.fileSystem) state.project.entries = state.fileSystem.entries;
}

function restoreWorkspaceState(project) {
  const saved = project.workspaceState || {};
  const files = new Set((project.entries || []).filter(isFile).map((entry) => entry.path));
  const folders = new Set((project.entries || []).filter((entry) => entry.kind === "folder").map((entry) => entry.path));
  state.currentPath = files.has(saved.currentPath) ? saved.currentPath : (project.entries || []).find(isFile)?.path || null;
  state.openFiles = [...new Set((Array.isArray(saved.openFiles) ? saved.openFiles : []).filter((path) => files.has(path)))];
  if (state.currentPath && !state.openFiles.includes(state.currentPath)) state.openFiles.push(state.currentPath);
  if (!state.openFiles.length && state.currentPath) state.openFiles = [state.currentPath];
  state.expandedPaths = new Set((Array.isArray(saved.expandedPaths) ? saved.expandedPaths : ["src", "examples"]).filter((path) => folders.has(path)));
  state.sidebarView = ["explorer", "search", "source"].includes(saved.sidebarView) ? saved.sidebarView : "explorer";
  state.consoleCollapsed = Boolean(saved.consoleCollapsed);
  state.recoveryRevision = Number(saved.recoveryRevision) || 0;
  const editorStates = saved.editorStates && typeof saved.editorStates === "object" ? saved.editorStates : {};
  state.project.workspaceState = {
    ...saved,
    editorStates: Object.fromEntries(Object.entries(editorStates).filter(([path]) => files.has(path)))
  };
  state.editorPreferences = saved.workspaceSpecificEditorSettings && saved.editorPreferences
    ? normalizeEditorSettings(saved.editorPreferences)
    : state.globalEditorPreferences;
}

function captureWorkspaceState() {
  if (!state.project) return;
  const previous = state.project.workspaceState || {};
  const editorStates = { ...(previous.editorStates || {}) };
  const editorPath = state.editorPath || state.currentPath;
  if (state.editorView?.workspaceSnapshot && editorPath) editorStates[editorPath] = state.editorView.workspaceSnapshot();
  state.project.workspaceState = {
    ...previous,
    openFiles: [...state.openFiles],
    currentPath: state.currentPath,
    expandedPaths: [...state.expandedPaths],
    sidebarView: state.sidebarView,
    consoleCollapsed: state.consoleCollapsed,
    editorStates
  };
}

function scheduleWorkspaceStateSave() {
  if (!state.project) return;
  clearTimeout(state.workspaceStateTimer);
  state.workspaceStateTimer = setTimeout(() => {
    state.workspaceStateTimer = null;
    captureWorkspaceState();
    projectStore.saveWorkspaceState(state.project.id, state.project.workspaceState).catch((error) => {
      setStatus("Could not save editor position", "error");
      appendConsole(`Could not save editor and workspace state: ${error.message || error}`, "error");
    });
  }, 400);
}

function persistWorkspaceStateNow() {
  if (!state.project) return;
  clearTimeout(state.workspaceStateTimer);
  state.workspaceStateTimer = null;
  captureWorkspaceState();
  return projectStore.saveWorkspaceState(state.project.id, state.project.workspaceState);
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
  if (persist) {
    const savedWorkspaceState = await projectStore.loadWorkspaceState(nextProject.id);
    if (savedWorkspaceState) nextProject.workspaceState = { ...(nextProject.workspaceState || {}), ...savedWorkspaceState };
  }
  const nextFileSystem = new VirtualFileSystem(nextProject.entries || []);
  nextProject.entries = nextFileSystem.entries;
  if (persist) await projectLifecycle.put(nextProject);
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  clearTimeout(state.workspaceStateTimer);
  state.workspaceStateTimer = null;
  clearTimeout(state.recoveryTimer);
  state.recoveryTimer = null;
  state.project = nextProject;
  state.fileSystem = nextFileSystem;
  restoreWorkspaceState(nextProject);
  state.projectConflict = false;
  $("#conflict-save-copy").hidden = true;
  setProjectBaseline();
  if (!state.currentPath) state.currentPath = firstFile()?.path || null;
  if (!state.openFiles.length && state.currentPath) state.openFiles = [state.currentPath];
  if (!state.expandedPaths.size) state.expandedPaths = new Set(state.project.entries.filter((entry) => entry.kind === "folder").map((entry) => entry.path));
  renderAll();
  setSidebarView(state.sidebarView);
  $("#console-body").style.display = state.consoleCollapsed ? "none" : "block";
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
  const savedWorkspaceState = await projectStore.loadWorkspaceState(state.project.id);
  if (savedWorkspaceState) state.project.workspaceState = { ...(state.project.workspaceState || {}), ...savedWorkspaceState };
  attachFileSystem(state.project);
  restoreWorkspaceState(state.project);
  setProjectBaseline();
  if (!state.currentPath) state.currentPath = firstFile()?.path || null;
  if (!state.openFiles.length && state.currentPath) state.openFiles = [state.currentPath];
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
  scheduleRecoverySnapshot();
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    saveWorkspace(true).catch(() => {});
  }, state.editorPreferences.autosaveDelay);
}

function recoveryKey(projectId = state.project?.id) {
  return projectId ? `${projectId}:${state.recoveryTabId}` : null;
}

function scheduleRecoverySnapshot() {
  clearTimeout(state.recoveryTimer);
  state.recoveryTimer = setTimeout(() => { void writeRecoverySnapshot(); }, 120);
}

function writeRecoverySnapshot() {
  if (!state.project) return Promise.resolve();
  clearTimeout(state.recoveryTimer);
  syncEditorToFile();
  syncProjectEntries();
  captureWorkspaceState();
  state.recoveryRevision = Math.max(Date.now(), state.recoveryRevision + 1);
  state.project.workspaceState = {
    ...state.project.workspaceState,
    recoveryOwner: state.recoveryTabId,
    recoveryRevision: state.recoveryRevision
  };
  const snapshot = {
    key: recoveryKey(),
    projectId: state.project.id,
    tabId: state.recoveryTabId,
    revision: state.recoveryRevision,
    baseUpdatedAt: state.project.updatedAt ?? null,
    capturedAt: Date.now(),
    project: clone(state.project)
  };
  state.recoveryWrite = state.recoveryWrite.catch(() => {}).then(() => projectStore.saveRecoverySnapshot(snapshot));
  state.recoveryWrite = state.recoveryWrite.catch((error) => {
    setStatus("Could not preserve unsaved changes", "error");
    appendConsole(`Could not preserve a recovery copy: ${error.message || error}`, "error");
  });
  return state.recoveryWrite;
}

async function saveWorkspace(silent = false) {
  if (state.projectConflict) { setStatus("Project changed in another tab · save a copy before leaving", "error"); return false; }
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  const expectedUpdatedAt = state.project.updatedAt ?? null;
  const nextUpdatedAt = Math.max(Date.now(), Number(expectedUpdatedAt || 0) + 1);
  try {
    if (state.editorPreferences.formatOnSave) await formatActiveFile({ quiet: true, duringSave: true });
    syncEditorToFile();
    syncProjectEntries();
    captureWorkspaceState();
    state.project.workspaceState = {
      ...state.project.workspaceState,
      recoveryOwner: state.recoveryTabId,
      recoveryRevision: state.recoveryRevision
    };
    state.project.updatedAt = nextUpdatedAt;
    await projectLifecycle.save(state.project, expectedUpdatedAt);
    clearTimeout(state.recoveryTimer);
    await state.recoveryWrite.catch(() => {});
    await projectStore.clearRecoverySnapshot(recoveryKey());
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
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    syncEditorToFile(); syncProjectEntries();
    const copy = clone(state.project);
    copy.id = uid();
    copy.name = `${copy.name || "untitled-project"} (conflict copy)`;
    copy.updatedAt = Date.now();
    await projectLifecycle.put(copy);
    await projectStore.clearRecoverySnapshot(recoveryKey()).catch(() => {});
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

function showNextRecoveryCandidate() {
  const candidate = state.pendingRecoveries.shift();
  state.activeRecovery = candidate || null;
  if (!candidate) {
    closeModal();
    return;
  }
  const current = candidate.currentProject;
  const canRestore = current && candidate.projectId === state.project?.id
    && Number(candidate.baseUpdatedAt ?? 0) === Number(current.updatedAt ?? 0);
  $("#recovery-project-name").textContent = candidate.project.name || "Untitled workspace";
  $("#recovery-details").textContent = `An unsaved browser session was captured ${new Date(candidate.capturedAt || Date.now()).toLocaleString()}. It contains ${(candidate.project.entries || []).filter(isFile).length} files.`;
  $("[data-action='recovery-restore']").hidden = !canRestore;
  dialogManager.show("recovery-modal");
}

async function loadRecoveryCandidates() {
  try {
    const records = await projectStore.listRecoverySnapshots();
    const candidates = [];
    for (const record of records) {
      const currentProject = await projectLifecycle.get(record.projectId);
      const savedState = currentProject?.workspaceState || {};
      const alreadySaved = record.tabId === savedState.recoveryOwner
        && Number(record.revision || 0) <= Number(savedState.recoveryRevision || 0);
      if (alreadySaved) {
        await projectStore.clearRecoverySnapshot(record.key).catch(() => {});
        continue;
      }
      candidates.push({ ...record, currentProject });
    }
    state.pendingRecoveries = candidates;
    showNextRecoveryCandidate();
  } catch (error) {
    setStatus("Could not check for recovered work", "error");
    appendConsole(`Could not check workspace recovery data: ${error.message || error}`, "error");
  }
}

async function dismissRecoveryCandidate() {
  const candidate = state.activeRecovery;
  if (!candidate) return;
  try {
    await projectStore.clearRecoverySnapshot(candidate.key);
    state.activeRecovery = null;
    setStatus("Kept the saved workspace version", "success");
    showNextRecoveryCandidate();
  } catch (error) {
    setStatus("Could not clear the recovery copy", "error");
    appendConsole(`Recovery data was kept because it could not be cleared: ${error.message || error}`, "error");
  }
}

async function recoverAsProject(candidate = state.activeRecovery) {
  if (!candidate) return false;
  try {
    const recovered = clone(candidate.project);
    recovered.id = uid();
    recovered.name = `${recovered.name || "untitled-project"} (recovered)`;
    recovered.updatedAt = Date.now();
    recovered.workspaceState = {
      ...(recovered.workspaceState || {}),
      recoveryOwner: state.recoveryTabId,
      recoveryRevision: Number(candidate.revision) || 0
    };
    await projectLifecycle.put(recovered);
    await projectStore.clearRecoverySnapshot(candidate.key);
    state.activeRecovery = null;
    await activateProject(recovered, `Recovered changes as ${recovered.name}.`, { saveCurrent: false, persist: false });
    if (candidate === state.pendingRecoveries[0]) state.pendingRecoveries.shift();
    showNextRecoveryCandidate();
    return true;
  } catch (error) {
    setStatus("Could not recover the workspace copy", "error");
    appendConsole(`Could not save recovered work as a project: ${error.message || error}`, "error");
    return false;
  }
}

async function restoreRecoveryCandidate() {
  const candidate = state.activeRecovery;
  if (!candidate) return;
  const currentProject = await projectLifecycle.get(candidate.projectId);
  if (!currentProject || Number(currentProject.updatedAt ?? 0) !== Number(candidate.baseUpdatedAt ?? 0)) {
    candidate.currentProject = currentProject;
    $("[data-action='recovery-restore']").hidden = true;
    setStatus("Saved project changed; recover the snapshot as a separate project", "error");
    return;
  }
  try {
    const recovered = clone(candidate.project);
    recovered.updatedAt = Math.max(Date.now(), Number(currentProject.updatedAt || 0) + 1);
    recovered.workspaceState = {
      ...(recovered.workspaceState || {}),
      recoveryOwner: state.recoveryTabId,
      recoveryRevision: Number(candidate.revision) || 0
    };
    await projectLifecycle.save(recovered, currentProject.updatedAt ?? null);
    await projectStore.clearRecoverySnapshot(candidate.key);
    state.activeRecovery = null;
    await activateProject(recovered, "Recovered unsaved workspace changes.", { saveCurrent: false, persist: false });
    setStatus("Recovered unsaved workspace changes", "success");
    showNextRecoveryCandidate();
  } catch (error) {
    if (error.code === "PROJECT_CONFLICT") {
      candidate.currentProject = await projectLifecycle.get(candidate.projectId);
      $("[data-action='recovery-restore']").hidden = true;
      setStatus("Saved project changed; recover the snapshot as a separate project", "error");
      return;
    }
    setStatus("Could not restore the recovery copy", "error");
    appendConsole(`Could not restore recovered changes: ${error.message || error}`, "error");
  }
}

function syncEditorToFile() {
  if (!state.editorView || !state.editorPath) return;
  const entry = findEntry(state.editorPath);
  if (entry && isFile(entry)) {
    state.fileSystem.updateFile(state.editorPath, state.editorView.state.doc.toString());
    if (state.project && state.editorView.workspaceSnapshot) {
      const previous = state.project.workspaceState || {};
      state.project.workspaceState = {
        ...previous,
        editorStates: { ...(previous.editorStates || {}), [state.editorPath]: state.editorView.workspaceSnapshot() }
      };
    }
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
  if (next === "source") { renderSourceChanges(); renderPackageManager(); renderGitStatus(); }
}

function renderPackageManager() {
  const list = $("#package-dependencies");
  if (!list) return;
  list.replaceChildren();
  if (!state.project) return;
  const { dependencies, error } = readWorkspacePackage(workspaceEntries());
  if (error) {
    $("#package-output").textContent = error;
    $("#package-output").classList.add("error");
    return;
  }
  $("#package-output").classList.remove("error");
  const packages = Object.entries(dependencies).sort(([first], [second]) => first.localeCompare(second));
  if (!packages.length) {
    const empty = document.createElement("p"); empty.className = "git-empty"; empty.textContent = "No package dependencies declared."; list.append(empty);
  }
  for (const [name, version] of packages) {
    const row = document.createElement("div"); row.className = "package-row";
    const label = document.createElement("span"); label.className = "package-name"; label.title = `${name}@${version}`; label.textContent = name;
    const versionLabel = document.createElement("span"); versionLabel.className = "package-version"; versionLabel.textContent = ` ${version}`; label.append(versionLabel);
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "package-remove"; remove.dataset.action = "remove-package"; remove.dataset.packageName = name; remove.textContent = "Remove"; remove.setAttribute("aria-label", `Remove ${name}`);
    row.append(label, remove); list.append(row);
  }
}

function persistPackageManifest(content) {
  syncEditorToFile();
  const packageFile = findEntry("package.json");
  if (packageFile?.kind === "file") state.fileSystem.updateFile("package.json", content);
  else state.fileSystem.createFile("package.json", content);
  if (state.currentPath === "package.json" && state.editorView) {
    state.editorView.dispatch({ changes: { from: 0, to: state.editorView.state.doc.length, insert: content } });
  }
  syncProjectEntries();
  renderAll();
  setDirty(true);
  scheduleSave();
}

function addPackageDependency() {
  const output = $("#package-output");
  try {
    const name = $("#package-name").value.trim();
    const version = $("#package-version").value.trim();
    const current = findEntry("package.json");
    const content = current?.kind === "file" && typeof current.content === "string" ? current.content : "";
    const next = updatePackageManifest(content, { name, version });
    persistPackageManifest(next);
    $("#package-name").value = "";
    $("#package-version").value = "";
    output.textContent = `Declared ${name}@${version}. The browser build resolves it from esm.sh when you build or run.`;
    output.classList.remove("error");
  } catch (error) {
    output.textContent = error.message || String(error);
    output.classList.add("error");
  }
}

function removePackageDependencyAction(event) {
  const output = $("#package-output");
  const name = event.target.closest("[data-package-name]")?.dataset.packageName;
  try {
    const current = findEntry("package.json");
    if (!current || current.kind !== "file" || typeof current.content !== "string") throw new Error("A readable package.json is required to remove a dependency.");
    persistPackageManifest(removePackageDependency(current.content, name));
    output.textContent = `Removed ${name} from package.json.`;
    output.classList.remove("error");
  } catch (error) {
    output.textContent = error.message || String(error);
    output.classList.add("error");
  }
}

async function clearDependencyCache() {
  const output = $("#package-output");
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const worker = navigator.serviceWorker?.controller || registration?.active;
    if (!worker) throw new Error("Dependency cache controls are available after the service worker is active.");
    const channel = new MessageChannel();
    const response = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out waiting for the dependency cache.")), 3000);
      channel.port1.onmessage = ({ data }) => { clearTimeout(timeout); resolve(data); };
    });
    worker.postMessage({ type: "clear-dependency-cache" }, [channel.port2]);
    const result = await response;
    if (!result?.ok) throw new Error(result?.error || "Could not clear the dependency cache.");
    output.textContent = `Cleared ${result.removed} cached browser package response(s).`;
    output.classList.remove("error");
  } catch (error) {
    output.textContent = error.message || String(error);
    output.classList.add("error");
  }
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
    const remotes = await repository.remotes();
    const remoteSelect = $("#git-remote-select");
    const selectedRemote = remoteSelect.value;
    remoteSelect.replaceChildren();
    for (const [index, remote] of remotes.entries()) {
      const option = document.createElement("option");
      option.value = remote.name;
      option.textContent = `${remote.name} · ${remote.url}`;
      option.selected = remote.name === selectedRemote || (!selectedRemote && index === 0);
      remoteSelect.append(option);
    }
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
  const remoteOperation = ["git-clone", "git-check-remote", "git-fetch", "git-pull", "git-push"].includes(action);
  try {
    const repository = await activeGitRepository();
    repository.onProgress = ({ operation, phase, loaded, total }) => {
      const progress = total ? ` ${loaded || 0}/${total}` : "";
      showGitMessage(`${operation}: ${phase || "working"}${progress}…`);
    };
    if (action === "git-init") {
      await repository.initialize(workspaceEntries());
      showGitMessage("Local repository initialized.");
    } else if (action === "git-clone") {
      await repository.cloneRemote({
        url: $("#git-remote-url").value,
        name: $("#git-remote-name").value || "origin",
        corsProxy: $("#git-cors-proxy").value,
        credentials: readGitCredentials()
      });
      await reloadWorkspaceFromGit(repository);
      const branch = (await repository.branches()).current;
      showGitMessage(`Cloned remote branch ${branch || "detached HEAD"} into this local workspace.`);
    } else if (action === "git-add-remote") {
      const remote = await repository.configureRemote($("#git-remote-name").value || "origin", $("#git-remote-url").value, $("#git-cors-proxy").value);
      showGitMessage(`Remote ${remote.name} configured as ${remote.url}. Credentials are not stored.`);
    } else if (action === "git-remove-remote") {
      const name = $("#git-remote-select").value;
      if (!name || !window.confirm(`Remove remote ${name}? Local commits and branches will stay in this browser.`)) return;
      await repository.removeRemote(name);
      showGitMessage(`Removed remote ${name}.`);
    } else if (action === "git-check-remote") {
      const info = await repository.remoteInfo($("#git-remote-select").value, readGitCredentials());
      const refs = Object.keys(info.refs || {}).length;
      showGitMessage(`Connected · ${info.capabilities?.join(", ") || "Git HTTP"} · ${refs} advertised refs.`);
    } else if (action === "git-fetch") {
      const result = await repository.fetchRemote($("#git-remote-select").value, readGitCredentials());
      showGitMessage(`Fetched ${result.ref || "remote refs"}. Pull to apply a fast-forward update.`);
    } else if (action === "git-pull") {
      await repository.status(workspaceEntries());
      const result = await repository.pullRemote($("#git-remote-select").value, { name: $("#git-author-name").value, email: $("#git-author-email").value }, readGitCredentials());
      await reloadWorkspaceFromGit(repository);
      showGitMessage(`Pull completed${result?.alreadyUpToDate ? " · already up to date" : ""}.`);
    } else if (action === "git-push") {
      await repository.status(workspaceEntries());
      const result = await repository.pushRemote($("#git-remote-select").value, readGitCredentials());
      showGitMessage(`Pushed ${result?.ref || "current branch"} to ${$("#git-remote-select").value}.`);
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
  } finally {
    if (remoteOperation) $("#git-remote-password").value = "";
  }
}

function readGitCredentials() {
  const username = $("#git-remote-username").value.trim();
  const password = $("#git-remote-password").value;
  return username || password ? { username, password } : null;
}

function renderSearchResults() {
  const results = $("#search-results");
  const summary = $("#search-summary");
  if (!results || !state.project) return;
  const query = $("#search-query")?.value || "";
  results.replaceChildren();
  if (summary) summary.textContent = "";
  if (!query.trim()) {
    const empty = document.createElement("div");
    empty.className = "sidebar-empty";
    empty.textContent = "Type a search query to scan this workspace.";
    results.append(empty);
    return;
  }
  const options = { caseSensitive: $("#search-case")?.checked, wholeWord: $("#search-word")?.checked };
  const search = searchWorkspace(workspaceEntries(), query, options, 200);
  if (summary && search.matchCount) {
    summary.textContent = `${search.matchCount} match${search.matchCount === 1 ? "" : "es"} in ${search.fileCount} file${search.fileCount === 1 ? "" : "s"}${search.truncated ? " · first 200 matching lines shown" : ""}`;
  }
  for (const match of search.results) {
    const result = document.createElement("button");
    result.type = "button";
    result.className = "search-result";
    const path = document.createElement("span");
    path.className = "search-result-path";
    const pathText = document.createElement("span");
    pathText.textContent = `${match.path}:${match.lineNumber}`;
    const count = document.createElement("span");
    count.className = "search-result-count";
    count.textContent = `${match.count} ${match.count === 1 ? "match" : "matches"}`;
    path.append(pathText, count);
    const line = document.createElement("span");
    line.className = "search-result-line";
    line.textContent = match.line;
    result.append(path, line);
    result.addEventListener("click", () => openSearchResult(match.path, match.lineNumber));
    results.append(result);
  }
  if (!search.matchCount) {
    const empty = document.createElement("div");
    empty.className = "sidebar-empty";
    empty.textContent = "No matches in this workspace.";
    results.append(empty);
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
  const plan = prepareWorkspaceReplacement(workspaceEntries(), query, replacement, options);
  if (plan.error) { setStatus(plan.error, "error"); return; }
  if (!plan.matchCount) { setStatus("No matches to replace", "info"); return; }
  state.pendingWorkspaceReplacement = { ...plan, query, replacement, options };
  renderReplacementPreview();
  $("#replace-preview").hidden = false;
  setStatus(`Review ${plan.matchCount} replacement${plan.matchCount === 1 ? "" : "s"} in ${plan.files.length} file${plan.files.length === 1 ? "" : "s"}.`, "info");
}

function renderReplacementPreview() {
  const plan = state.pendingWorkspaceReplacement;
  const list = $("#replace-preview-list");
  list.replaceChildren();
  if (!plan) return;
  $("#replace-preview-count").textContent = `${plan.matchCount} match${plan.matchCount === 1 ? "" : "es"} in ${plan.files.length} file${plan.files.length === 1 ? "" : "s"}`;
  for (const file of plan.files) {
    const row = document.createElement("article");
    row.className = "replace-preview-file";
    const heading = document.createElement("strong");
    heading.textContent = `${file.path} · ${file.matchCount}`;
    const before = file.before.split("\n");
    const after = file.after.split("\n");
    const regex = searchPattern(plan.query, plan.options);
    const first = regex.exec(file.before);
    const lineNumber = first ? file.before.slice(0, first.index).split("\n").length - 1 : 0;
    const sample = document.createElement("pre");
    sample.textContent = `− ${before[lineNumber] || ""}\n+ ${after[lineNumber] || ""}`;
    row.append(heading, sample);
    list.append(row);
  }
}

function cancelWorkspaceReplacement() {
  state.pendingWorkspaceReplacement = null;
  $("#replace-preview").hidden = true;
}

function applyWorkspaceReplacement() {
  const plan = state.pendingWorkspaceReplacement;
  if (!plan) return;
  if (plan.files.some((file) => findEntry(file.path)?.content !== file.before)) {
    cancelWorkspaceReplacement();
    setStatus("Workspace changed after this preview. Review the replacement again.", "error");
    return;
  }
  for (const file of plan.files) {
    if (file.path === state.currentPath && state.editorView) {
      state.editorView.dispatch({ changes: { from: 0, to: state.editorView.state.doc.length, insert: file.after } });
    } else state.fileSystem.updateFile(file.path, file.after);
  }
  state.lastWorkspaceReplacement = plan;
  state.pendingWorkspaceReplacement = null;
  $("#replace-preview").hidden = true;
  $("#undo-workspace-replace").hidden = false;
  syncProjectEntries();
  renderTree(); renderSearchResults(); renderSourceChanges(); setDirty(true); scheduleSave();
  appendConsole(`Replaced ${plan.matchCount} match${plan.matchCount === 1 ? "" : "es"} in ${plan.files.length} file${plan.files.length === 1 ? "" : "s"}.`, "success");
  setStatus("Workspace updated", "success");
}

function undoWorkspaceReplacement() {
  const plan = state.lastWorkspaceReplacement;
  if (!plan) return;
  if (plan.files.some((file) => findEntry(file.path)?.content !== file.after)) {
    state.lastWorkspaceReplacement = null;
    $("#undo-workspace-replace").hidden = true;
    setStatus("Some affected files changed after replacement; undo was canceled to preserve those edits.", "error");
    return;
  }
  for (const file of plan.files) {
    if (file.path === state.currentPath && state.editorView) {
      state.editorView.dispatch({ changes: { from: 0, to: state.editorView.state.doc.length, insert: file.before } });
    } else state.fileSystem.updateFile(file.path, file.before);
  }
  state.lastWorkspaceReplacement = null;
  $("#undo-workspace-replace").hidden = true;
  syncProjectEntries();
  renderTree(); renderSearchResults(); renderSourceChanges(); setDirty(true); scheduleSave();
  appendConsole(`Undid workspace replacement across ${plan.files.length} file${plan.files.length === 1 ? "" : "s"}.`, "success");
  setStatus("Workspace replacement undone", "success");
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

function showLanguageResults(title, results) {
  const heading = $("#language-results-title");
  const list = $("#language-results-list");
  if (!heading || !list) return;
  heading.textContent = title;
  list.replaceChildren();
  if (!results.length) {
    const empty = document.createElement("p");
    empty.className = "language-results-empty";
    empty.textContent = "No matching symbols found.";
    list.append(empty);
  }
  for (const result of results) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "language-result-item";
    button.dataset.action = "language-result";
    button.dataset.languagePath = result.path;
    button.dataset.languageLine = String(result.line);
    button.dataset.languageColumn = String(result.column);
    const name = document.createElement("span");
    name.textContent = result.name || "Symbol reference";
    const detail = document.createElement("small");
    detail.textContent = `${result.path}:${result.line}:${result.column}${result.kind ? ` · ${result.kind}` : ""}${result.container ? ` · ${result.container}` : ""}`;
    button.append(name, detail);
    list.append(button);
  }
}

const languageNavigation = createLanguageNavigationController({
  analyzer: typeScriptAnalysis,
  syncEditor: syncEditorToFile,
  workspaceEntries,
  findEntry,
  getCurrentPath: () => state.currentPath,
  getEditorView: () => state.editorView,
  updateFile: (path, content) => state.fileSystem.updateFile(path, content),
  markDirty: () => setDirty(true),
  scheduleSave,
  scheduleAnalysis: () => scheduleTypeScriptAnalysis(state.project?.id),
  renderWorkspace: renderAll,
  showResults: showLanguageResults,
  setStatus,
  openFile,
  closeModal,
  waitForEditor: async (path) => {
    for (let attempt = 0; attempt < 40 && (!state.editorView || state.editorPath !== path); attempt += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  },
  showModal: () => showModal("language-results-modal")
});

function runLanguageAction(action) { return languageNavigation.run(action); }
function openLanguageResultAction(event) { languageNavigation.openResultAction(event); }

function commandDefinitions() {
  return [
    { id: "new-project", label: "New project", hint: "Create a workspace", run: newProject },
    { id: "open-project", label: "Open folder", hint: "Import a local directory", run: openProject },
    { id: "save-project", label: "Save locally", hint: "Persist in this browser", run: () => saveWorkspace() },
    { id: "export-project", label: "Export ZIP", hint: "Download the workspace", run: exportProject },
    { id: "search", label: "Search in workspace", hint: "Find files and replace matches", run: () => setSidebarView("search") },
    { id: "quick-open", label: "Quick Open File", hint: "Search workspace paths and open a file", run: openQuickOpen },
    { id: "go-to-definition", label: "Go to Definition", hint: "Navigate to a local JavaScript or TypeScript declaration", run: () => runLanguageAction("goToDefinition") },
    { id: "find-references", label: "Find References", hint: "Find workspace references for the selected symbol", run: () => runLanguageAction("findReferences") },
    { id: "rename-symbol", label: "Rename Symbol", hint: "Rename a JavaScript or TypeScript symbol across local files", run: () => runLanguageAction("renameSymbol") },
    { id: "document-symbols", label: "Document Symbols", hint: "List declarations in the current source file", run: () => runLanguageAction("documentSymbols") },
    { id: "workspace-symbols", label: "Workspace Symbols", hint: "Search JavaScript and TypeScript declarations", run: () => runLanguageAction("workspaceSymbols") },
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
  const commands = state.commandMode === "files"
    ? workspaceEntries().filter(isFile).filter((entry) => !query || entry.path.toLowerCase().includes(query))
      .map((entry) => ({ id: `file:${entry.path}`, label: fileName(entry.path), hint: entry.path }))
    : commandDefinitions().filter((command) => !query || `${command.label} ${command.hint}`.toLowerCase().includes(query));
  state.commandSelection = Math.min(state.commandSelection, Math.max(0, commands.length - 1));
  if (!commands.length) {
    const empty = document.createElement("div");
    empty.className = "command-empty";
    empty.textContent = state.commandMode === "files" ? "No matching workspace files." : "No matching commands.";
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

function openCommandPalette(mode = "commands") {
  const palette = $("#command-palette");
  if (!palette) return;
  state.commandReturnFocus = document.activeElement;
  state.commandMode = mode === "files" ? "files" : "commands";
  closeModal();
  palette.hidden = false;
  state.commandSelection = 0;
  $("#command-palette-title").textContent = state.commandMode === "files" ? "Quick Open" : "Command Palette";
  $("#command-query").placeholder = state.commandMode === "files" ? "Search workspace files…" : "Type a command…";
  $("#command-query").value = "";
  renderCommandList();
  $("#command-query").focus();
}

function openQuickOpen() { openCommandPalette("files"); }

function closeCommandPalette() {
  $("#command-palette").hidden = true;
  const returnFocus = state.commandReturnFocus;
  state.commandReturnFocus = null;
  if (returnFocus?.isConnected && !returnFocus.closest("[hidden]")) returnFocus.focus();
}

function runCommand(id) {
  if (state.commandMode === "files" && id.startsWith("file:")) {
    const path = id.slice("file:".length);
    closeCommandPalette();
    openFile(path);
    return;
  }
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
  syncEditorToFile();
  if (state.editorView) state.editorView.destroy();
  state.editorView = null;
  state.editorPath = null;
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
      snapshot: state.project?.workspaceState?.editorStates?.[entry.path],
      settings: state.editorPreferences,
      breakpointLines: state.project?.workspaceState?.breakpoints?.[entry.path] || [],
      onBreakpointToggle: (path, line, enabled) => {
        const workspaceState = { ...(state.project.workspaceState || {}) };
        const breakpoints = { ...(workspaceState.breakpoints || {}) };
        const lines = new Set(breakpoints[path] || []);
        enabled ? lines.add(line) : lines.delete(line);
        if (lines.size) breakpoints[path] = [...lines].sort((a, b) => a - b); else delete breakpoints[path];
        workspaceState.breakpoints = breakpoints;
        state.project.workspaceState = workspaceState;
        scheduleWorkspaceStateSave();
        setStatus(`${enabled ? "Added" : "Removed"} breakpoint at ${path}:${line}`, "success");
      },
      onDocumentChange: (content) => {
        const current = findEntry(state.currentPath);
        if (current) state.fileSystem.updateFile(state.currentPath, content);
        scheduleSourceDiagnostics(state.currentPath, content);
        if (state.suppressEditorSave) return;
        setDirty(true);
        scheduleSave();
      },
      onCursorChange: updateCursor,
      onWorkspaceChange: scheduleWorkspaceStateSave,
      onLanguageError: (error) => appendConsole(`Could not load syntax highlighting: ${error.message || error}`, "error")
    });
    state.editorPath = entry.path;
    scheduleSourceDiagnostics(entry.path, entry.content);
    scheduleWorkspaceStateSave();
  }).catch((error) => appendConsole(`Could not load the code editor: ${error.message || error}`, "error"));
}

function updateCursor(editorState) {
  const position = editorState.selection.main.head;
  state.cursorLine = editorState.doc.lineAt(position).number;
  const line = editorState.doc.lineAt(position);
  $("#cursor-position").textContent = `Ln ${line.number}, Col ${position - line.from + 1}`;
  scheduleWorkspaceStateSave();
}

function openFile(path) {
  const entry = findEntry(path); if (!entry || !isFile(entry)) return;
  syncEditorToFile(); state.currentPath = path;
  if (!state.openFiles.includes(path)) state.openFiles.push(path);
  createEditor(entry); renderTree(); renderTabs(); renderProjectMeta(); updateFileStatus(path); setDirty(false); scheduleWorkspaceStateSave();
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

function currentVirtualShell() {
  if (!state.project) throw new Error("Open a workspace before using the shell.");
  if (shellProjectId !== state.project.id) {
    const savedCwd = state.project.workspaceState?.terminalCwd || "";
    try {
      workspaceShell = new VirtualShell(savedCwd);
      const current = workspaceShell.cwd ? findEntry(workspaceShell.cwd) : null;
      if (workspaceShell.cwd && (!current || current.kind !== "folder")) workspaceShell = new VirtualShell();
    } catch { workspaceShell = new VirtualShell(); }
    shellProjectId = state.project.id;
  }
  return workspaceShell;
}

function updateTerminalPrompt(cwd = currentVirtualShell().cwd) {
  $("#terminal-prompt").textContent = `/${cwd} $`;
}

function writeTerminalLine(text, type = "output") {
  const line = document.createElement("div");
  line.className = `terminal-line ${type}`;
  line.textContent = String(text);
  $("#terminal-history").append(line);
  const history = $("#terminal-history");
  history.scrollTop = history.scrollHeight;
}

function submitTerminalCommand() {
  const input = $("#terminal-input");
  const command = input.value.trim();
  if (!command) return;
  input.value = "";
  const shell = currentVirtualShell();
  writeTerminalLine(`/${shell.cwd} $ ${command}`, "command");
  const result = shell.execute(command, state.fileSystem, {
    confirmDelete: (path) => window.confirm(`Remove ${path} from this workspace? This operation will be saved locally.`)
  });
  if (shell.cwd && (!findEntry(shell.cwd) || findEntry(shell.cwd).kind !== "folder")) {
    shell.cwd = "";
    result.cwd = "";
  }
  if (result.clear) $("#terminal-history").replaceChildren();
  for (const item of result.output) writeTerminalLine(item.text, item.type);
  updateTerminalPrompt(result.cwd);
  const workspaceState = { ...(state.project.workspaceState || {}), terminalCwd: result.cwd };
  state.project.workspaceState = workspaceState;
  scheduleWorkspaceStateSave();
  if (result.changed) {
    syncProjectEntries();
    renderAll();
    setDirty(true);
    scheduleSave();
  }
  if (result.runPath) {
    openFile(result.runPath);
    showOutputTab();
    runActiveFile();
  } else $("#terminal-input").focus();
}

function renderEditorDiagnostics() {
  const container = $("#editor-problems");
  if (!container) return;
  container.replaceChildren();
  const projectId = state.project?.id;
  if (!projectId) { consoleView.setEditorProblemCount(0); return; }
  let total = 0;
  for (const [key, items] of diagnosticsCache) {
    const separator = key.indexOf("\u0000");
    if (key.slice(0, separator) !== projectId) continue;
    const path = key.slice(separator + 1);
    if (!findEntry(path)) continue;
    for (const diagnostic of items) {
      total += 1;
      const row = document.createElement("button");
      row.type = "button"; row.className = `problem-item ${diagnostic.severity}`;
      row.dataset.action = "open-problem"; row.dataset.problemPath = path;
      row.dataset.problemLine = String(diagnostic.line); row.dataset.problemColumn = String(diagnostic.column);
      row.textContent = `${path}:${diagnostic.line}:${diagnostic.column} · ${diagnostic.message}`;
      row.title = row.textContent;
      container.append(row);
    }
  }
  consoleView.setEditorProblemCount(total);
}

function scheduleSourceDiagnostics(path, source) {
  const projectId = state.project?.id;
  if (!projectId || typeof source !== "string") return;
  const key = `${projectId}\u0000${path}`;
  scheduleTypeScriptAnalysis(projectId);
  const revision = (diagnosticsRevisions.get(key) || 0) + 1;
  diagnosticsRevisions.set(key, revision);
  clearTimeout(diagnosticsTimers.get(key));
  diagnosticsTimers.set(key, setTimeout(async () => {
    diagnosticsTimers.delete(key);
    try {
      const { diagnoseSource, supportsDiagnostics } = await import("./editor/diagnostics.js");
      const diagnostics = supportsDiagnostics(path) ? await diagnoseSource(path, source) : [];
      if (diagnosticsRevisions.get(key) !== revision) return;
      diagnosticsCache.set(key, diagnostics);
      renderEditorDiagnostics();
      if (state.project?.id === projectId && state.currentPath === path && state.editorView) {
        const { updateCodeEditorDiagnostics } = await import("./editor/code-editor.js");
        updateCodeEditorDiagnostics(state.editorView, diagnostics);
      }
    } catch (error) {
      appendConsole(`Diagnostics could not analyze ${path}: ${error.message || error}`, "info");
    }
  }, 300));
}

function scheduleTypeScriptAnalysis(projectId = state.project?.id) {
  if (!projectId) return;
  clearTimeout(typeScriptAnalysisTimer);
  typeScriptAnalysisTimer = setTimeout(() => {
    typeScriptAnalysisTimer = null;
    if (state.project?.id !== projectId) return;
    const files = workspaceEntries();
    if (!files.some((entry) => isFile(entry) && /\.tsx?$/i.test(entry.path) && typeof entry.content === "string")) return;
    typeScriptAnalysis.analyze(files, { projectId }).catch(() => {});
  }, 450);
}

async function openProblemAction(event) {
  const button = event.target.closest("[data-problem-path]");
  const path = button?.dataset.problemPath;
  if (!path) return;
  const line = Number(button.dataset.problemLine) || 1;
  const column = Number(button.dataset.problemColumn) || 1;
  openFile(path);
  for (let attempt = 0; attempt < 40 && (!state.editorView || state.editorPath !== path); attempt += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  const view = state.editorView;
  if (!view || state.editorPath !== path) return;
  const position = view.state.doc.line(Math.min(line, view.state.doc.lines));
  const offset = Math.min(position.to, position.from + column - 1);
  view.dispatch({ selection: { anchor: offset } });
  view.focus();
  const coords = view.coordsAtPos(offset);
  if (coords) {
    const bounds = view.scrollDOM.getBoundingClientRect();
    if (coords.top < bounds.top) view.scrollDOM.scrollTop -= bounds.top - coords.top;
    else if (coords.bottom > bounds.bottom) view.scrollDOM.scrollTop += coords.bottom - bounds.bottom;
  }
}

function showOutputTab() {
  $("#console-output").hidden = false;
  $("#terminal-view").hidden = true;
  $("#problems-output").hidden = true;
  $("#debug-output").hidden = true;
  $(".stdin-panel").hidden = false;
  $$(`[data-console-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.consoleTab === "output"));
}

function showDebugTab() {
  $("#console-output").hidden = true;
  $("#terminal-view").hidden = true;
  $("#problems-output").hidden = true;
  $("#debug-output").hidden = false;
  $(".stdin-panel").hidden = false;
  $$(`[data-console-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.consoleTab === "debug"));
}

function updateDebuggerControls({ paused = false, active = debugRuntime.active } = {}) {
  $("[data-action='debug-pause']").disabled = !active || paused;
  $("[data-action='debug-resume']").disabled = !active || !paused;
  $("[data-action='debug-step-over']").disabled = !active || !paused;
  $("[data-action='debug-step-into']").disabled = !active || !paused;
  $("[data-action='debug-step-out']").disabled = !active || !paused;
  $("[data-action='debug-stop']").disabled = !active;
}

function renderDebuggerSnapshot(snapshot) {
  $("#debug-location").textContent = `Paused at ${snapshot.path}:${snapshot.line}:${snapshot.column} · ${snapshot.reason}`;
  const stack = $("#debug-call-stack");
  stack.replaceChildren();
  for (const frame of snapshot.callStack || []) {
    const item = document.createElement("li");
    item.textContent = `${frame.name} (${frame.path}:${frame.line})`;
    stack.append(item);
  }
  const variables = $("#debug-variables");
  variables.replaceChildren();
  for (const [name, value] of Object.entries(snapshot.variables || {})) {
    const term = document.createElement("dt"); term.textContent = name;
    const detail = document.createElement("dd");
    detail.textContent = typeof value === "string" ? value : JSON.stringify(value);
    variables.append(term, detail);
  }
  const line = state.editorView?.state.doc.line(Math.min(snapshot.line, state.editorView.state.doc.lines));
  if (line) state.editorView.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
  updateDebuggerControls({ paused: true });
}

function startDebugger() {
  if (debugRuntime.active) { debugRuntime.stop(); return; }
  const entry = findEntry(state.currentPath);
  if (!entry || !isFile(entry)) { setStatus("Select a JavaScript file to debug", "error"); return; }
  if (!["js", "cjs"].includes(extension(entry.path))) {
    appendConsole("The debugger currently supports classic ES5 JavaScript in .js and .cjs files. Modules, TypeScript, JSX, and newer syntax are not supported.", "error");
    showDebugTab();
    return;
  }
  syncEditorToFile();
  $("#debug-location").textContent = "Starting isolated JavaScript debugger…";
  $("#debug-call-stack").replaceChildren();
  $("#debug-variables").replaceChildren();
  showDebugTab();
  setRuntimeLabel("Starting debugger");
  setStatus("Starting debugger…");
  const lines = state.editorView?.getBreakpointLines?.() || state.project?.workspaceState?.breakpoints?.[entry.path] || [];
  try {
    debugRuntime.start({
      source: entry.content,
      path: entry.path,
      breakpoints: lines,
      onEvent: (event) => {
        if (event.type === "started") {
          setRuntimeLabel("Debugging");
          updateDebuggerControls({ paused: false, active: true });
        } else if (event.type === "running") {
          $("#debug-location").textContent = "Running in isolated interpreter…";
          updateDebuggerControls({ paused: false, active: true });
        } else if (event.type === "paused") {
          renderDebuggerSnapshot(event);
          setStatus(`Paused at ${event.path}:${event.line}`, "info");
        } else if (event.type === "output") {
          appendConsole(event.text, event.level === "error" ? "error" : event.level === "warning" ? "info" : "output");
        } else if (event.type === "exception") {
          const location = event.line ? ` at ${entry.path}:${event.line}` : "";
          $("#debug-location").textContent = `Exception${location}: ${event.message}`;
          appendConsole(`Debugger exception${location}: ${event.message}`, "error");
        } else if (event.type === "done") {
          updateDebuggerControls({ active: false, paused: false });
          setRuntimeLabel(event.stopped ? "Debugger stopped" : event.exitCode === 0 ? "Debug complete" : "Debug failed");
          if (event.stopped) $("#debug-location").textContent = "Debugging stopped.";
          else if (event.exitCode === 0) $("#debug-location").textContent = `Execution completed after ${event.steps ?? 0} interpreter steps.`;
          setStatus(event.exitCode === 0 ? "Debugging complete" : "Debugger stopped or failed", event.exitCode === 0 ? "success" : "info");
        }
      }
    });
  } catch (error) {
    updateDebuggerControls({ active: false, paused: false });
    setRuntimeLabel("Debugger failed");
    $("#debug-location").textContent = error.message || String(error);
    appendConsole(`Could not start debugger: ${error.message || error}`, "error");
  }
}

function updateRunControls(running) {
  const runButton = $(".run-button");
  runButton.classList.toggle("running", running);
  runButton.title = running ? "Stop the current run" : "Run the active file";
  $("#run-label").textContent = running ? "Running" : "Run";
  $(".stop-button").hidden = !running;
}

function showPreview(html, title = "local", route = null) {
  const frame = $("#preview-frame");
  const previewNonce = state.previewNonce;
  frame.onload = () => {
    if (state.previewNonce === previewNonce) $("#preview-address").textContent = `browser-preview / ${route?.path || title}${route?.search || ""}${route?.hash || ""}`;
  };
  frame.srcdoc = html;
  $("#preview-empty").hidden = true;
}

function previewBuildEntry(activeEntry) {
  const entries = workspaceEntries();
  const supported = new Set(["js", "mjs", "ts", "jsx", "tsx", "vue"]);
  const packageInfo = readWorkspacePackage(entries);
  const hasReact = Object.hasOwn(packageInfo.dependencies, "react");
  const hasVue = Object.hasOwn(packageInfo.dependencies, "vue");
  if (activeEntry && supported.has(extension(activeEntry.path))) {
    const usesModules = /\b(?:import|export)\s*(?:[^'";]*?\s+from\s*)?["']|\bimport\s*\(/.test(activeEntry.content || "");
    if (["jsx", "tsx", "vue"].includes(extension(activeEntry.path)) || usesModules || hasReact || hasVue) return activeEntry.path;
  }
  if (activeEntry && ["html", "htm"].includes(extension(activeEntry.path))) {
    const document = new DOMParser().parseFromString(activeEntry.content || "", "text/html");
    for (const script of document.querySelectorAll('script[type="module"][src]')) {
      const source = script.getAttribute("src")?.trim();
      if (!source || /^(?:[a-z]+:|\/\/)/i.test(source)) continue;
      const path = normalizePath(source.startsWith("/") ? source.slice(1) : `${parentPath(activeEntry.path) || ""}/${source}`);
      const entry = entries.find((item) => item.path === path && isFile(item));
      if (entry && supported.has(extension(path))) return path;
    }
  }
  if (hasReact || hasVue) {
    const choices = hasReact
      ? ["src/main.jsx", "src/main.tsx", "src/main.js", "main.jsx", "main.js"]
      : ["src/main.vue", "src/main.ts", "src/main.js", "main.js"];
    return choices.map((path) => entries.find((item) => item.path === path && isFile(item))).find(Boolean)?.path || null;
  }
  return null;
}

const previewController = createPreviewController({
  state,
  workspaceEntries,
  previewBuildEntry,
  buildPreviewDocument: (entries, activeEntry, output, nonce, route) => buildWorkspacePreview(entries, activeEntry, output, nonce, route),
  getPreviewDiagnostics,
  setStatus,
  appendConsole,
  switchRightTab,
  showPreview,
  uid,
  updateHistory: ({ path, search, hash, canGoBack, canGoForward }) => {
    $("[data-action=\"preview-back\"]").disabled = !canGoBack;
    $("[data-action=\"preview-forward\"]").disabled = !canGoForward;
    if (path) $("#preview-address").textContent = `browser-preview / ${path}${search || ""}${hash || ""}`;
  }
});

const previewViewport = createPreviewViewportController({
  wrapper: $(".preview-frame-wrap"),
  frame: $("#preview-frame"),
  modeInput: $("#preview-viewport"),
  widthInput: $("#preview-viewport-width"),
  heightInput: $("#preview-viewport-height"),
  customFields: $("#preview-custom-fields"),
  setStatus
});

const buildPreview = (activeEntry, signal = null) => previewController.buildPreview(activeEntry, signal);

const runtimeOrchestrator = createRuntimeOrchestrator({
  state, runtimeRuns, $, findEntry, workspaceEntries, syncEditorToFile, previewBuildEntry, buildPreview,
  isFile, appendConsole, clearConsole, setRuntimeLabel, setStatus, showOutputTab, updateRunControls
});

function runActiveFile() { return runtimeOrchestrator.runActiveFile(); }
function stopActiveRun() { return runtimeOrchestrator.stopActiveRun(); }

function refreshPreview() {
  return previewController.refresh().then((code) => { if (code === 0) appendConsole("Preview refreshed.", "info"); });
}

async function formatActiveFile({ quiet = false, duringSave = false } = {}) {
  const entry = findEntry(state.currentPath);
  const view = state.editorView;
  if (!entry || !view || isBinaryContent(entry.content)) return false;
  const path = entry.path;
  const original = view.state.doc.toString();
  try {
    const { formatSource, formatterParserForPath } = await import("./settings/formatter.js");
    if (!formatterParserForPath(path)) {
      if (!quiet) appendConsole(`Formatting is not supported for ${path}.`, "info");
      return false;
    }
    const formatted = await formatSource(path, original, state.editorPreferences);
    if (state.currentPath !== path || state.editorView !== view) return false;
    if (formatted !== original) {
      state.suppressEditorSave = true;
      try { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: formatted } }); }
      finally { state.suppressEditorSave = false; }
      const current = findEntry(path);
      if (current) state.fileSystem.updateFile(path, formatted);
      setDirty(true);
      if (!duringSave) scheduleSave();
    }
    if (!quiet) appendConsole(`Formatted ${path} with Prettier.`, "success");
    return true;
  } catch (error) {
    if (!quiet) appendConsole(`Could not format ${path}: ${error.message || error}`, "error");
    return false;
  }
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
      const snapshot = await readDirectoryHandleSnapshot(handle);
      const project = createProject(handle.name, snapshot.entries);
      project.workspaceState = { ...(project.workspaceState || {}), folderBaseline: snapshot.fingerprints };
      if (await activateProject(project, `Opened ${handle.name}.`)) {
        try { await projectStore.saveDirectoryHandle(project.id, handle); }
        catch (error) { appendConsole(`The folder was opened, but this browser cannot remember its handle. Select it again to sync later. ${error.message || error}`, "info"); }
      }
      return;
    } catch (error) { if (error?.name === "AbortError") return; appendConsole(`Could not open folder: ${error.message}`, "error"); }
  }
  $("#directory-input").click();
}

async function saveProjectToDisk() {
  if (!await saveWorkspace()) return;
  if (!window.showDirectoryPicker) { appendConsole("The browser copy is saved. Use Export to download a ZIP for your filesystem.", "info"); return; }
  try {
    const savedHandle = await projectStore.loadDirectoryHandle(state.project.id);
    let directory = null;
    if (savedHandle?.queryPermission) {
      try {
        if (await savedHandle.queryPermission({ mode: "readwrite" }) === "granted") directory = savedHandle;
      } catch { /* Re-prompt through the picker below when a saved permission expired. */ }
    }
    if (!directory) directory = await window.showDirectoryPicker({ mode: "readwrite" });
    let isSameFolder = false;
    try { isSameFolder = Boolean(savedHandle && await directory.isSameEntry?.(savedHandle)); }
    catch { isSameFolder = false; }
    const baseline = isSameFolder ? (state.project.workspaceState?.folderBaseline || {}) : {};
    const result = await writeDirectoryHandle(directory, workspaceEntries(), {
      baseline,
      resolveConflicts: async (conflicts) => {
        const sample = conflicts.slice(0, 8).map(({ path, message }) => `• ${path}: ${message}`).join("\n");
        const remainder = conflicts.length > 8 ? `\n… and ${conflicts.length - 8} more` : "";
        if (conflicts.some((conflict) => conflict.kind.endsWith("collision"))) {
          appendConsole(`Folder sync found a file/directory name conflict and made no changes: ${sample}${remainder}`, "error");
          return null;
        }
        return confirm(`Some host files differ from the versions imported into this workspace. OK overwrites or restores the listed workspace paths; Cancel leaves the folder unchanged.\n\n${sample}${remainder}`)
          ? { overwritePaths: conflicts.filter((conflict) => conflict.kind !== "modified-stale").map(({ path }) => path) }
          : null;
      },
      confirmDelete: (staleFiles) => {
        const sample = staleFiles.slice(0, 8).map((path) => `• ${path}`).join("\n");
        const remainder = staleFiles.length > 8 ? `\n… and ${staleFiles.length - 8} more` : "";
        return confirm(`These ${staleFiles.length} unchanged files were imported into this workspace and later removed here. Delete only these files from the selected folder? Untracked or externally changed files are preserved.\n\n${sample}${remainder}`);
      }
    });
    if (result.cancelled) {
      const conflicts = result.conflicts || [];
      setStatus(conflicts.length ? "Folder sync paused for conflicts" : "Folder sync cancelled; no folder files were changed", conflicts.length ? "error" : "info");
      if (conflicts.length) appendConsole(`Folder sync made no changes. Resolve or explicitly overwrite the listed host-file conflicts, then retry:\n${conflicts.map(({ path, message }) => `• ${path}: ${message}`).join("\n")}`, "error");
      else appendConsole(`Folder sync cancelled. ${result.staleFiles?.length || 0} known unchanged file(s) were left untouched.`, "info");
      return;
    }
    state.project.workspaceState = { ...(state.project.workspaceState || {}), folderBaseline: result.baseline };
    try { await projectStore.saveWorkspaceState(state.project.id, state.project.workspaceState); }
    catch (error) { appendConsole(`The folder was synchronized, but its conflict baseline could not be saved. Reopen the folder before syncing again. ${error.message || error}`, "error"); }
    try { await projectStore.saveDirectoryHandle(state.project.id, directory); }
    catch (error) { appendConsole(`The folder was synchronized, but this browser cannot remember the folder handle. Select it again to sync later. ${error.message || error}`, "info"); }
    if (result.saved) {
      setStatus("Workspace synced to selected folder", "success");
      appendConsole(`Folder sync complete: wrote ${result.writtenFiles} file(s), ensured ${result.createdOrEnsuredFolders} folder(s), removed ${result.removedFiles} confirmed file(s), and preserved ${result.preservedFiles.length} unrelated file(s).`, "success");
    } else {
      setStatus("Folder sync completed with unresolved conflicts", "error");
      appendConsole(`Folder sync left these conflicts untouched: ${result.skippedPaths.join(", ")}. Wrote ${result.writtenFiles} file(s) and preserved ${result.preservedFiles.length} unrelated file(s).`, "error");
    }
  } catch (error) { if (error?.name !== "AbortError") appendConsole(`Could not save folder: ${error.message}`, "error"); }
}

function newProject() {
  $("#new-project-name").value = "untitled-project";
  $("#project-template").value = "html";
  updateTemplateDescription();
  showModal("new-project-modal");
  $("#new-project-name").select();
}

function updateTemplateDescription() {
  const template = $("#project-template").value;
  $("#project-template-description").textContent = projectTemplateDescriptions[template] || "Choose a supported starter project.";
}

async function createProjectFromTemplate() {
  const name = $("#new-project-name").value.trim();
  if (!name) { $("#new-project-name").focus(); setStatus("Enter a project name", "error"); return; }
  const template = $("#project-template").value;
  try {
    const entries = createProjectTemplate(name, template);
    await activateProject(createProject(name, entries), `Created ${name} · ${template} template.`);
  } catch (error) {
    setStatus("Could not create project", "error");
    appendConsole(`Could not create project: ${error.message || error}`, "error");
  }
}

function renderAll() { renderTree(); renderTabs(); renderProjectMeta(); updateFileStatus(state.currentPath); renderSourceChanges(); renderPackageManager(); pythonPackages.render(); renderEditorDiagnostics(); if (state.project) updateTerminalPrompt(); }

function showModal(id) { dialogManager.show(id); }
function closeModal() { dialogManager.close(); }

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).then((registration) => {
    let hasControlledPage = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hasControlledPage) { hasControlledPage = true; return; }
      setStatus("Browser IDE updated. Reload to use the new version.", "info");
    });
    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      installing?.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          setStatus("A Browser IDE update is ready. Reload to apply it.", "info");
        }
      });
    });
  }).catch((error) => {
    setStatus("Offline support is unavailable in this browser context", "error");
    appendConsole(`Could not register the offline app worker: ${error.message || error}`, "error");
  });
}

function saveRuntimeSettings() {
  state.settings.runtimeEndpoint = $("#runtime-endpoint").value.trim() || DEFAULT_RUNTIME_ENDPOINT;
  state.settings.runtimeCatalogEndpoint = $("#runtime-catalog-endpoint").value.trim();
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

function exportSettings() {
  try {
    const bundle = createSettingsBundle(window.localStorage);
    const blob = new Blob([`${JSON.stringify(bundle, null, 2)}\n`], { type: "application/json" });
    downloadBlob(blob, "browser-ide-settings.json");
    setStatus("Editor, shortcut, and preview settings exported. Runtime endpoints and credentials are excluded.", "success");
  } catch (error) {
    setStatus(`Could not export settings: ${error.message || error}`, "error");
  }
}

async function importSettingsFile() {
  const input = $("#settings-import-file");
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    if (file.size > 32_000) throw new Error("Settings file is too large to import.");
    const bundle = persistSettingsBundle(window.localStorage, await file.text());
    state.globalEditorPreferences = bundle.editor;
    if (!state.project?.workspaceState?.workspaceSpecificEditorSettings) state.editorPreferences = bundle.editor;
    state.keyboardShortcuts = bundle.shortcuts;
    editorSettings.render();
    keyboardShortcuts.render();
    previewViewport.setPreferences(bundle.preview);
    if (state.currentPath && !state.project?.workspaceState?.workspaceSpecificEditorSettings) createEditor(findEntry(state.currentPath));
    setStatus("Settings imported and applied", "success");
  } catch (error) {
    setStatus(`Could not import settings: ${error.message || error}`, "error");
    appendConsole(`Settings import failed: ${error.message || error}`, "error");
  }
}

function renderHelpShortcuts() {
  for (const [action, shortcut] of Object.entries(state.keyboardShortcuts)) {
    const target = $(`[data-shortcut-display="${action}"]`);
    if (target) target.textContent = shortcut;
  }
}

function switchRightTab(tab) {
  const panel = $(".right-panel");
  const mobile = matchMedia("(max-width: 980px)").matches;
  panel.classList.remove("is-hidden");
  panel.classList.toggle("mobile-open", mobile);
  $("[data-action=\"toggle-preview-panel\"]")?.setAttribute("aria-expanded", String(mobile));
  $("#preview-view").hidden = tab !== "preview"; $("#runtime-view").hidden = tab !== "runtime";
  $$(`[data-right-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.rightTab === tab));
}

function toggleRightPanel() {
  const panel = $(".right-panel");
  const mobile = matchMedia("(max-width: 980px)").matches;
  if (mobile) {
    const open = !panel.classList.contains("mobile-open");
    panel.classList.toggle("mobile-open", open);
    $("[data-action=\"toggle-preview-panel\"]")?.setAttribute("aria-expanded", String(open));
  } else {
    panel.classList.toggle("is-hidden");
    $("[data-action=\"toggle-preview-panel\"]")?.setAttribute("aria-expanded", String(!panel.classList.contains("is-hidden")));
  }
}

function setupEvents() {
  $("#project-template").addEventListener("change", updateTemplateDescription);
  window.addEventListener("message", (event) => {
    const frame = $("#preview-frame");
    if (event.origin !== "null" || event.source !== frame.contentWindow || event.data?.source !== "browser-ide-preview" || event.data?.nonce !== state.previewNonce) return;
    if (event.data.type === "ready") {
      $("#preview-address").textContent = `browser-preview / ${event.data.message}`;
      return;
    }
    if (event.data.type === "navigate") {
      if (typeof event.data.message !== "string" || event.data.message.length > 2048) return;
      void previewController.navigate(event.data.message).then((navigated) => {
        if (!navigated) appendConsole(`Preview navigation target was not found in this workspace: ${event.data.message}`, "info");
      });
      return;
    }
    const type = event.data.type === "error" ? "error" : event.data.type === "warn" ? "info" : "output";
    appendConsole(`Preview: ${event.data.message}`, type);
    if (type === "error") setStatus("Preview reported an error", "error");
  });
  const actions = {
    "new-project": newProject,
    "create-project-template": createProjectFromTemplate,
    "open-project": openProject,
    "import-zip": () => $("#zip-input").click(),
    "save-project": saveProjectToDisk,
    "export-project": exportProject,
    "new-file": askNewFile,
    "new-folder": askNewFolder,
    "refresh-tree": renderTree,
    run: runActiveFile,
    "stop-run": stopActiveRun,
    "debug-start": startDebugger,
    "debug-pause": () => debugRuntime.command("pause"),
    "debug-resume": () => debugRuntime.command("resume"),
    "debug-step-over": () => debugRuntime.command("stepOver"),
    "debug-step-into": () => debugRuntime.command("stepInto"),
    "debug-step-out": () => debugRuntime.command("stepOut"),
    "debug-stop": () => debugRuntime.stop(),
    "clear-console": clearConsole,
    "terminal-command": submitTerminalCommand,
    "open-terminal": () => { if (state.project) updateTerminalPrompt(); $("#terminal-input").focus(); },
    "refresh-preview": refreshPreview,
    "preview-back": () => previewController.goBack(),
    "preview-forward": () => previewController.goForward(),
    "format-file": formatActiveFile,
    "replace-search": replaceSearchMatches,
    "apply-search-replace": applyWorkspaceReplacement,
    "cancel-search-replace": cancelWorkspaceReplacement,
    "undo-workspace-replace": undoWorkspaceReplacement,
    "mark-clean": markAllClean,
    settings: () => { editorSettings.render(); keyboardShortcuts.render(); showModal("settings-modal"); },
    "export-settings": exportSettings,
    "import-settings": () => $("#settings-import-file").click(),
    help: () => { renderHelpShortcuts(); showModal("help-modal"); },
    "close-modal": closeModal,
    "open-runtime": () => { closeModal(); switchRightTab("runtime"); },
    "toggle-console": () => { state.consoleCollapsed = !state.consoleCollapsed; $("#console-body").style.display = state.consoleCollapsed ? "none" : "block"; },
    "toggle-sidebar": () => $(".sidebar").classList.toggle("is-hidden"),
    "toggle-right-panel": toggleRightPanel,
    "toggle-preview-panel": toggleRightPanel,
    "project-menu": async () => { syncEditorToFile(); await saveWorkspace(true); showModal("projects-modal"); await renderProjectList(); },
    "save-runtime": saveRuntimeSettings,
    "discover-runtimes": remoteRuntimeController.discover,
    "cancel-runtime-discovery": remoteRuntimeController.cancel,
    "save-editor-settings": editorSettings.apply,
    "save-shortcuts": keyboardShortcuts.apply,
    "shortcuts-reset": keyboardShortcuts.restoreDefaults,
    "editor-settings-reset": editorSettings.restoreDefaults,
    "reset-preview-viewport": () => previewViewport.restoreDefaults()
  };
  actions["open-problem"] = openProblemAction;
  actions["language-result"] = openLanguageResultAction;
  actions["add-package"] = addPackageDependency;
  actions["remove-package"] = removePackageDependencyAction;
  actions["clear-dependency-cache"] = clearDependencyCache;
  actions["python-list-packages"] = pythonPackages.browse;
  actions["python-add-package"] = pythonPackages.add;
  actions["python-cancel-package"] = pythonPackages.cancel;
  actions["python-remove-package"] = pythonPackages.remove;
  actions["recovery-restore"] = restoreRecoveryCandidate;
  actions["recovery-copy"] = () => recoverAsProject();
  actions["recovery-dismiss"] = dismissRecoveryCandidate;
  for (const action of ["git-init", "git-commit", "git-new-branch", "git-checkout", "git-clone", "git-add-remote", "git-remove-remote", "git-check-remote", "git-fetch", "git-pull", "git-push"]) {
    actions[action] = () => runGitAction(action);
  }
  actions["git-refresh"] = renderGitStatus;
  for (const action of ["git-stage", "git-unstage", "git-show-diff", "git-discard"]) {
    actions[action] = (event) => runGitAction(action, event.target.closest("[data-action]")?.dataset.gitPath);
  }
  actions["save-conflict-copy"] = saveConflictCopy;
  $("#settings-import-file").addEventListener("change", importSettingsFile);
  $("#runtime-language").addEventListener("change", remoteRuntimeController.renderVersions);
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
  window.addEventListener("pagehide", () => {
    clearTimeout(state.recoveryTimer);
    void persistWorkspaceStateNow()?.catch(() => {});
    if (state.project && (state.dirty || state.saveTimer)) void writeRecoverySnapshot();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && state.project) {
      void persistWorkspaceStateNow()?.catch(() => {});
      if (state.dirty || state.saveTimer) void writeRecoverySnapshot();
    }
  });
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
  await loadRecoveryCandidates();
}

boot();

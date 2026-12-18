import { createAppState, DEFAULT_RUNTIME_ENDPOINT } from "./core/state.js";
import { createProjectStore } from "./storage/project-store.js";
import { extension, fileName, normalizePath, parentPath } from "./shared/paths.js";
import { contentEquals, isBinaryContent } from "./shared/files.js";
import { VirtualFileSystem } from "./workspace/virtual-file-system.js";
import { ProjectLifecycle } from "./workspace/project-lifecycle.js";
import { createPreviewController } from "./preview/preview-controller.js";
import { createPreviewViewportController } from "./preview/viewport-controller.js";
import { readWorkspacePackage } from "./workspace/browser-dependencies.js";
import { removePackageDependency, updatePackageManifest } from "./workspace/package-manager.js";
import { createProjectIOController } from "./workspace/project-io-controller.js";
import { createProjectUiController } from "./workspace/project-ui-controller.js";
import { createWorkspaceSessionController } from "./workspace/workspace-session-controller.js";
import { BROWSER_PACKAGE_LOCK_PATH } from "./workspace/browser-package-lock.js";
import { createEditorLifecycleController } from "./editor/editor-lifecycle-controller.js";
import { typeScriptWorkerController } from "./editor/typescript-analysis.js";
import { createDiagnosticsController } from "./editor/diagnostics-controller.js";
import { createLanguageNavigationController } from "./editor/language-navigation-controller.js";
import { createFileExplorerController, createFileIcon } from "./workspace/file-explorer-controller.js";
import { saveRuntimeSettings as persistRuntimeSettings } from "./settings/runtime-settings.js";
import { normalizeEditorSettings, saveEditorSettings } from "./settings/editor-settings.js";
import { createEditorSettingsController } from "./settings/settings-controller.js";
import { createKeyboardShortcutsController } from "./settings/keyboard-shortcuts-controller.js";
import { saveKeyboardShortcuts } from "./settings/keyboard-shortcuts.js";
import { createSettingsBundle, persistSettingsBundle } from "./settings/settings-transfer.js";
import { ConsoleView } from "./terminal/console-view.js";
import { createTerminalController } from "./terminal/terminal-controller.js";
import { RuntimeRunController } from "./runtime/run-controller.js";
import { PYODIDE_VERSION } from "./runtime/python-version.js";
import { DebugRuntime } from "./runtime/debug-runtime.js";
import { DialogManager } from "./ui/dialog-manager.js";
import { createPanelLayoutController } from "./ui/panel-layout-controller.js";
import { createPwaController } from "./ui/pwa-controller.js";
import { registerApplicationEvents } from "./ui/app-events.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const pwaController = createPwaController({ $, windowObject: window, navigatorObject: navigator, cachesObject: window.caches });
const dialogManager = new DialogManager($("#modal-backdrop"), document);
const uid = () => globalThis.crypto?.randomUUID?.() || `project-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const clone = (value) => {
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, clone(child)]));
  return value;
};
function lazyController(factory) {
  let instance = null;
  let pending = null;
  return {
    load() {
      if (instance) return Promise.resolve(instance);
      if (!pending) pending = Promise.resolve().then(factory).then((value) => { instance = value; return value; }, (error) => { pending = null; throw error; });
      return pending;
    },
    current() { return instance; }
  };
}
function callController(controller, method) {
  return (...args) => controller.load().then((instance) => instance[method](...args));
}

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
const typeScriptAnalysis = typeScriptWorkerController;
let diagnosticsController;
const projectStore = createProjectStore();
const projectLifecycle = new ProjectLifecycle(projectStore);
const workspaceSession = createWorkspaceSessionController({
  $, state, projectLifecycle, projectStore, clone, isFile, normalizeEditorSettings,
  setStatus, appendConsole, setDirty, formatActiveFile,
  renderAll, setSidebarView, renderSourceChanges,
  openFile: (...args) => openFile(...args),
  createEditor: (...args) => createEditor(...args),
  clearConsole, closeModal, showModal
});
const {
  attachFileSystem, syncProjectEntries, restoreWorkspaceState, captureWorkspaceState,
  scheduleWorkspaceStateSave, persistWorkspaceStateNow, workspaceEntries, findEntry,
  setProjectBaseline, firstFile, syncEditorToFile, activateProject, scheduleSave,
  saveWorkspace, saveConflictCopy, writeRecoverySnapshot, loadRecoveryCandidates, dismissRecoveryCandidate,
  recoverAsProject, restoreRecoveryCandidate
} = workspaceSession;
const editorLifecycle = createEditorLifecycleController({
  $, documentObject: document, state, findEntry, isFile, fileName, iconForPath: (path) => createFileIcon(path, document),
  syncEditorToFile, scheduleWorkspaceStateSave, scheduleSourceDiagnostics,
  setDirty, scheduleSave, appendConsole, setStatus,
  renderTree, renderProjectMeta
});
const { renderTabs, createEditor, openFile, closeFile, updateFileStatus } = editorLifecycle;
const fileExplorer = createFileExplorerController({
  $, $$, documentObject: document, windowObject: window, state,
  workspaceEntries, findEntry, firstFile, syncEditorToFile, syncProjectEntries,
  openFile, createEditor, renderTabs, renderProjectMeta, renderAll,
  setDirty, scheduleSave, renderSourceChanges, setStatus, appendConsole
});
const {
  closeFileContextMenu, runFileContextAction, askNewFile, askNewFolder,
  copyEntry, cutEntry, pasteEntry, moveEntry
} = fileExplorer;
const panelLayout = createPanelLayoutController({
  workspace: $(".workspace"), mainColumn: $(".main-column"), state, windowObject: window,
  scheduleWorkspaceStateSave,
  onLayout: () => {
    $(".main-column").scrollLeft = 0;
    state.editorView?.requestMeasure();
  }
});
const runtimeRuns = new RuntimeRunController();
const debugRuntime = new DebugRuntime();
const projectIO = createProjectIOController({
  $, windowObject: window, state, projectStore, createProject, activateProject, saveWorkspace,
  syncEditorToFile, workspaceEntries, isFile, downloadBlob, appendConsole, setStatus
});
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
const consoleView = new ConsoleView({
  output: $("#console-output"),
  problems: $("#runtime-problems"),
  problemCount: $("#problem-count"),
  runtimeLabel: $("#runtime-label")
});
diagnosticsController = createDiagnosticsController({
  $, state, documentObject: document, analysis: typeScriptAnalysis, workspaceEntries, isFile,
  openFile: (...args) => openFile(...args), setStatus, appendConsole,
  setProblemCount: (count) => consoleView.setEditorProblemCount(count)
});
const terminalController = createTerminalController({
  $, state, projectStore, scheduleWorkspaceStateSave, setStatus, downloadBlob,
  syncProjectEntries, renderWorkspace: renderAll, setDirty, scheduleSave,
  openFile, showOutputTab, runActiveFile,
  confirmDelete: (path) => window.confirm(`Remove ${path} from this workspace? This operation will be saved locally.`)
});
const pythonPackages = lazyController(async () => {
  const [{ createPythonPackageController }, { pythonRuntime }] = await Promise.all([
    import("./runtime/python-package-controller.js"), import("./runtime/python-runtime.js")
  ]);
  return createPythonPackageController({
    $, documentObject: document, state, projectStore, runtime: pythonRuntime,
    runtimeVersion: PYODIDE_VERSION, captureWorkspaceState, setRuntimeLabel
  });
});
const remoteRuntimeController = lazyController(async () => {
  const { createRemoteRuntimeController } = await import("./runtime/remote-runtime-controller.js");
  return createRemoteRuntimeController({
    $, documentObject: document,
    getExecutionEndpoint: () => $("#runtime-endpoint").value.trim() || DEFAULT_RUNTIME_ENDPOINT
  });
});
const gitController = lazyController(async () => {
  const { createGitUiController } = await import("./workspace/git-ui-controller.js");
  return createGitUiController({
    $, state, documentObject: document, windowObject: window,
    getWorkspaceEntries: workspaceEntries,
    syncProjectEntries,
    setFileSystem: (entries) => { state.fileSystem = new VirtualFileSystem(entries); },
    findEntry, firstFile, createEditor, renderAll, setDirty, scheduleSave, appendConsole
  });
});
const searchController = lazyController(async () => {
  const { createSearchController } = await import("./search/search-controller.js");
  return createSearchController({
    $, state, workspaceEntries, findEntry, openFile, syncEditorToFile, syncProjectEntries,
    renderTree, renderSourceChanges, setDirty, scheduleSave, setStatus, appendConsole
  });
});
const debuggerController = lazyController(async () => {
  const { createDebuggerController } = await import("./runtime/debugger-controller.js");
  return createDebuggerController({
    $, documentObject: document, state, debugRuntime, typeScriptAnalysis,
    findEntry, isFile, extension, syncEditorToFile, appendConsole, showDebugTab,
    setRuntimeLabel, setStatus
  });
});
const projectUi = createProjectUiController({
  $, documentObject: document, state, projectLifecycle, projectStore, createProject, saveWorkspace,
  activateProject, attachFileSystem, restoreWorkspaceState, setProjectBaseline, firstFile, isFile,
  loadTemplates: () => import("./workspace/project-templates.js"), renderProjectMeta,
  showModal, setStatus, appendConsole
});

function createProject(name = "starter-project", entries = defaultFiles) {
  return { id: uid(), name: name || "untitled-project", entries: clone(entries), updatedAt: Date.now() };
}

function isFile(entry) { return entry?.kind === "file"; }

function setStatus(message, tone = "") {
  const status = $("#status-message");
  if (status) { status.textContent = message; status.dataset.tone = tone; }
}

function setDirty(value) {
  state.dirty = value;
  $("#dirty-indicator").hidden = !value;
}

function renderTree() { return fileExplorer.renderTree(); }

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
  if (next === "search") {
    $("#search-query")?.focus();
    void searchController.load().then((controller) => controller.renderResults()).catch((error) => appendConsole(`Search could not open: ${error.message || error}`, "error"));
  }
  if (next === "source") {
    renderSourceChanges(); renderPackageManager();
    void gitController.load().then((controller) => controller.renderStatus()).catch((error) => appendConsole(`Git panel could not open: ${error.message || error}`, "error"));
  }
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
  const previous = findEntry("package.json")?.content;
  if (previous !== content && findEntry(BROWSER_PACKAGE_LOCK_PATH)) {
    if (state.openFiles.includes(BROWSER_PACKAGE_LOCK_PATH)) closeFile(BROWSER_PACKAGE_LOCK_PATH);
    state.fileSystem.delete(BROWSER_PACKAGE_LOCK_PATH);
  }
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

function persistPackageLock(lockfile) {
  if (!state.project || !lockfile || !Object.keys(lockfile.dependencies || {}).length) return;
  const content = `${JSON.stringify(lockfile, null, 2)}\n`;
  const previous = findEntry(BROWSER_PACKAGE_LOCK_PATH);
  if (previous?.kind === "file" && previous.content === content) return;
  if (previous?.kind === "file") state.fileSystem.updateFile(BROWSER_PACKAGE_LOCK_PATH, content);
  else state.fileSystem.createFile(BROWSER_PACKAGE_LOCK_PATH, content);
  syncProjectEntries();
  if (state.editorPath === BROWSER_PACKAGE_LOCK_PATH && state.editorView) {
    state.suppressEditorSave = true;
    try { state.editorView.dispatch({ changes: { from: 0, to: state.editorView.state.doc.length, insert: content } }); }
    finally { state.suppressEditorSave = false; }
  }
  renderTree();
  renderSourceChanges();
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
    { id: "new-project", label: "New project", hint: "Create a workspace", run: () => projectUi.newProject() },
    { id: "open-project", label: "Open folder", hint: "Import a local directory", run: projectIO.openProject },
    { id: "save-project", label: "Save locally", hint: "Persist in this browser", run: () => saveWorkspace() },
    { id: "export-project", label: "Export ZIP", hint: "Download the workspace", run: projectIO.exportProject },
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

function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[character])); }

function appendConsole(message, type = "output") {
  consoleView.append(message, type);
}

function clearConsole() { consoleView.clear(); }
function setRuntimeLabel(value) { consoleView.setRuntimeLabel(value); }

function renderEditorDiagnostics() { diagnosticsController?.renderEditorDiagnostics(); }
function scheduleSourceDiagnostics(path, source) { diagnosticsController?.scheduleSourceDiagnostics(path, source); }
function scheduleTypeScriptAnalysis(projectId = state.project?.id) { return diagnosticsController?.scheduleTypeScriptAnalysis(projectId); }
function openProblemAction(event) { return diagnosticsController?.openProblemAction(event); }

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
  state.previewRoute = route ? { path: route.path || "", search: route.search || "", hash: route.hash || "" } : null;
  frame.onload = () => {
    if (state.previewNonce === previewNonce) {
      const currentRoute = state.previewRoute;
      $("#preview-address").textContent = `browser-preview / ${currentRoute?.path || title}${currentRoute?.search || ""}${currentRoute?.hash || ""}`;
    }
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
  setStatus,
  appendConsole,
  switchRightTab,
  showPreview,
  uid,
  persistPackageLock,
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

const runtimeOrchestrator = lazyController(async () => {
  const { createRuntimeOrchestrator } = await import("./runtime/runtime-orchestrator.js");
  return createRuntimeOrchestrator({
    state, runtimeRuns, $, findEntry, workspaceEntries, syncEditorToFile, previewBuildEntry, buildPreview,
    isFile, appendConsole, clearConsole, setRuntimeLabel, setStatus, showOutputTab, updateRunControls,
    beginExecution: (path, runId) => terminalController.beginExecution(path, runId),
    persistPackageLock
  });
});

function runActiveFile() { return callController(runtimeOrchestrator, "runActiveFile")(); }
function stopActiveRun() { return runtimeOrchestrator.current()?.stopActiveRun(); }
function sendRuntimeInput() { return callController(runtimeOrchestrator, "sendInput")(); }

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

function renderAll() {
  panelLayout.restoreForProject(); renderTree(); renderTabs(); renderProjectMeta(); updateFileStatus(state.currentPath);
  renderSourceChanges(); renderPackageManager(); pythonPackages.current()?.render(); renderEditorDiagnostics();
  if (state.project) terminalController.render();
}

function showModal(id) { dialogManager.show(id); }
function closeModal() { dialogManager.close(); }

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).then((registration) => {
    pwaController.observeServiceWorker(registration);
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
    const bundle = createSettingsBundle(window.localStorage, panelLayout.exportPreferences());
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
    if (bundle.layout && state.project) {
      panelLayout.importPreferences(bundle.layout);
      await persistWorkspaceStateNow();
    }
    if (state.currentPath && !state.project?.workspaceState?.workspaceSpecificEditorSettings) createEditor(findEntry(state.currentPath));
    setStatus("Settings and workspace layout imported and applied", "success");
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
  if (tab === "runtime") void pythonPackages.load().then((controller) => controller.render()).catch((error) => appendConsole(`Python package panel could not open: ${error.message || error}`, "error"));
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
  panelLayout.persist();
}

async function toggleEditorFullscreen() {
  const editorPane = $(".main-column");
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (editorPane.requestFullscreen) await editorPane.requestFullscreen();
    else setStatus("Full-screen mode is not available in this browser.", "error");
  } catch (error) { setStatus(`Could not change editor display mode: ${error.message || error}`, "error"); }
}

function setupEvents() {
  document.addEventListener("fullscreenchange", () => {
    const active = document.fullscreenElement === $(".main-column");
    $("[data-action=toggle-editor-fullscreen]")?.setAttribute("aria-pressed", String(active));
    $("[data-action=toggle-editor-fullscreen]")?.setAttribute("aria-label", active ? "Exit full-screen editor" : "Enter full-screen editor");
  });
  $("#project-template").addEventListener("change", projectUi.updateTemplateDescription);
  window.addEventListener("message", (event) => {
    const frame = $("#preview-frame");
    if (event.origin !== "null" || event.source !== frame.contentWindow || event.data?.source !== "browser-ide-preview" || event.data?.nonce !== state.previewNonce) return;
    if (event.data.type === "ready") {
      const route = state.previewRoute;
      $("#preview-address").textContent = `browser-preview / ${route?.path || event.data.message}${route?.search || ""}${route?.hash || ""}`;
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
    "new-project": projectUi.newProject,
    "create-project-template": projectUi.createProjectFromTemplate,
    "open-project": projectIO.openProject,
    "import-zip": () => $("#zip-input").click(),
    "save-project": projectIO.saveProjectToDisk,
    "export-project": projectIO.exportProject,
    "new-file": askNewFile,
    "new-folder": askNewFolder,
    "refresh-tree": renderTree,
    run: runActiveFile,
    "stop-run": stopActiveRun,
    "send-stdin": sendRuntimeInput,
    "debug-start": callController(debuggerController, "start"),
    "debug-pause": () => debuggerController.load().then((controller) => controller.command("pause")),
    "debug-resume": () => debuggerController.load().then((controller) => controller.command("resume")),
    "debug-step-over": () => debuggerController.load().then((controller) => controller.command("stepOver")),
    "debug-step-into": () => debuggerController.load().then((controller) => controller.command("stepInto")),
    "debug-step-out": () => debuggerController.load().then((controller) => controller.command("stepOut")),
    "debug-stop": callController(debuggerController, "stop"),
    "clear-console": clearConsole,
    "terminal-command": () => terminalController.submit(),
    "open-terminal": () => terminalController.open(),
    "terminal-new-session": () => terminalController.newSession(),
    "terminal-close-session": () => terminalController.closeSession(),
    "terminal-select-session": (event) => terminalController.selectSession(event),
    "terminal-copy-output": () => terminalController.copyOutput(),
    "terminal-export-output": () => terminalController.exportOutput(),
    "terminal-clear-session": () => terminalController.clearSession(),
    "terminal-search": () => terminalController.search(),
    "terminal-history": (direction) => terminalController.historyMove(direction),
    "refresh-preview": refreshPreview,
    "preview-back": () => previewController.goBack(),
    "preview-forward": () => previewController.goForward(),
    "format-file": formatActiveFile,
    "replace-search": callController(searchController, "prepareReplacements"),
    "apply-search-replace": callController(searchController, "applyReplacements"),
    "cancel-search-replace": callController(searchController, "cancelReplacements"),
    "undo-workspace-replace": callController(searchController, "undoReplacements"),
    "mark-clean": markAllClean,
    settings: () => { editorSettings.render(); keyboardShortcuts.render(); showModal("settings-modal"); },
    "export-settings": exportSettings,
    "import-settings": () => $("#settings-import-file").click(),
    help: () => { renderHelpShortcuts(); showModal("help-modal"); },
    "close-modal": closeModal,
    "open-runtime": () => { closeModal(); switchRightTab("runtime"); },
    "toggle-console": () => { state.consoleCollapsed = !state.consoleCollapsed; $("#console-body").style.display = state.consoleCollapsed ? "none" : "block"; $(".main-column").classList.toggle("console-collapsed", state.consoleCollapsed); scheduleWorkspaceStateSave(); },
    "toggle-sidebar": () => { $(".sidebar").classList.toggle("is-hidden"); panelLayout.persist(); },
    "toggle-right-panel": toggleRightPanel,
    "toggle-preview-panel": toggleRightPanel,
    "toggle-editor-fullscreen": toggleEditorFullscreen,
    "reset-panel-layout": () => { panelLayout.resetLayout(); setStatus("Panel layout restored to defaults.", "success"); },
    "project-menu": async () => { syncEditorToFile(); await saveWorkspace(true); showModal("projects-modal"); await projectUi.renderProjectList(); },
    "save-runtime": saveRuntimeSettings,
    "discover-runtimes": callController(remoteRuntimeController, "discover"),
    "cancel-runtime-discovery": callController(remoteRuntimeController, "cancel"),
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
  actions["python-list-packages"] = callController(pythonPackages, "browse");
  actions["python-add-package"] = callController(pythonPackages, "add");
  actions["python-cancel-package"] = callController(pythonPackages, "cancel");
  actions["python-remove-package"] = callController(pythonPackages, "remove");
  actions["recovery-restore"] = restoreRecoveryCandidate;
  actions["recovery-copy"] = () => recoverAsProject();
  actions["recovery-dismiss"] = dismissRecoveryCandidate;
  for (const action of ["git-init", "git-commit", "git-new-branch", "git-checkout", "git-clone", "git-add-remote", "git-remove-remote", "git-check-remote", "git-fetch", "git-pull", "git-push"]) {
    actions[action] = () => gitController.load().then((controller) => controller.runAction(action));
  }
  actions["git-refresh"] = callController(gitController, "renderStatus");
  for (const action of ["git-stage", "git-unstage", "git-show-diff", "git-discard"]) {
    actions[action] = (event) => gitController.load().then((controller) => controller.runAction(action, event.target.closest("[data-action]")?.dataset.gitPath));
  }
  actions["save-conflict-copy"] = saveConflictCopy;
  $("#settings-import-file").addEventListener("change", importSettingsFile);
  $("#runtime-language").addEventListener("change", callController(remoteRuntimeController, "renderVersions"));
  registerApplicationEvents({
    $, $$, documentObject: document, windowObject: window, state, dialogManager, actions,
    runFileContextAction, closeFileContextMenu, setSidebarView, moveEntry,
    importDirectoryFiles: projectIO.importDirectoryFiles, importZip: projectIO.importZip,
    renderSearchResults: (...args) => { void callController(searchController, "renderResults")(...args); }, renderCommandList,
    openCommandPalette, closeCommandPalette, copyEntry, cutEntry, pasteEntry,
    exportProject: projectIO.exportProject, saveWorkspace, runActiveFile, closeFile, switchRightTab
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
  try { await projectUi.loadWorkspace(); } catch (error) {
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

import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";

const index = await readFile("index.html", "utf8");
const app = await readFile("src/main.js", "utf8");
const readme = await readFile("README.md", "utf8");
const serviceWorker = await readFile("public/sw.js", "utf8");
const manifest = await readFile("public/manifest.webmanifest", "utf8");
const packageJson = JSON.parse(await readFile("package.json", "utf8"));
const workflow = await readFile(".github/workflows/deploy-pages.yml", "utf8");
const preview = await readFile("src/preview/preview-builder.js", "utf8");
const importer = await readFile("src/workspace/project-import.js", "utf8");
const exporter = await readFile("src/workspace/project-export.js", "utf8");
const codeEditor = await readFile("src/editor/code-editor.js", "utf8");
const editorLifecycle = await readFile("src/editor/editor-lifecycle-controller.js", "utf8");
const projectIO = await readFile("src/workspace/project-io-controller.js", "utf8");
const workspaceSession = await readFile("src/workspace/workspace-session-controller.js", "utf8");
const fileExplorer = await readFile("src/workspace/file-explorer-controller.js", "utf8");
const fileTree = await readFile("src/ui/file-tree.js", "utf8");
const runtimeSettings = await readFile("src/settings/runtime-settings.js", "utf8");
const terminal = await readFile("src/terminal/console-view.js", "utf8");
const runController = await readFile("src/runtime/run-controller.js", "utf8");
const runtimeOrchestrator = await readFile("src/runtime/runtime-orchestrator.js", "utf8");

assert.match(index, /id="file-tree"/);
assert.match(index, /id="file-context-menu"/);
assert.match(index, /id="preview-frame"/);
assert.match(index, /id="stdin-input"/);
assert.match(index, /id="runtime-language"/);
assert.match(index, /href="\.\/manifest\.webmanifest"/);
assert.match(index, /src="\.\/src\/main\.js"/);
assert.doesNotMatch(index, /cdn\.jsdelivr\.net\/npm\/jszip/);
assert.match(index, /JavaScript · TypeScript/);
assert.match(app, /new VirtualFileSystem/);
assert.match(app, /createEditorLifecycleController/);
assert.match(app, /createDebuggerController/);
assert.match(editorLifecycle, /createCodeEditor/);
assert.match(app, /createFileExplorerController/);
assert.match(app, /persistRuntimeSettings/);
assert.match(app, /ConsoleView/);
assert.match(app, /createProjectStore/);
assert.match(workspaceSession, /async function activateProject/);
assert.match(workspaceSession, /async function saveWorkspace/);
assert.match(workspaceSession, /async function restoreRecoveryCandidate/);
assert.match(fileExplorer, /function pasteEntry/);
assert.match(fileExplorer, /function duplicateEntry/);
assert.match(fileExplorer, /function moveEntry/);
assert.match(fileExplorer, /renderTreeView/);
assert.match(app, /RuntimeRunController/);
assert.match(runController, /new AbortController/);
assert.match(app, /stopActiveRun/);
assert.match(app, /createProjectIOController/);
assert.match(projectIO, /function exportProject/);
assert.match(projectIO, /showDirectoryPicker/);
assert.match(app, /createProjectUiController/);
const projectUi = await readFile("src/workspace/project-ui-controller.js", "utf8");
assert.match(projectUi, /async function renderProjectList/);
assert.match(app, /createSearchController/);
assert.match(app, /import\("\.\/search\/search-controller\.js"\)/);
assert.match(app, /callController\(searchController, "prepareReplacements"\)/);
assert.match(app, /renderSourceChanges/);
assert.match(app, /openCommandPalette/);
assert.match(app, /setSidebarView/);
assert.match(projectIO, /entriesFromZipFile/);
assert.match(app, /createRuntimeOrchestrator/);
assert.match(runtimeOrchestrator, /transpileTypeScript/);
assert.match(runtimeOrchestrator, /runPython/);
assert.match(preview, /inlineWorkspaceAssets/);
assert.match(importer, /MAX_IMPORTED_ARCHIVE/);
assert.match(exporter, /confirmDelete/);
assert.match(codeEditor, /EditorView/);
assert.match(fileTree, /role", "treeitem"/);
assert.match(runtimeSettings, /loadRuntimeSettings/);
assert.match(terminal, /class ConsoleView/);
assert.match(app, /serviceWorker/);
assert.doesNotMatch(index, /Search \(coming soon\)/);
assert.match(readme, /GitHub Pages/);
assert.match(readme, /multiple projects/i);
assert.match(serviceWorker, /APP_CACHE/);
assert.match(serviceWorker, /precache-manifest\.json/);
assert.match(serviceWorker, /RUNTIME_CACHE/);
assert.match(manifest, /"display": "standalone"/);
assert.equal(packageJson.type, "module");
assert.equal(packageJson.scripts.build.includes("vite build"), true);
assert.equal(packageJson.dependencies.jszip, "3.10.1");
assert.equal(packageJson.devDependencies.vite, "8.4.2");
assert.match(workflow, /npm ci/);
assert.match(workflow, /npm run build/);
assert.match(workflow, /path: dist/);
assert.match(workflow, /workflow_dispatch/);
assert.doesNotMatch(workflow, /^\s*(?:push|pull_request|schedule):/m);

for (const path of [
  "src/core/state.js",
  "src/shared/paths.js",
  "src/storage/project-store.js",
  "src/editor/code-editor.js",
  "src/ui/file-tree.js",
  "src/settings/runtime-settings.js",
  "src/terminal/console-view.js",
  "src/runtime/run-controller.js",
  "src/runtime/runtime-orchestrator.js",
  "src/ui/dialog-manager.js",
  "src/workspace/project-templates.js",
  "src/workspace/browser-dependencies.js",
  "src/workspace/local-git.js",
  "src/workspace/virtual-file-system.js",
  "src/workspace/project-export.js",
  "vite.config.js",
  "package-lock.json",
  "public/sw.js",
  "public/icon.svg",
  "public/manifest.webmanifest",
  ".github/workflows/deploy-pages.yml"
]) await access(path);

console.log("Browser IDE smoke checks passed.");

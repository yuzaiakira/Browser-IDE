import { fileLanguage } from "./languages.js";
import { byteLength, isBinaryContent } from "../shared/files.js";

/** Owns editor instances, file tabs, and per-file cursor/snapshot lifecycle. */
export function createEditorLifecycleController({
  $, documentObject = document, state, findEntry, isFile, fileName, iconForPath,
  syncEditorToFile, scheduleWorkspaceStateSave, scheduleSourceDiagnostics,
  setDirty, scheduleSave, appendConsole, setStatus, renderTree, renderProjectMeta,
  createCodeEditor = (options) => import("./code-editor.js").then(({ createCodeEditor: create }) => create(options))
}) {
  function renderTabs() {
    const tabs = $("#tabs");
    tabs.replaceChildren();
    state.openFiles.forEach((path) => {
      const entry = findEntry(path);
      if (!entry) return;
      const tab = documentObject.createElement("button");
      tab.className = `tab ${path === state.currentPath ? "active" : ""}`;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", path === state.currentPath);
      const icon = iconForPath(path);
      icon.className += " tab-icon";
      tab.append(icon);
      const name = documentObject.createElement("span");
      name.className = "tab-name";
      name.textContent = fileName(path);
      tab.append(name);
      const close = documentObject.createElement("span");
      close.className = "tab-close";
      close.textContent = "×";
      close.title = "Close tab";
      close.addEventListener("click", (event) => { event.stopPropagation(); closeFile(path); });
      tab.append(close);
      tab.addEventListener("click", () => openFile(path));
      tabs.append(tab);
    });
  }

  function createEditor(entry) {
    const generation = ++state.editorGeneration;
    syncEditorToFile();
    state.editorView?.destroy();
    state.editorView = null;
    state.editorPath = null;
    const editorHost = $("#editor");
    editorHost.replaceChildren();
    if (!entry || !isFile(entry)) { $("#empty-editor").hidden = false; return; }
    if (isBinaryContent(entry.content)) {
      $("#empty-editor").hidden = true;
      const notice = documentObject.createElement("div");
      notice.className = "binary-file-notice";
      notice.textContent = `Binary file · ${byteLength(entry.content).toLocaleString()} bytes · preserved in the workspace`;
      editorHost.append(notice);
      return;
    }
    $("#empty-editor").hidden = true;
    Promise.resolve().then(() => createCodeEditor({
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
        if (generation !== state.editorGeneration) return;
        const current = findEntry(entry.path);
        if (current) state.fileSystem.updateFile(entry.path, content);
        scheduleSourceDiagnostics(entry.path, content);
        if (state.suppressEditorSave) return;
        setDirty(true);
        scheduleSave();
      },
      onCursorChange: updateCursor,
      onWorkspaceChange: scheduleWorkspaceStateSave,
      onLanguageError: (error) => appendConsole(`Could not load syntax highlighting: ${error.message || error}`, "error")
    })).then((view) => {
      if (generation !== state.editorGeneration || state.currentPath !== entry.path) { view?.destroy?.(); return; }
      state.editorView = view;
      state.editorPath = entry.path;
      scheduleSourceDiagnostics(entry.path, entry.content);
      scheduleWorkspaceStateSave();
    }).catch((error) => {
      if (generation === state.editorGeneration) appendConsole(`Could not load the code editor: ${error.message || error}`, "error");
    });
  }

  function updateCursor(editorState) {
    const position = editorState.selection.main.head;
    state.cursorLine = editorState.doc.lineAt(position).number;
    const line = editorState.doc.lineAt(position);
    $("#cursor-position").textContent = `Ln ${line.number}, Col ${position - line.from + 1}`;
    scheduleWorkspaceStateSave();
  }

  function openFile(path) {
    const entry = findEntry(path);
    if (!entry || !isFile(entry)) return;
    syncEditorToFile();
    state.currentPath = path;
    if (!state.openFiles.includes(path)) state.openFiles.push(path);
    createEditor(entry);
    renderTree();
    renderTabs();
    renderProjectMeta();
    updateFileStatus(path);
    setDirty(false);
    scheduleWorkspaceStateSave();
  }

  function closeFile(path) {
    const index = state.openFiles.indexOf(path);
    if (index < 0) return;
    state.openFiles.splice(index, 1);
    if (path === state.currentPath) {
      const next = state.openFiles[index] || state.openFiles[index - 1] || null;
      state.currentPath = null;
      if (next) openFile(next);
      else { createEditor(null); renderTabs(); renderProjectMeta(); updateFileStatus(null); }
    } else renderTabs();
  }

  function updateFileStatus(path) {
    $("#current-language").textContent = path ? fileLanguage(path).replace(/^./, (letter) => letter.toUpperCase()) : "Plain Text";
    $("#file-encoding").textContent = "UTF-8";
  }

  return { renderTabs, createEditor, updateCursor, openFile, closeFile, updateFileStatus };
}

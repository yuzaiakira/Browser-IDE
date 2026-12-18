import { isDiagnosticRevisionCurrent, snapshotDiagnosticRevisions } from "./diagnostic-revisions.js";

const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;

/** Owns syntax/semantic analysis, stale-result protection, editor markers, and Problems navigation. */
export function createDiagnosticsController({
  $, state, documentObject = document, analysis, workspaceEntries, isFile,
  openFile, setStatus = () => {}, appendConsole = () => {}, setProblemCount = () => {},
  loadDiagnostics = () => import("./diagnostics.js"),
  updateEditorDiagnostics = async (view, diagnostics) => {
    const editor = await import("./code-editor.js");
    editor.updateCodeEditorDiagnostics(view, diagnostics);
  },
  setTimer = setTimeout, clearTimer = clearTimeout, requestFrame = globalThis.requestAnimationFrame
}) {
  const cache = new Map();
  const timers = new Map();
  const revisions = new Map();
  let analysisTimer = null;

  function keyFor(projectId, path) { return `${projectId}\u0000${path}`; }

  function renderEditorDiagnostics() {
    const container = $("#editor-problems");
    if (!container) return;
    container.replaceChildren();
    const projectId = state.project?.id;
    if (!projectId) { setProblemCount(0); return; }
    let total = 0;
    for (const entry of workspaceEntries()) {
      if (!isFile(entry)) continue;
      for (const diagnostic of cache.get(keyFor(projectId, entry.path)) || []) {
        total += 1;
        const row = documentObject.createElement("button");
        row.type = "button";
        row.className = `problem-item ${diagnostic.severity}`;
        row.dataset.action = "open-problem";
        row.dataset.problemPath = entry.path;
        row.dataset.problemLine = String(diagnostic.line);
        row.dataset.problemColumn = String(diagnostic.column);
        row.textContent = `${entry.path}:${diagnostic.line}:${diagnostic.column} · ${diagnostic.message}`;
        row.title = row.textContent;
        container.append(row);
      }
    }
    setProblemCount(total);
  }

  function editorDiagnostics(projectId, path) {
    return cache.get(keyFor(projectId, path)) || [];
  }

  function updateCurrentEditor(projectId, path, revision, diagnostics) {
    const view = state.editorView;
    if (state.project?.id !== projectId || state.currentPath !== path || !view || revisions.get(keyFor(projectId, path)) !== revision) return;
    void updateEditorDiagnostics(view, diagnostics).catch((error) => {
      if (state.project?.id === projectId) appendConsole(`Could not update editor diagnostics: ${error.message || error}`, "info");
    });
  }

  function scheduleTypeScriptAnalysis(projectId = state.project?.id) {
    if (!projectId) return;
    clearTimer(analysisTimer);
    analysisTimer = setTimer(() => {
      analysisTimer = null;
      if (state.project?.id !== projectId) return;
      const entries = workspaceEntries();
      if (!entries.some((entry) => isFile(entry) && SOURCE_FILE.test(entry.path) && typeof entry.content === "string")) return;
      const sourceRevisions = snapshotDiagnosticRevisions(entries, projectId, revisions);
      analysis.analyze(entries, { projectId, sourceRevisions }).catch(() => {});
    }, 450);
  }

  function scheduleSourceDiagnostics(path, source) {
    const projectId = state.project?.id;
    if (!projectId || typeof source !== "string") return;
    const key = keyFor(projectId, path);
    const revision = (revisions.get(key) || 0) + 1;
    revisions.set(key, revision);
    cache.set(key, []);
    renderEditorDiagnostics();
    updateCurrentEditor(projectId, path, revision, []);
    scheduleTypeScriptAnalysis(projectId);
    clearTimer(timers.get(key));
    timers.set(key, setTimer(async () => {
      timers.delete(key);
      try {
        const diagnosticsModule = await loadDiagnostics();
        const diagnostics = diagnosticsModule.supportsDiagnostics(path)
          ? await diagnosticsModule.diagnoseSource(path, source)
          : [];
        if (state.project?.id !== projectId || revisions.get(key) !== revision) return;
        const semantic = (cache.get(key) || []).filter((item) => item.source === "typescript");
        cache.set(key, [...diagnostics, ...semantic]);
        renderEditorDiagnostics();
        updateCurrentEditor(projectId, path, revision, [...diagnostics, ...semantic]);
      } catch (error) {
        if (state.project?.id === projectId && revisions.get(key) === revision) {
          appendConsole(`Diagnostics could not analyze ${path}: ${error.message || error}`, "info");
        }
      }
    }, 300));
  }

  async function openProblemAction(event) {
    const button = event.target.closest("[data-problem-path]");
    const path = button?.dataset.problemPath;
    if (!path) return;
    const projectId = state.project?.id;
    const line = Number(button.dataset.problemLine) || 1;
    const column = Number(button.dataset.problemColumn) || 1;
    openFile(path);
    for (let attempt = 0; attempt < 40 && (!state.editorView || state.editorPath !== path); attempt += 1) {
      if (state.project?.id !== projectId) return;
      await new Promise((resolve) => requestFrame(resolve));
    }
    const view = state.editorView;
    if (state.project?.id !== projectId || !view || state.editorPath !== path) return;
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

  analysis.setCallbacks({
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
        if (!isFile(entry) || !SOURCE_FILE.test(entry.path) || typeof entry.content !== "string") continue;
        const key = keyFor(projectId, entry.path);
        if (!isDiagnosticRevisionCurrent(context, entry.path, revisions.get(key) || 0)) continue;
        const syntax = (cache.get(key) || []).filter((diagnostic) => diagnostic.source !== "typescript");
        cache.set(key, [...syntax, ...(byPath.get(entry.path) || [])]);
      }
      renderEditorDiagnostics();
      if (state.currentPath && state.editorView) {
        void updateEditorDiagnostics(state.editorView, editorDiagnostics(projectId, state.currentPath)).catch(() => {});
      }
    },
    onError: (error, context) => {
      if (context?.projectId === state.project?.id) setStatus(`TypeScript analysis unavailable: ${error.message || error}`, "error");
    }
  });

  function dispose() {
    for (const timer of timers.values()) clearTimer(timer);
    timers.clear();
    clearTimer(analysisTimer);
    analysisTimer = null;
  }

  return { scheduleSourceDiagnostics, scheduleTypeScriptAnalysis, renderEditorDiagnostics, openProblemAction, editorDiagnostics, dispose };
}

import { prepareWorkspaceReplacement, searchPattern, searchWorkspace } from "./workspace-search.js";

export function createSearchController({
  $, documentObject = document, state, workspaceEntries, findEntry, openFile,
  syncEditorToFile, syncProjectEntries, renderTree, renderSourceChanges,
  setDirty, scheduleSave, setStatus, appendConsole
}) {
  function renderResults() {
    const results = $("#search-results");
    const summary = $("#search-summary");
    if (!results || !state.project) return;
    const query = $("#search-query")?.value || "";
    results.replaceChildren();
    if (summary) summary.textContent = "";
    if (!query.trim()) {
      const empty = documentObject.createElement("div");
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
      const result = documentObject.createElement("button");
      result.type = "button";
      result.className = "search-result";
      const path = documentObject.createElement("span");
      path.className = "search-result-path";
      const pathText = documentObject.createElement("span");
      pathText.textContent = `${match.path}:${match.lineNumber}`;
      const count = documentObject.createElement("span");
      count.className = "search-result-count";
      count.textContent = `${match.count} ${match.count === 1 ? "match" : "matches"}`;
      path.append(pathText, count);
      const line = documentObject.createElement("span");
      line.className = "search-result-line";
      line.textContent = match.line;
      result.append(path, line);
      result.addEventListener("click", () => openSearchResult(match.path, match.lineNumber));
      results.append(result);
    }
    if (!search.matchCount) {
      const empty = documentObject.createElement("div");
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

  function prepareReplacements() {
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
      const row = documentObject.createElement("article");
      row.className = "replace-preview-file";
      const heading = documentObject.createElement("strong");
      heading.textContent = `${file.path} · ${file.matchCount}`;
      const before = file.before.split("\n");
      const after = file.after.split("\n");
      const regex = searchPattern(plan.query, plan.options);
      const first = regex.exec(file.before);
      const lineNumber = first ? file.before.slice(0, first.index).split("\n").length - 1 : 0;
      const sample = documentObject.createElement("pre");
      sample.textContent = `− ${before[lineNumber] || ""}\n+ ${after[lineNumber] || ""}`;
      row.append(heading, sample);
      list.append(row);
    }
  }

  function cancelReplacements() {
    state.pendingWorkspaceReplacement = null;
    $("#replace-preview").hidden = true;
  }

  function applyReplacements() {
    const plan = state.pendingWorkspaceReplacement;
    if (!plan) return;
    if (plan.files.some((file) => findEntry(file.path)?.content !== file.before)) {
      cancelReplacements();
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
    renderTree(); renderResults(); renderSourceChanges(); setDirty(true); scheduleSave();
    appendConsole(`Replaced ${plan.matchCount} match${plan.matchCount === 1 ? "" : "es"} in ${plan.files.length} file${plan.files.length === 1 ? "" : "s"}.`, "success");
    setStatus("Workspace updated", "success");
  }

  function undoReplacements() {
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
    renderTree(); renderResults(); renderSourceChanges(); setDirty(true); scheduleSave();
    appendConsole(`Undid workspace replacement across ${plan.files.length} file${plan.files.length === 1 ? "" : "s"}.`, "success");
    setStatus("Workspace replacement undone", "success");
  }

  return { renderResults, openSearchResult, prepareReplacements, applyReplacements, cancelReplacements, undoReplacements };
}

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/i;
const IDENTIFIER = /^[$A-Z_a-z][$\w]*$/;

/** Coordinates TypeScript language-service actions with editor and workspace APIs. */
export function createLanguageNavigationController({
  analyzer,
  syncEditor,
  workspaceEntries,
  findEntry,
  getCurrentPath,
  getEditorView,
  updateFile,
  markDirty,
  scheduleSave,
  scheduleAnalysis,
  renderWorkspace,
  showResults,
  setStatus,
  prompt = (message, value) => window.prompt(message, value),
  openFile,
  closeModal = () => {},
  waitForEditor = async () => {},
  showModal = () => {}
}) {
  function activePosition() {
    syncEditor();
    const path = getCurrentPath();
    const entry = findEntry(path);
    const view = getEditorView();
    if (!entry || entry.kind !== "file" || typeof entry.content !== "string" || !SOURCE_EXTENSION.test(entry.path)) {
      throw new Error("Open a JavaScript or TypeScript source file first.");
    }
    return { path: entry.path, offset: view?.state.selection.main.head || 0 };
  }

  async function openResultAt(result) {
    if (!findEntry(result.path)) return;
    closeModal();
    openFile(result.path);
    await waitForEditor(result.path);
    const view = getEditorView();
    if (!view || getCurrentPath() !== result.path) return;
    const line = view.state.doc.line(Math.min(result.line, view.state.doc.lines));
    const offset = Math.min(line.to, line.from + result.column - 1);
    view.dispatch({ selection: { anchor: offset }, scrollIntoView: true });
    view.focus();
  }

  async function run(action) {
    try {
      const { path, offset } = activePosition();
      const files = workspaceEntries();
      if (action === "workspaceSymbols") {
        const query = prompt("Search JavaScript and TypeScript workspace symbols:");
        if (query === null || !query.trim()) return;
        const results = await analyzer.languageAction(action, files, query.trim());
        showResults(`Workspace symbols · ${results.length}`, results);
        showModal();
        return;
      }
      if (action === "documentSymbols") {
        const results = await analyzer.languageAction(action, files, path);
        showResults(`Symbols · ${path}`, results);
        showModal();
        return;
      }
      if (action === "renameSymbol") {
        const rename = await analyzer.languageAction(action, files, path, offset);
        if (!rename.canRename) throw new Error(rename.message);
        const newName = prompt(`Rename “${rename.displayName}” to:`, rename.displayName);
        if (newName === null) return;
        if (!IDENTIFIER.test(newName)) throw new Error("Enter a valid JavaScript identifier.");
        const grouped = new Map();
        for (const location of rename.locations) {
          const edits = grouped.get(location.path) || [];
          edits.push(location);
          grouped.set(location.path, edits);
        }
        const nextContents = new Map();
        for (const [filePath, edits] of grouped) {
          const entry = findEntry(filePath);
          if (!entry || entry.kind !== "file" || typeof entry.content !== "string") {
            throw new Error(`Rename stopped because ${filePath} is no longer in the workspace.`);
          }
          let next = entry.content;
          for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
            next = `${next.slice(0, edit.start)}${edit.prefixText || ""}${newName}${edit.suffixText || ""}${next.slice(edit.start + edit.length)}`;
          }
          nextContents.set(filePath, next);
        }
        for (const [filePath, content] of nextContents) {
          if (filePath === getCurrentPath() && getEditorView()) {
            const changes = grouped.get(filePath).map((edit) => ({
              from: edit.start,
              to: edit.start + edit.length,
              insert: `${edit.prefixText || ""}${newName}${edit.suffixText || ""}`
            })).sort((a, b) => a.from - b.from);
            getEditorView().dispatch({ changes });
          } else updateFile(filePath, content);
        }
        markDirty();
        scheduleSave();
        scheduleAnalysis();
        renderWorkspace();
        setStatus(`Renamed ${rename.displayName} in ${rename.locations.length} location(s).`, "success");
        return;
      }
      const results = await analyzer.languageAction(action, files, path, offset);
      if (action === "goToDefinition" && results.length === 1) {
        await openResultAt(results[0]);
        return;
      }
      showResults(`${action === "findReferences" ? "References" : "Definitions"} · ${results.length}`, results);
      showModal();
    } catch (error) {
      setStatus(error.message || String(error), "error");
    }
  }

  function openResultAction(event) {
    const button = event.target.closest("[data-language-path]");
    const path = button?.dataset.languagePath;
    if (!path) return;
    void openResultAt({ path, line: Number(button.dataset.languageLine) || 1, column: Number(button.dataset.languageColumn) || 1 });
  }

  return { run, openResultAt, openResultAction };
}

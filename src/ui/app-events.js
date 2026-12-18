/** Register DOM-to-application event routing without importing app state or modules. */
import { matchesKeyboardShortcut } from "../settings/keyboard-shortcuts.js";

export function registerApplicationEvents({
  $, $$, documentObject = document, windowObject = window, state, dialogManager, actions,
  runFileContextAction, closeFileContextMenu, setSidebarView, moveEntry,
  importDirectoryFiles, importZip, renderSearchResults, renderCommandList,
  openCommandPalette, closeCommandPalette, copyEntry, cutEntry, pasteEntry,
  exportProject, saveWorkspace, runActiveFile, closeFile, switchRightTab
}) {
  documentObject.addEventListener("click", (event) => {
    const contextAction = event.target.closest("[data-context-action]")?.dataset.contextAction;
    if (contextAction) { runFileContextAction(contextAction); return; }
    if (!event.target.closest("#file-context-menu") && !event.target.closest(".tree-actions-button")) closeFileContextMenu();
    const panel = event.target.closest("[data-panel]")?.dataset.panel;
    if (panel) { setSidebarView(panel); return; }
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action) { actions[action]?.(event); return; }
    if (event.target === $("#modal-backdrop")) { actions["close-modal"]?.(); return; }
    if (event.target === $("#command-palette")) { closeCommandPalette(); return; }
    const rightTab = event.target.closest("[data-right-tab]")?.dataset.rightTab;
    if (rightTab) { switchRightTab(rightTab); return; }
    const consoleTab = event.target.closest("[data-console-tab]")?.dataset.consoleTab;
    if (consoleTab) {
      $("#console-output").hidden = consoleTab !== "output";
      $("#terminal-view").hidden = consoleTab !== "terminal";
      $("#problems-output").hidden = consoleTab !== "problems";
      $("#debug-output").hidden = consoleTab !== "debug";
      $(".stdin-panel").hidden = consoleTab === "terminal";
      $$(`[data-console-tab]`).forEach((button) => button.classList.toggle("active", button.dataset.consoleTab === consoleTab));
      if (consoleTab === "terminal") actions['open-terminal']?.();
    }
  });

  const tree = $("#file-tree");
  tree.addEventListener("dragover", (event) => {
    if (!state.draggedPath || event.target.closest("[data-kind=folder]")) return;
    event.preventDefault();
    tree.classList.add("drop-target");
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  });
  tree.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget || !tree.contains(event.relatedTarget)) tree.classList.remove("drop-target");
  });
  tree.addEventListener("drop", (event) => {
    if (!state.draggedPath || event.target.closest("[data-kind=folder]")) return;
    event.preventDefault();
    const path = event.dataTransfer?.getData("text/plain") || state.draggedPath;
    tree.classList.remove("drop-target");
    moveEntry(path, "");
  });
  $("#file-context-menu").addEventListener("keydown", (event) => {
    const buttons = $$("button", $("#file-context-menu"));
    const current = buttons.indexOf(documentObject.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      const path = state.contextTargetPath;
      closeFileContextMenu();
      $(`#file-tree [data-path="${windowObject.CSS.escape(path || "")}"]`)?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? (current + 1) % buttons.length : (current - 1 + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  });
  $("#directory-input").addEventListener("change", (event) => importDirectoryFiles(event.target.files));
  $("#zip-input").addEventListener("change", (event) => event.target.files[0] && importZip(event.target.files[0]));
  $("#runtime-endpoint").value = state.settings.runtimeEndpoint;
  $("#runtime-catalog-endpoint").value = state.settings.runtimeCatalogEndpoint || "";
  $("#runtime-language").value = state.settings.runtimeLanguage;
  $("#runtime-version").value = state.settings.runtimeVersion;
  ["search-query", "search-replace", "search-case", "search-word"].forEach((id) => {
    const field = $(`#${id}`);
    field?.addEventListener(field.type === "checkbox" ? "change" : "input", renderSearchResults);
  });
  $("#terminal-form").addEventListener("submit", (event) => {
    event.preventDefault();
    actions["terminal-command"]?.();
  });
  $("#terminal-input").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const replacement = actions["terminal-history"]?.(event.key === "ArrowUp" ? -1 : 1);
    if (typeof replacement !== "string") return;
    event.preventDefault();
    event.currentTarget.value = replacement;
  });
  $("#terminal-search").addEventListener("input", () => actions["terminal-search"]?.());
  $("#command-query").addEventListener("input", () => { state.commandSelection = 0; renderCommandList(); });
  $("#command-query").addEventListener("keydown", (event) => {
    const items = $$(".command-item");
    if (event.key === "ArrowDown") { event.preventDefault(); state.commandSelection = Math.min(state.commandSelection + 1, Math.max(0, items.length - 1)); renderCommandList(); }
    if (event.key === "ArrowUp") { event.preventDefault(); state.commandSelection = Math.max(0, state.commandSelection - 1); renderCommandList(); }
    if (event.key === "Enter") { event.preventDefault(); items[state.commandSelection]?.click(); }
  });
  windowObject.addEventListener("keydown", (event) => {
    if (dialogManager.handleKeydown(event)) return;
    if (event.key === "Escape" && !$("#command-palette").hidden) { closeCommandPalette(); return; }
    const treeRow = documentObject.activeElement.closest?.("#file-tree [role=treeitem]");
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && treeRow && ["c", "x", "v"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (event.key.toLowerCase() === "c") copyEntry(treeRow.dataset.path);
      if (event.key.toLowerCase() === "x") cutEntry(treeRow.dataset.path);
      if (event.key.toLowerCase() === "v") pasteEntry(treeRow.dataset.path);
      return;
    }
    const shortcuts = state.keyboardShortcuts || {};
    const actionsForShortcut = [
      ["save", () => saveWorkspace()],
      ["export", () => exportProject()],
      ["search", () => setSidebarView("search")],
      ["palette", openCommandPalette],
      ["run", runActiveFile],
      ["closeTab", () => { if (state.currentPath) closeFile(state.currentPath); }]
    ];
    for (const [action, invoke] of actionsForShortcut) {
      if (!matchesKeyboardShortcut(event, shortcuts[action], windowObject.navigator?.platform || "")) continue;
      event.preventDefault();
      invoke();
      return;
    }
  });
  documentObject.addEventListener("visibilitychange", () => {
    if (documentObject.visibilityState === "hidden" && state.project) saveWorkspace(true);
  });
  windowObject.addEventListener("beforeunload", (event) => {
    if (!state.dirty && !state.projectConflict) return;
    event.preventDefault();
    event.returnValue = "";
  });
  windowObject.addEventListener("click", (event) => {
    if (!event.target.closest("#file-context-menu") && !event.target.closest(".tree-actions-button")) closeFileContextMenu();
  });
}

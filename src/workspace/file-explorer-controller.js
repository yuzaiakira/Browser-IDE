import { extension, fileName, parentPath, validateWorkspacePath } from "../shared/paths.js";
import { languageByExtension } from "../editor/languages.js";
import { renderFileTree } from "../ui/file-tree.js";

/** Owns workspace explorer rendering, context actions, and VFS mutations. */
export function createFileExplorerController({
  $, $$, documentObject = document, windowObject = window, state,
  renderTreeView = renderFileTree,
  workspaceEntries, findEntry, firstFile, syncEditorToFile, syncProjectEntries,
  openFile, createEditor, renderTabs, renderProjectMeta, renderAll,
  setDirty, scheduleSave, renderSourceChanges, setStatus, appendConsole,
  promptPath = (message, value) => windowObject.prompt(message, value),
  confirmDelete = (message) => windowObject.confirm(message)
}) {
  function iconForPath(path) {
    return createFileIcon(path, documentObject);
  }

  function renderTree() {
    if (!state.project) return;
    renderTreeView({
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
      const button = documentObject.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.dataset.contextAction = command.id;
      button.textContent = command.label;
      menu.append(button);
    }
    menu.hidden = false;
    menu.style.left = `${Math.max(8, Math.min(x, windowObject.innerWidth - 210))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, windowObject.innerHeight - Math.min(commands.length * 34 + 12, 340)))}px`;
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

  function toggleFolder(path) {
    state.expandedPaths.has(path) ? state.expandedPaths.delete(path) : state.expandedPaths.add(path);
    renderTree();
  }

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
    const path = promptPath("File path", defaultPath);
    if (path) addFile(path);
  }

  function askNewFolder(defaultPath = "src/components") {
    const path = promptPath("Folder path", defaultPath);
    if (path) addFolder(path);
  }

  function renameEntry(path) {
    const entry = findEntry(path);
    if (!entry) return;
    const requested = promptPath("Rename path", path);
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
      renderTree();
      renderTabs();
      renderProjectMeta();
      if (state.currentPath) createEditor(findEntry(state.currentPath));
      renderSourceChanges();
      setDirty(true);
      scheduleSave();
    } catch (error) {
      reportFileSystemError(error);
    }
  }

  function deleteEntry(path) {
    const entry = findEntry(path);
    if (!entry || !confirmDelete(`Delete ${path}?`)) return;
    syncEditorToFile();
    state.fileSystem.delete(path);
    syncProjectEntries();
    state.openFiles = state.openFiles.filter((item) => item !== path && !(entry.kind === "folder" && item.startsWith(`${path}/`)));
    if (state.currentPath === path || (entry.kind === "folder" && state.currentPath?.startsWith(`${path}/`))) {
      state.currentPath = state.openFiles[0] || firstFile()?.path || null;
      if (state.currentPath) openFile(state.currentPath);
      else { createEditor(null); renderTabs(); renderProjectMeta(); }
    }
    renderTree();
    renderTabs();
    renderProjectMeta();
    renderSourceChanges();
    setDirty(true);
    scheduleSave();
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
      if (!source) return false;
      const destinationPath = folderPath ? `${folderPath}/${fileName(path)}` : fileName(path);
      if (destinationPath === path) return true;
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

  return {
    renderTree, closeFileContextMenu, openFileContextMenu, runFileContextAction,
    focusTreePath, toggleFolder, addFile, addFolder, askNewFile, askNewFolder,
    renameEntry, deleteEntry, copyEntry, cutEntry, pasteEntry, duplicateEntry, moveEntry
  };
}

export function createFileIcon(path, documentObject = document) {
  const ext = extension(path);
  const symbols = { js: "JS", mjs: "JS", ts: "TS", py: "PY", html: "◇", htm: "◇", css: "#", scss: "#", json: "{}", md: "M", markdown: "M", java: "☕", c: "C", h: "C", cpp: "C+", rs: "R", go: "G" };
  const icon = documentObject.createElement("span");
  icon.className = `tree-icon file-icon-${languageByExtension[ext] || "default"}`;
  icon.textContent = symbols[ext] || "·";
  return icon;
}

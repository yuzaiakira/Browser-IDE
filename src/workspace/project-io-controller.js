import { entriesFromDirectoryFiles, entriesFromZipFile, readDirectoryHandleSnapshot } from "./project-import.js";
import { writeDirectoryHandle } from "./project-export.js";

/** Owns project archive and native-directory input/output flows. */
export function createProjectIOController({
  $, windowObject = window, state, projectStore, createProject, activateProject,
  saveWorkspace, syncEditorToFile, workspaceEntries, isFile, downloadBlob,
  appendConsole, setStatus, confirmDialog = (message) => windowObject.confirm(message)
}) {
  async function exportProject() {
    syncEditorToFile();
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    workspaceEntries().filter((entry) => entry.kind === "folder").forEach((entry) => zip.folder(entry.path));
    workspaceEntries().filter(isFile).forEach((entry) => zip.file(entry.path, entry.content));
    const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
    downloadBlob(blob, `${state.project.name.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase() || "browser-project"}.zip`);
    appendConsole("Project exported as ZIP.", "success");
    setStatus("Exported project", "success");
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
    if (windowObject.showDirectoryPicker) {
      try {
        const handle = await windowObject.showDirectoryPicker({ mode: "read" });
        const snapshot = await readDirectoryHandleSnapshot(handle);
        const project = createProject(handle.name, snapshot.entries);
        project.workspaceState = { ...(project.workspaceState || {}), folderBaseline: snapshot.fingerprints };
        if (await activateProject(project, `Opened ${handle.name}.`)) {
          try { await projectStore.saveDirectoryHandle(project.id, handle); }
          catch (error) { appendConsole(`The folder was opened, but this browser cannot remember its handle. Select it again to sync later. ${error.message || error}`, "info"); }
        }
        return;
      } catch (error) {
        if (error?.name === "AbortError") return;
        appendConsole(`Could not open folder: ${error.message || error}`, "error");
      }
    }
    $("#directory-input").click();
  }

  async function saveProjectToDisk() {
    if (!await saveWorkspace()) return;
    if (!windowObject.showDirectoryPicker) {
      appendConsole("The browser copy is saved. Use Export to download a ZIP for your filesystem.", "info");
      return;
    }
    try {
      const savedHandle = await projectStore.loadDirectoryHandle(state.project.id);
      let directory = null;
      if (savedHandle?.queryPermission) {
        try {
          if (await savedHandle.queryPermission({ mode: "readwrite" }) === "granted") directory = savedHandle;
        } catch { /* Re-prompt through the picker when a saved permission expired. */ }
      }
      if (!directory) directory = await windowObject.showDirectoryPicker({ mode: "readwrite" });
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
          return confirmDialog(`Some host files differ from the versions imported into this workspace. OK overwrites or restores the listed workspace paths; Cancel leaves the folder unchanged.\n\n${sample}${remainder}`)
            ? { overwritePaths: conflicts.filter((conflict) => conflict.kind !== "modified-stale").map(({ path }) => path) }
            : null;
        },
        confirmDelete: (staleFiles) => {
          const sample = staleFiles.slice(0, 8).map((path) => `• ${path}`).join("\n");
          const remainder = staleFiles.length > 8 ? `\n… and ${staleFiles.length - 8} more` : "";
          return confirmDialog(`These ${staleFiles.length} unchanged files were imported into this workspace and later removed here. Delete only these files from the selected folder? Untracked or externally changed files are preserved.\n\n${sample}${remainder}`);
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
    } catch (error) {
      if (error?.name !== "AbortError") appendConsole(`Could not save folder: ${error.message || error}`, "error");
    }
  }

  return { exportProject, importZip, importDirectoryFiles, openProject, saveProjectToDisk };
}

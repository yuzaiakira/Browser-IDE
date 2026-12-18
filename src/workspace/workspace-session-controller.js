import { VirtualFileSystem } from "./virtual-file-system.js";

/**
 * Owns the active workspace session: in-memory VFS attachment, editor/workspace
 * snapshots, optimistic saves, conflict copies, and crash recovery.
 *
 * UI rendering and browser dialogs are injected so the persistence flow can be
 * exercised without booting the full application.
 */
export function createWorkspaceSessionController({
  $, state, projectLifecycle, projectStore, clone, isFile,
  normalizeEditorSettings, setStatus, appendConsole, setDirty,
  formatActiveFile, renderAll, setSidebarView, renderSourceChanges,
  openFile, createEditor, clearConsole, closeModal, showModal,
  now = Date.now, setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout
}) {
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
    clearTimeoutFn(state.workspaceStateTimer);
    state.workspaceStateTimer = setTimeoutFn(() => {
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
    clearTimeoutFn(state.workspaceStateTimer);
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

  function setProjectBaseline() {
    syncProjectEntries();
    state.baselineEntries = clone(state.project?.entries || []);
  }

  function firstFile() {
    return state.project?.entries.find(isFile);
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

  async function activateProject(project, message = "", { saveCurrent = true, persist = true } = {}) {
    if (saveCurrent && state.project && !await saveWorkspace(true)) return false;
    // Detach the prior editor before changing the project model; otherwise a
    // same-named file in the incoming project could be overwritten by old text.
    createEditor(null);
    const nextProject = clone(project);
    if (persist) {
      const savedWorkspaceState = await projectStore.loadWorkspaceState(nextProject.id);
      if (savedWorkspaceState) nextProject.workspaceState = { ...(nextProject.workspaceState || {}), ...savedWorkspaceState };
    }
    const nextFileSystem = new VirtualFileSystem(nextProject.entries || []);
    nextProject.entries = nextFileSystem.entries;
    if (persist) await projectLifecycle.put(nextProject);
    clearTimeoutFn(state.saveTimer);
    state.saveTimer = null;
    clearTimeoutFn(state.workspaceStateTimer);
    state.workspaceStateTimer = null;
    clearTimeoutFn(state.recoveryTimer);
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
    $(".main-column").classList.toggle("console-collapsed", state.consoleCollapsed);
    if (state.currentPath) openFile(state.currentPath); else createEditor(null);
    clearConsole();
    closeModal();
    if (message) appendConsole(message, "success");
    return true;
  }

  function recoveryKey(projectId = state.project?.id) {
    return projectId ? `${projectId}:${state.recoveryTabId}` : null;
  }

  function scheduleRecoverySnapshot() {
    clearTimeoutFn(state.recoveryTimer);
    state.recoveryTimer = setTimeoutFn(() => { void writeRecoverySnapshot(); }, 120);
  }

  function writeRecoverySnapshot() {
    if (!state.project) return Promise.resolve();
    clearTimeoutFn(state.recoveryTimer);
    syncEditorToFile();
    syncProjectEntries();
    captureWorkspaceState();
    state.recoveryRevision = Math.max(now(), state.recoveryRevision + 1);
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
      capturedAt: now(),
      project: clone(state.project)
    };
    state.recoveryWrite = state.recoveryWrite.catch(() => {}).then(() => projectStore.saveRecoverySnapshot(snapshot));
    state.recoveryWrite = state.recoveryWrite.catch((error) => {
      setStatus("Could not preserve unsaved changes", "error");
      appendConsole(`Could not preserve a recovery copy: ${error.message || error}`, "error");
    });
    return state.recoveryWrite;
  }

  function scheduleSave() {
    clearTimeoutFn(state.saveTimer);
    scheduleRecoverySnapshot();
    state.saveTimer = setTimeoutFn(() => {
      state.saveTimer = null;
      saveWorkspace(true).catch(() => {});
    }, state.editorPreferences.autosaveDelay);
  }

  async function saveWorkspace(silent = false) {
    if (state.projectConflict) { setStatus("Project changed in another tab · save a copy before leaving", "error"); return false; }
    if (!state.project) return false;
    clearTimeoutFn(state.saveTimer);
    state.saveTimer = null;
    const expectedUpdatedAt = state.project.updatedAt ?? null;
    const nextUpdatedAt = Math.max(now(), Number(expectedUpdatedAt || 0) + 1);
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
      clearTimeoutFn(state.recoveryTimer);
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
      clearTimeoutFn(state.saveTimer);
      state.saveTimer = null;
      syncEditorToFile();
      syncProjectEntries();
      const copy = clone(state.project);
      copy.id = globalThis.crypto?.randomUUID?.() || `project-${now()}-${Math.random().toString(16).slice(2)}`;
      copy.name = `${copy.name || "untitled-project"} (conflict copy)`;
      copy.updatedAt = now();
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
    $("#recovery-details").textContent = `An unsaved browser session was captured ${new Date(candidate.capturedAt || now()).toLocaleString()}. It contains ${(candidate.project.entries || []).filter(isFile).length} files.`;
    $("[data-action='recovery-restore']").hidden = !canRestore;
    showModal("recovery-modal");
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
      recovered.id = globalThis.crypto?.randomUUID?.() || `project-${now()}-${Math.random().toString(16).slice(2)}`;
      recovered.name = `${recovered.name || "untitled-project"} (recovered)`;
      recovered.updatedAt = now();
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
      recovered.updatedAt = Math.max(now(), Number(currentProject.updatedAt || 0) + 1);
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

  return {
    attachFileSystem, syncProjectEntries, restoreWorkspaceState, captureWorkspaceState,
    scheduleWorkspaceStateSave, persistWorkspaceStateNow, workspaceEntries, findEntry,
    setProjectBaseline, firstFile, syncEditorToFile, activateProject, recoveryKey,
    scheduleRecoverySnapshot, writeRecoverySnapshot, scheduleSave, saveWorkspace,
    saveConflictCopy, showNextRecoveryCandidate, loadRecoveryCandidates,
    dismissRecoveryCandidate, recoverAsProject, restoreRecoveryCandidate
  };
}

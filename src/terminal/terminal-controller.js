import { createTerminalSessionStore, formatTerminalTranscript } from "./terminal-sessions.js";
import { VirtualShell } from "./virtual-shell.js";

/** Owns terminal UI, per-project session state, and VFS shell dispatch. */
export function createTerminalController({
  $, state, projectStore, scheduleWorkspaceStateSave, setStatus, downloadBlob, syncProjectEntries,
  renderWorkspace, setDirty, scheduleSave, openFile, showOutputTab, runActiveFile,
  confirmDelete = (path) => globalThis.confirm(`Remove ${path} from this workspace? This operation will be saved locally.`),
  documentObject = globalThis.document,
  navigatorObject = globalThis.navigator,
  BlobConstructor = globalThis.Blob
}) {
  let projectId = null;
  let sessions = null;
  let shells = new Map();

  function currentSessions() {
    if (!state.project) throw new Error("Open a workspace before using the shell.");
    if (projectId !== state.project.id) {
      sessions = createTerminalSessionStore({ initial: state.project.workspaceState?.terminalSessions, legacyCwd: state.project.workspaceState?.terminalCwd || "" });
      shells = new Map();
      projectId = state.project.id;
      if (sessions.recoveredCorruptState) setStatus("Saved terminal session data was damaged; opened a clean virtual terminal.", "error");
    }
    return sessions;
  }

  function currentShell() {
    const store = currentSessions();
    const session = store.active();
    let shell = shells.get(session.id);
    if (!shell) {
      try { shell = new VirtualShell(session.cwd); }
      catch { shell = new VirtualShell(); }
      const current = shell.cwd ? state.fileSystem?.get(shell.cwd) : null;
      if (shell.cwd && (!current || current.kind !== "folder")) shell = new VirtualShell();
      store.setCwd(shell.cwd, session.id);
      shells.set(session.id, shell);
    }
    return shell;
  }

  function persist() {
    if (!state.project) return;
    persistStore(state.project, currentSessions());
  }

  function persistStore(project, store) {
    project.workspaceState = {
      ...(project.workspaceState || {}),
      terminalSessions: store.snapshot(),
      terminalCwd: store.active()?.cwd || ""
    };
    if (state.project?.id === project.id) scheduleWorkspaceStateSave();
    else Promise.resolve(projectStore?.saveWorkspaceState(project.id, project.workspaceState)).catch((error) => {
      setStatus(`Could not save terminal output: ${error.message || error}`, "error");
    });
  }

  function render() {
    if (!state.project) return;
    const store = currentSessions();
    const active = store.active();
    const tabList = $("#terminal-session-tabs");
    tabList.replaceChildren();
    for (const session of store.sessions) {
      const tab = documentObject.createElement("button");
      tab.type = "button";
      tab.className = "terminal-session-tab";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(session.id === active.id));
      tab.dataset.action = "terminal-select-session";
      tab.dataset.sessionId = session.id;
      tab.textContent = session.name;
      tabList.append(tab);
    }
    const filter = $("#terminal-search").value.trim().toLocaleLowerCase();
    const history = $("#terminal-history");
    history.replaceChildren();
    for (const item of active.log) {
      if (filter && !item.text.toLocaleLowerCase().includes(filter)) continue;
      const line = documentObject.createElement("div");
      line.className = `terminal-line ${item.type}`;
      line.textContent = item.text;
      history.append(line);
    }
    if (filter && !history.childElementCount) {
      const empty = documentObject.createElement("div");
      empty.className = "terminal-line info";
      empty.textContent = "No matching terminal output.";
      history.append(empty);
    }
    $("#terminal-prompt").textContent = `/${active.cwd} $`;
    history.scrollTop = history.scrollHeight;
  }

  function renderAndPersist() { render(); persist(); }

  return {
    render,
    beginExecution(path, runId) {
      const project = state.project;
      if (!project) return null;
      const store = currentSessions();
      const sessionId = store.activeId;
      store.addCommand(`run ${path}`, sessionId);
      store.append({ text: `Process ${runId} started for ${path}.`, type: "info" }, sessionId);
      persistStore(project, store);
      if (projectId === state.project?.id) render();
      const append = (text, type = "output") => {
        if (!store.getSession(sessionId)) return false;
        const safeType = ["error", "info", "success"].includes(type) ? type : "output";
        store.append({ text: String(text), type: safeType }, sessionId);
        persistStore(project, store);
        if (projectId === state.project?.id && store.activeId === sessionId) render();
        return true;
      };
      return {
        sessionId,
        append,
        finish(exitCode, elapsed) {
          append(`Process exited with code ${exitCode} · ${elapsed} ms.`, exitCode === 0 ? "success" : "error");
        }
      };
    },
    open() { if (state.project) render(); $("#terminal-input").focus(); },
    submit() {
      const input = $("#terminal-input");
      const command = input.value.trim();
      if (!command) return;
      input.value = "";
      const store = currentSessions();
      const shell = currentShell();
      store.addCommand(command);
      const result = shell.execute(command, state.fileSystem, { confirmDelete });
      if (shell.cwd && state.fileSystem?.get(shell.cwd)?.kind !== "folder") { shell.cwd = ""; result.cwd = ""; }
      if (result.clear) store.clear();
      store.appendMany(result.output);
      store.setCwd(result.cwd);
      renderAndPersist();
      if (result.changed) {
        syncProjectEntries();
        renderWorkspace();
        setDirty(true);
        scheduleSave();
      }
      if (result.runPath) {
        openFile(result.runPath);
        showOutputTab();
        runActiveFile();
      } else input.focus();
    },
    newSession() {
      const session = currentSessions().create();
      if (!session) { setStatus("This workspace already has the maximum of 8 terminal sessions.", "error"); return; }
      shells.set(session.id, new VirtualShell());
      $("#terminal-search").value = "";
      renderAndPersist();
      $("#terminal-input").focus();
    },
    closeSession() {
      const store = currentSessions();
      const id = store.activeId;
      store.close(id);
      shells.delete(id);
      $("#terminal-search").value = "";
      renderAndPersist();
      $("#terminal-input").focus();
    },
    selectSession(event) {
      const id = event.target.closest("[data-session-id]")?.dataset.sessionId;
      if (!id || !currentSessions().select(id)) return;
      $("#terminal-search").value = "";
      renderAndPersist();
      $("#terminal-input").focus();
    },
    search() { render(); },
    historyMove(direction) { return currentSessions().historyMove(direction); },
    async copyOutput() {
      try {
        await navigatorObject.clipboard.writeText(formatTerminalTranscript(currentSessions().active()));
        setStatus("Terminal output copied.", "success");
      } catch (error) { setStatus(`Could not copy terminal output: ${error.message || error}`, "error"); }
    },
    exportOutput() {
      const active = currentSessions().active();
      const filename = `${active.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "terminal"}.txt`;
      downloadBlob(new BlobConstructor([`${formatTerminalTranscript(active)}\n`], { type: "text/plain;charset=utf-8" }), filename);
    },
    clearSession() { currentSessions().clear(); renderAndPersist(); },
    snapshot() { return state.project ? currentSessions().snapshot() : null; }
  };
}

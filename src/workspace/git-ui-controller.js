export function createGitUiController({
  $, state, documentObject = document, windowObject = window,
  getRepository,
  getWorkspaceEntries, syncProjectEntries, setFileSystem, findEntry, firstFile,
  createEditor, renderAll, setDirty, scheduleSave, appendConsole
}) {
  let repository = null;
  let repositoryProjectId = null;

  async function activeRepository() {
    if (!state.project) throw new Error("Open a workspace before using Git.");
    if (!repository || repositoryProjectId !== state.project.id) {
      if (getRepository) repository = await getRepository(state.project.id);
      else {
        const { getBrowserGitRepository } = await import("./local-git.js");
        repository = await getBrowserGitRepository(state.project.id);
      }
      repositoryProjectId = state.project.id;
    }
    return repository;
  }

  function showMessage(message, tone = "") {
    const output = $("#git-output");
    output.textContent = message;
    output.classList.toggle("error", tone === "error");
  }

  async function renderStatus() {
    try {
      const current = await activeRepository();
      const initialized = await current.isInitialized();
      $("#git-init").hidden = initialized;
      $("#git-controls").hidden = !initialized;
      if (!initialized) { showMessage("Initialize a browser-local repository for this project."); return; }
      const [status, branches, history] = await Promise.all([
        current.status(getWorkspaceEntries()), current.branches(), current.log(8)
      ]);
      const remotes = await current.remotes();
      const remoteSelect = $("#git-remote-select");
      const selectedRemote = remoteSelect.value;
      remoteSelect.replaceChildren();
      for (const [index, remote] of remotes.entries()) {
        const option = documentObject.createElement("option");
        option.value = remote.name;
        option.textContent = `${remote.name} · ${remote.url}`;
        option.selected = remote.name === selectedRemote || (!selectedRemote && index === 0);
        remoteSelect.append(option);
      }
      $("#git-branch-label").textContent = `Branch: ${branches.current || "detached HEAD"}`;
      const branchSelect = $("#git-branch-select");
      branchSelect.replaceChildren();
      for (const name of branches.names) {
        const option = documentObject.createElement("option"); option.value = name; option.textContent = name;
        option.selected = name === branches.current; branchSelect.append(option);
      }
      const list = $("#git-status");
      list.replaceChildren();
      if (!status.length) {
        const empty = documentObject.createElement("p"); empty.className = "git-empty"; empty.textContent = "Working tree clean."; list.append(empty);
      }
      for (const row of status) {
        const item = documentObject.createElement("div"); item.className = "git-file-row";
        const name = documentObject.createElement("span"); name.className = "git-file-name"; name.textContent = row.path; name.title = row.path;
        item.append(name);
        if (row.worktree !== row.stage) item.append(makeGitButton("Stage", "git-stage", row.path));
        if (row.stage !== row.head && row.stage !== 0) item.append(makeGitButton("Unstage", "git-unstage", row.path));
        item.append(makeGitButton("Diff", "git-show-diff", row.path));
        item.append(makeGitButton("Discard", "git-discard", row.path));
        list.append(item);
      }
      const historyList = $("#git-history");
      historyList.replaceChildren();
      for (const item of history) {
        const row = documentObject.createElement("li");
        row.textContent = `${item.oid.slice(0, 7)} ${item.commit.message.trim()} · ${item.commit.author.name}`;
        historyList.append(row);
      }
      showMessage(`${status.length} changed file(s) · local Git data stays in this browser.`);
    } catch (error) {
      showMessage(error.message || String(error), "error");
    }
  }

  function makeGitButton(label, action, path) {
    const button = documentObject.createElement("button");
    button.type = "button"; button.className = "git-small-button"; button.dataset.action = action;
    button.dataset.gitPath = path; button.textContent = label; button.title = `${label} ${path}`;
    return button;
  }

  async function reloadWorkspace(current) {
    const previousPath = state.currentPath;
    setFileSystem(await current.readWorkspace());
    syncProjectEntries();
    state.currentPath = findEntry(previousPath)?.kind === "file" ? previousPath : firstFile()?.path || null;
    state.openFiles = state.openFiles.filter((path) => findEntry(path)?.kind === "file");
    if (state.currentPath && !state.openFiles.includes(state.currentPath)) state.openFiles.push(state.currentPath);
    createEditor(findEntry(state.currentPath));
    renderAll();
    setDirty(true);
    scheduleSave();
  }

  function readCredentials() {
    const username = $("#git-remote-username").value.trim();
    const password = $("#git-remote-password").value;
    return username || password ? { username, password } : null;
  }

  async function runAction(action, path = "") {
    const remoteOperation = ["git-clone", "git-check-remote", "git-fetch", "git-pull", "git-push"].includes(action);
    try {
      const current = await activeRepository();
      current.onProgress = ({ operation, phase, loaded, total }) => {
        const progress = total ? ` ${loaded || 0}/${total}` : "";
        showMessage(`${operation}: ${phase || "working"}${progress}…`);
      };
      if (action === "git-init") {
        await current.initialize(getWorkspaceEntries());
        showMessage("Local repository initialized.");
      } else if (action === "git-clone") {
        await current.cloneRemote({
          url: $("#git-remote-url").value,
          name: $("#git-remote-name").value || "origin",
          corsProxy: $("#git-cors-proxy").value,
          credentials: readCredentials()
        });
        await reloadWorkspace(current);
        const branch = (await current.branches()).current;
        showMessage(`Cloned remote branch ${branch || "detached HEAD"} into this local workspace.`);
      } else if (action === "git-add-remote") {
        const remote = await current.configureRemote($("#git-remote-name").value || "origin", $("#git-remote-url").value, $("#git-cors-proxy").value);
        showMessage(`Remote ${remote.name} configured as ${remote.url}. Credentials are not stored.`);
      } else if (action === "git-remove-remote") {
        const name = $("#git-remote-select").value;
        if (!name || !windowObject.confirm(`Remove remote ${name}? Local commits and branches will stay in this browser.`)) return;
        await current.removeRemote(name);
        showMessage(`Removed remote ${name}.`);
      } else if (action === "git-check-remote") {
        const info = await current.remoteInfo($("#git-remote-select").value, readCredentials());
        showMessage(`Connected · ${info.capabilities?.join(", ") || "Git HTTP"} · ${Object.keys(info.refs || {}).length} advertised refs.`);
      } else if (action === "git-fetch") {
        const result = await current.fetchRemote($("#git-remote-select").value, readCredentials());
        showMessage(`Fetched ${result.ref || "remote refs"}. Pull to apply a fast-forward update.`);
      } else if (action === "git-pull") {
        await current.status(getWorkspaceEntries());
        const result = await current.pullRemote($("#git-remote-select").value, { name: $("#git-author-name").value, email: $("#git-author-email").value }, readCredentials());
        await reloadWorkspace(current);
        showMessage(`Pull completed${result?.alreadyUpToDate ? " · already up to date" : ""}.`);
      } else if (action === "git-push") {
        await current.status(getWorkspaceEntries());
        const result = await current.pushRemote($("#git-remote-select").value, readCredentials());
        showMessage(`Pushed ${result?.ref || "current branch"} to ${$("#git-remote-select").value}.`);
      } else if (action === "git-stage") {
        await current.status(getWorkspaceEntries()); await current.stage(path);
      } else if (action === "git-unstage") {
        await current.unstage(path);
      } else if (action === "git-commit") {
        const oid = await current.commit($("#git-commit-message").value, { name: $("#git-author-name").value, email: $("#git-author-email").value });
        $("#git-commit-message").value = "";
        showMessage(`Created commit ${oid.slice(0, 7)}.`);
      } else if (action === "git-new-branch") {
        const name = windowObject.prompt("New branch name");
        if (name === null) return;
        await current.createBranch(name);
        await current.checkout(name);
      } else if (action === "git-checkout") {
        const name = $("#git-branch-select").value;
        if (name && name !== (await current.branches()).current) {
          if (!windowObject.confirm(`Switch to ${name}? Git will keep its normal safeguards for uncommitted changes.`)) return;
          await current.checkout(name);
          await reloadWorkspace(current);
        }
      } else if (action === "git-show-diff") {
        const result = await current.diff(path); const output = $("#git-diff"); output.hidden = false;
        output.textContent = result.binary ? `${path}\nBinary file · ${result.beforeBytes} bytes → ${result.afterBytes} bytes` :
          [`--- HEAD/${path}`, `+++ WORKTREE/${path}`, ...result.lines.map((line) => `${line.type === "addition" ? "+" : line.type === "deletion" ? "-" : " "}${line.text}`)].join("\n");
      } else if (action === "git-discard") {
        if (!windowObject.confirm(`Discard changes to ${path}? This restores the committed version and cannot be undone.`)) return;
        const restored = await current.discard(path);
        if (restored.deleted) state.fileSystem.delete(path);
        else state.fileSystem.updateFile(path, restored.content);
        syncProjectEntries();
        if (state.currentPath === path) {
          if (restored.deleted) { state.currentPath = firstFile()?.path || null; if (state.currentPath && !state.openFiles.includes(state.currentPath)) state.openFiles.push(state.currentPath); }
          createEditor(findEntry(state.currentPath));
        }
        renderAll(); setDirty(true); scheduleSave();
      }
      await renderStatus();
    } catch (error) {
      showMessage(error.message || String(error), "error");
      appendConsole(`Git: ${error.message || error}`, "error");
    } finally {
      if (remoteOperation) $("#git-remote-password").value = "";
    }
  }

  return { renderStatus, runAction };
}

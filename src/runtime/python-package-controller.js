export function createPythonPackageController({ $, documentObject = document, state, projectStore, runtime, runtimeVersion, captureWorkspaceState, setRuntimeLabel }) {
  let packageAbortController = null;
  let packageIndex = null;

  function currentPackages() {
    const packages = state.project?.workspaceState?.pythonPackages;
    return Array.isArray(packages) ? packages.filter((item) => item && typeof item.name === "string" && ["pyodide", "micropip"].includes(item.source)) : [];
  }

  function render() {
    const list = $("#python-package-list");
    if (!list) return;
    list.replaceChildren();
    const packages = currentPackages();
    if (!packages.length) {
      const empty = documentObject.createElement("span");
      empty.className = "git-empty";
      empty.textContent = "No Python packages pinned for this workspace.";
      list.append(empty);
      return;
    }
    for (const requirement of packages) {
      const chip = documentObject.createElement("div");
      chip.className = "python-package-chip";
      const label = documentObject.createElement("span");
      label.textContent = `${requirement.name} · ${requirement.source}`;
      const remove = documentObject.createElement("button");
      remove.type = "button";
      remove.dataset.action = "python-remove-package";
      remove.dataset.pythonPackage = requirement.name;
      remove.setAttribute("aria-label", `Remove Python package ${requirement.name}`);
      remove.disabled = runtime.active;
      remove.textContent = "Remove";
      chip.append(label, remove);
      list.append(chip);
    }
  }

  async function persistPackages(packages) {
    if (!state.project) throw new Error("Open a workspace before managing Python packages.");
    const previous = state.project.workspaceState || {};
    state.project.workspaceState = { ...previous, pythonPackages: packages.map((item) => ({ ...item })) };
    captureWorkspaceState();
    try { await projectStore.saveWorkspaceState(state.project.id, state.project.workspaceState); }
    catch (error) {
      state.project.workspaceState = previous;
      throw new Error(`Could not save this Python package requirement. ${error.message || error}`, { cause: error });
    }
  }

  async function browse() {
    const output = $("#python-package-output");
    const button = $("[data-action=\"python-list-packages\"]");
    button.disabled = true;
    output.textContent = "Reading the pinned Pyodide package list…";
    try {
      packageIndex = await runtime.listPackages({ onLoading: (message) => { output.textContent = message; } });
      const options = $("#python-package-options");
      options.replaceChildren(...packageIndex.map((name) => {
        const option = documentObject.createElement("option");
        option.value = name;
        return option;
      }));
      output.textContent = `Found ${packageIndex.length} packages in the pinned Pyodide ${runtimeVersion} index. Select the Pyodide source and type a package name to install it.`;
      output.classList.remove("error");
    } catch (error) {
      output.textContent = error.message || String(error);
      output.classList.add("error");
    } finally {
      button.disabled = false;
    }
  }

  async function add() {
    const output = $("#python-package-output");
    const addButton = $("[data-action=\"python-add-package\"]");
    const listButton = $("[data-action=\"python-list-packages\"]");
    const name = $("#python-package-name").value.trim();
    const source = $("#python-package-source").value;
    const pyodideName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;
    const micropipName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}(?:==[a-zA-Z0-9][a-zA-Z0-9.*+-]{0,40})?$/;
    if (!state.project) { output.textContent = "Open a workspace before installing Python packages."; output.classList.add("error"); return; }
    if ((source === "pyodide" && !pyodideName.test(name)) || (source === "micropip" && !micropipName.test(name))) {
      output.textContent = source === "pyodide" ? "Enter a Pyodide package name without a version." : "Enter a compatible package name, optionally pinned as name==version.";
      output.classList.add("error");
      return;
    }
    if (currentPackages().some((item) => item.name.toLowerCase() === name.toLowerCase() && item.source === source)) {
      output.textContent = `${name} is already pinned for this workspace.`;
      output.classList.remove("error");
      return;
    }

    const requirement = { name, source };
    const cancelButton = $("#python-package-cancel");
    const controller = new AbortController();
    packageAbortController = controller;
    addButton.disabled = listButton.disabled = true;
    cancelButton.hidden = false;
    output.classList.remove("error");
    try {
      if (source === "pyodide") {
        packageIndex ||= await runtime.listPackages({ signal: controller.signal, onLoading: (message) => { output.textContent = message; } });
        if (!packageIndex.includes(name)) throw new Error(`${name} is not in the pinned Pyodide ${runtimeVersion} package index. Browse supported package names or choose micropip for a compatible pure Python wheel.`);
      }
      await runtime.installPackages([requirement], {
        signal: controller.signal,
        timeoutMs: 120_000,
        onLoading: (message) => { output.textContent = message; setRuntimeLabel("Installing Python package…"); }
      });
      try { await persistPackages([...currentPackages(), requirement]); }
      catch (error) {
        runtime.reset();
        throw error;
      }
      $("#python-package-name").value = "";
      render();
      output.textContent = `Installed and pinned ${name}. A fresh Python worker will restore it before the next run.`;
      setRuntimeLabel("Python package ready");
    } catch (error) {
      const canceled = error?.name === "AbortError";
      output.textContent = canceled ? "Python package installation canceled; its requirement was not saved." : `${error.message || error} Pyodide extensions are version-specific; micropip only supports compatible Python/WASM wheels.`;
      output.classList.toggle("error", !canceled);
      setRuntimeLabel(canceled ? "Package install canceled" : "Python package install failed");
    } finally {
      if (packageAbortController === controller) packageAbortController = null;
      cancelButton.hidden = true;
      addButton.disabled = listButton.disabled = false;
      render();
    }
  }

  function cancel() { packageAbortController?.abort(); }

  async function remove(event) {
    if (runtime.active) {
      $("#python-package-output").textContent = "Stop Python execution or package installation before removing a requirement.";
      $("#python-package-output").classList.add("error");
      return;
    }
    const name = event.target.closest("[data-python-package]")?.dataset.pythonPackage;
    if (!name) return;
    try {
      await persistPackages(currentPackages().filter((item) => item.name !== name));
      runtime.reset();
      render();
      $("#python-package-output").textContent = `Removed ${name}; the next Python run starts a clean worker and restores remaining requirements.`;
      $("#python-package-output").classList.remove("error");
    } catch (error) {
      $("#python-package-output").textContent = error.message || String(error);
      $("#python-package-output").classList.add("error");
    }
  }

  return { currentPackages, render, browse, add, cancel, remove };
}

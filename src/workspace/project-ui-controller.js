/** Owns project chooser, project-list, and template-creation UI flows. */
export function createProjectUiController({
  $, documentObject = document, state, projectLifecycle, createProject, saveWorkspace,
  projectStore, activateProject, attachFileSystem, restoreWorkspaceState, setProjectBaseline, firstFile,
  isFile, projectTemplateDescriptions = {}, createProjectTemplate, loadTemplates, renderProjectMeta,
  showModal, setStatus, appendConsole,
  promptName = (message, value) => globalThis.prompt(message, value),
  confirmDelete = (message) => globalThis.confirm(message),
  alertUser = (message) => globalThis.alert(message)
}) {
  function projectDate(project) {
    return new Date(project.updatedAt || Date.now()).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
  }

  async function renderProjectList() {
    const list = $("#project-list");
    if (!list) return;
    list.replaceChildren();
    const projects = (await projectLifecycle.list()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (!projects.length) {
      const empty = documentObject.createElement("div");
      empty.className = "project-list-empty";
      empty.textContent = "No saved projects yet.";
      list.append(empty);
      return;
    }
    for (const project of projects) {
      const row = documentObject.createElement("article");
      row.className = `project-item ${project.id === state.project?.id ? "current" : ""}`;
      const icon = documentObject.createElement("span");
      icon.className = "project-item-icon";
      icon.textContent = "▱";
      const copy = documentObject.createElement("div");
      copy.className = "project-item-copy";
      const name = documentObject.createElement("div");
      name.className = "project-item-name";
      const nameText = documentObject.createElement("span");
      nameText.textContent = project.name || "untitled-project";
      name.append(nameText);
      if (project.id === state.project?.id) {
        const badge = documentObject.createElement("span");
        badge.className = "project-current-badge";
        badge.textContent = "active";
        name.append(badge);
      }
      const meta = documentObject.createElement("div");
      meta.className = "project-item-meta";
      meta.textContent = `${(project.entries || []).filter(isFile).length} files · ${projectDate(project)}`;
      copy.append(name, meta);
      const actions = documentObject.createElement("div");
      actions.className = "project-item-actions";
      const open = button(documentObject, project.id === state.project?.id ? "Active" : "Open", () => switchProject(project.id));
      open.disabled = project.id === state.project?.id;
      const rename = button(documentObject, "Rename", () => renameProject(project.id));
      const remove = button(documentObject, "Delete", () => deleteSavedProject(project.id));
      remove.className = "delete";
      actions.append(open, rename, remove);
      row.append(icon, copy, actions);
      list.append(row);
    }
  }

  async function switchProject(id) {
    if (id === state.project?.id) return;
    try {
      const target = await projectLifecycle.switchTo(id, () => state.project ? saveWorkspace(true) : true);
      if (target) await activateProject(target, `Opened ${target.name}.`, { saveCurrent: false, persist: false });
    } catch (error) {
      setStatus("Could not switch projects", "error");
      appendConsole(`Could not switch projects: ${error.message || error}`, "error");
    }
  }

  async function renameProject(id) {
    const target = await projectLifecycle.get(id);
    if (!target) return;
    const next = promptName("Project name", target.name);
    if (!next?.trim() || next.trim() === target.name) return;
    try {
      const renamed = await projectLifecycle.rename(id, next);
      if (!renamed) return;
      if (renamed.id === state.project?.id) {
        state.project.name = renamed.name;
        state.project.updatedAt = renamed.updatedAt;
        renderProjectMeta();
      }
      await renderProjectList();
      setStatus("Project renamed", "success");
    } catch (error) {
      setStatus("Could not rename project", "error");
      appendConsole(`Could not rename project: ${error.message || error}`, "error");
    }
  }

  async function deleteSavedProject(id) {
    if (id === state.project?.id) {
      alertUser("Open another project before deleting the active one.");
      return;
    }
    const target = (await projectLifecycle.list()).find((project) => project.id === id);
    if (!target || !confirmDelete(`Delete ${target.name}?`)) return;
    await projectLifecycle.remove(id);
    await renderProjectList();
    setStatus("Project deleted", "success");
  }

  async function loadWorkspace() {
    state.project = await projectLifecycle.load(() => createProject());
    const savedWorkspaceState = await projectStore.loadWorkspaceState(state.project.id);
    if (savedWorkspaceState) state.project.workspaceState = { ...(state.project.workspaceState || {}), ...savedWorkspaceState };
    attachFileSystem(state.project);
    restoreWorkspaceState(state.project);
    setProjectBaseline();
    if (!state.currentPath) state.currentPath = firstFile()?.path || null;
    if (!state.openFiles.length && state.currentPath) state.openFiles = [state.currentPath];
  }

  async function newProject() {
    $("#new-project-name").value = "untitled-project";
    $("#project-template").value = "html";
    await updateTemplateDescription();
    showModal("new-project-modal");
    $("#new-project-name").select();
  }

  async function updateTemplateDescription() {
    if (loadTemplates) {
      const templates = await loadTemplates();
      projectTemplateDescriptions = templates.projectTemplateDescriptions;
      createProjectTemplate = templates.createProjectTemplate;
    }
    const template = $("#project-template").value;
    $("#project-template-description").textContent = projectTemplateDescriptions[template] || "Choose a supported starter project.";
  }

  async function createProjectFromTemplate() {
    const name = $("#new-project-name").value.trim();
    if (!name) { $("#new-project-name").focus(); setStatus("Enter a project name", "error"); return; }
    const template = $("#project-template").value;
    try {
      if (loadTemplates && !createProjectTemplate) {
        const templates = await loadTemplates();
        projectTemplateDescriptions = templates.projectTemplateDescriptions;
        createProjectTemplate = templates.createProjectTemplate;
      }
      const entries = createProjectTemplate(name, template);
      await activateProject(createProject(name, entries), `Created ${name} · ${template} template.`);
    } catch (error) {
      setStatus("Could not create project", "error");
      appendConsole(`Could not create project: ${error.message || error}`, "error");
    }
  }

  return { renderProjectList, switchProject, renameProject, deleteSavedProject, loadWorkspace, newProject, updateTemplateDescription, createProjectFromTemplate };
}

function button(documentObject, text, action) {
  const element = documentObject.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.addEventListener("click", action);
  return element;
}

const LIMITS = {
  sidebar: { min: 180, max: 420, property: "--sidebar" },
  right: { min: 240, max: 620, property: "--right" },
  console: { min: 120, max: 520, property: "--console-height" }
};

function pixelValue(value, fallback) {
  const parsed = Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function createPanelLayoutController({ workspace, mainColumn, state, windowObject = globalThis.window, scheduleWorkspaceStateSave = () => {}, onLayout = () => {} }) {
  let restoredProjectId = null;
  let pointerDrag = null;

  function bounds(name) {
    const limit = LIMITS[name];
    if (!limit) throw new Error(`Unknown resizable panel: ${name}`);
    let maximum = limit.max;
    if (name === "sidebar" || name === "right") {
      const workspaceWidth = workspace.getBoundingClientRect().width;
      if (workspaceWidth) {
        const activity = pixelValue(windowObject.getComputedStyle(workspace).getPropertyValue("--activity"), 52);
        const sidebar = pixelValue(windowObject.getComputedStyle(workspace).getPropertyValue("--sidebar"), 255);
        const right = pixelValue(windowObject.getComputedStyle(workspace).getPropertyValue("--right"), 345);
        const rightPanel = workspace.querySelector(".right-panel");
        const rightVisible = rightPanel && !rightPanel.classList.contains("is-hidden") && windowObject.getComputedStyle(rightPanel).display !== "none";
        const sidebarHandleVisible = windowObject.getComputedStyle(workspace.querySelector('[data-resize="sidebar"]')).display !== "none";
        const rightHandleVisible = rightVisible && windowObject.getComputedStyle(workspace.querySelector('[data-resize="right"]')).display !== "none";
        const reserved = 420 + activity + (sidebarHandleVisible ? 12 : 0) + (rightHandleVisible ? 6 : 0);
        const otherPanel = name === "sidebar" ? (rightVisible ? right : 0) : sidebar;
        maximum = Math.max(limit.min, Math.min(maximum, workspaceWidth - reserved - otherPanel));
      }
    } else if (mainColumn.clientHeight) {
      maximum = Math.max(limit.min, Math.min(maximum, Math.floor(mainColumn.clientHeight * 0.55)));
    }
    return { min: limit.min, max: maximum };
  }

  function current(name) {
    const { property } = LIMITS[name];
    const target = name === "console" ? mainColumn : workspace;
    const inline = target.style.getPropertyValue(property) || windowObject.getComputedStyle(target).getPropertyValue(property);
    const base = name === "sidebar" ? 255 : name === "right" ? 345 : 232;
    return pixelValue(inline, base);
  }

  function apply(name, requested) {
    const { min, max } = bounds(name);
    const value = Math.round(Math.max(min, Math.min(max, Number(requested) || min)));
    const { property } = LIMITS[name];
    (name === "console" ? mainColumn : workspace).style.setProperty(property, `${value}px`);
    const handle = workspace.querySelector(`[data-resize="${name}"]`);
    if (handle) {
      handle.setAttribute("aria-valuemin", String(min));
      handle.setAttribute("aria-valuemax", String(max));
      handle.setAttribute("aria-valuenow", String(value));
    }
    windowObject.requestAnimationFrame?.(() => onLayout(name, value));
    return value;
  }

  function snapshot() {
    return { sidebar: current("sidebar"), right: current("right"), console: current("console") };
  }

  function exportPreferences() {
    return {
      ...snapshot(),
      sidebarCollapsed: workspace.querySelector(".sidebar")?.classList.contains("is-hidden") || false,
      rightCollapsed: workspace.querySelector(".right-panel")?.classList.contains("is-hidden") || false
    };
  }

  function importPreferences(preferences) {
    if (!preferences || typeof preferences !== "object") throw new Error("Workspace layout preferences are invalid.");
    const sizes = { sidebar: preferences.sidebar, right: preferences.right, console: preferences.console };
    for (const [name, value] of Object.entries(sizes)) {
      if (!Number.isInteger(value)) throw new Error(`Workspace ${name} panel size must be an integer.`);
    }
    state.project.workspaceState = {
      ...(state.project.workspaceState || {}),
      panelSizes: sizes,
      panelVisibility: {
        sidebarCollapsed: preferences.sidebarCollapsed === true,
        rightCollapsed: preferences.rightCollapsed === true
      }
    };
    restoredProjectId = state.project.id;
    for (const [name, value] of Object.entries(sizes)) apply(name, value);
    workspace.querySelector(".sidebar")?.classList.toggle("is-hidden", preferences.sidebarCollapsed === true);
    workspace.querySelector(".right-panel")?.classList.toggle("is-hidden", preferences.rightCollapsed === true);
    persist();
    return exportPreferences();
  }

  function persist() {
    if (!state.project) return;
    const previous = state.project.workspaceState || {};
    state.project.workspaceState = {
      ...previous,
      panelSizes: snapshot(),
      panelVisibility: {
        sidebarCollapsed: workspace.querySelector(".sidebar")?.classList.contains("is-hidden") || false,
        rightCollapsed: workspace.querySelector(".right-panel")?.classList.contains("is-hidden") || false
      }
    };
    scheduleWorkspaceStateSave();
  }

  function restoreForProject() {
    const id = state.project?.id;
    if (!id || id === restoredProjectId) return;
    restoredProjectId = id;
    const saved = state.project.workspaceState || {};
    const sizes = saved.panelSizes || {};
    for (const name of Object.keys(LIMITS)) if (Number.isFinite(sizes[name])) apply(name, sizes[name]);
    const visibility = saved.panelVisibility || {};
    workspace.querySelector(".sidebar")?.classList.toggle("is-hidden", Boolean(visibility.sidebarCollapsed));
    workspace.querySelector(".right-panel")?.classList.toggle("is-hidden", Boolean(visibility.rightCollapsed));
  }

  function resetLayout() {
    workspace.style.removeProperty("--sidebar");
    workspace.style.removeProperty("--right");
    mainColumn.style.removeProperty("--console-height");
    workspace.querySelector(".sidebar")?.classList.remove("is-hidden");
    workspace.querySelector(".right-panel")?.classList.remove("is-hidden");
    persist();
  }

  function valueAt(name, event) {
    const workspaceRect = workspace.getBoundingClientRect();
    const mainRect = mainColumn.getBoundingClientRect();
    if (name === "sidebar") {
      const activity = pixelValue(windowObject.getComputedStyle(workspace).getPropertyValue("--activity"), 52);
      return event.clientX - workspaceRect.left - activity;
    }
    if (name === "right") return workspaceRect.right - event.clientX;
    return mainRect.bottom - event.clientY;
  }

  function onPointerDown(event) {
    if (event.button !== 0) return;
    const name = event.currentTarget.dataset.resize;
    pointerDrag = { name, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function onPointerMove(event) {
    if (!pointerDrag || (pointerDrag.pointerId != null && event.pointerId !== pointerDrag.pointerId)) return;
    apply(pointerDrag.name, valueAt(pointerDrag.name, event));
  }

  function onPointerUp() {
    if (!pointerDrag) return;
    pointerDrag = null;
    persist();
  }

  function onWindowResize() {
    mainColumn.scrollLeft = 0;
    onLayout("viewport");
  }

  function onKeydown(event) {
    const name = event.currentTarget.dataset.resize;
    const increment = event.altKey ? 40 : 10;
    const key = event.key;
    if (key === "Home" || key === "End") {
      event.preventDefault();
      const { min, max } = bounds(name);
      apply(name, key === "Home" ? min : max);
      persist();
      return;
    }
    const direction = name === "console"
      ? key === "ArrowUp" ? 1 : key === "ArrowDown" ? -1 : 0
      : name === "right"
        ? key === "ArrowLeft" ? 1 : key === "ArrowRight" ? -1 : 0
        : key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    apply(name, current(name) + direction * increment);
    persist();
  }

  for (const handle of workspace.querySelectorAll("[data-resize]")) {
    handle.tabIndex = 0;
    handle.addEventListener("pointerdown", onPointerDown);
    handle.addEventListener("keydown", onKeydown);
  }
  windowObject.addEventListener("pointermove", onPointerMove);
  windowObject.addEventListener("pointerup", onPointerUp);
  windowObject.addEventListener("pointercancel", onPointerUp);
  windowObject.addEventListener("resize", onWindowResize);

  return {
    apply,
    bounds,
    snapshot,
    exportPreferences,
    importPreferences,
    persist,
    restoreForProject,
    resetLayout,
    dispose() {
      windowObject.removeEventListener("pointermove", onPointerMove);
      windowObject.removeEventListener("pointerup", onPointerUp);
      windowObject.removeEventListener("pointercancel", onPointerUp);
      windowObject.removeEventListener("resize", onWindowResize);
    }
  };
}

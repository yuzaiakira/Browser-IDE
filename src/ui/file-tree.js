function treeFromEntries(entries) {
  const root = { name: "", path: "", kind: "folder", children: new Map() };
  for (const entry of entries) {
    const parts = entry.path.split("/").filter(Boolean);
    let node = root;
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join("/");
      if (!node.children.has(part)) node.children.set(part, { name: part, path, kind: index === parts.length - 1 ? entry.kind : "folder", children: new Map(), content: entry.content });
      node = node.children.get(part);
      if (index === parts.length - 1) { node.kind = entry.kind; node.content = entry.content; }
    });
  }
  return root;
}

function sortNodes(a, b) {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function renderFileTree({
  container,
  entries,
  expandedPaths,
  currentPath,
  clipboard,
  iconForPath,
  onOpen,
  onToggle,
  onFocus,
  onRename,
  onContextMenu,
  onMove,
  isDragging,
  onDragStart,
  onDragEnd
}) {
  container.replaceChildren();
  const root = treeFromEntries(entries);
  [...root.children.values()].sort(sortNodes).forEach((node) => container.append(renderNode(node)));

  function renderNode(node) {
    const wrapper = document.createElement("div");
    wrapper.className = "tree-node";
    wrapper.dataset.path = node.path;
    wrapper.dataset.kind = node.kind;
    const row = document.createElement("div");
    const isCut = clipboard?.mode === "cut" && (clipboard.path === node.path || clipboard.path.startsWith(`${node.path}/`));
    row.className = `tree-row ${node.kind === "folder" ? "folder" : "file"} ${node.path === currentPath ? "active" : ""} ${isCut ? "cut" : ""}`;
    row.setAttribute("role", "treeitem");
    row.setAttribute("tabindex", "0");
    row.dataset.path = node.path;
    row.dataset.kind = node.kind;
    row.title = node.path;
    if (node.kind === "folder") row.setAttribute("aria-expanded", String(expandedPaths.has(node.path)));

    const chevron = document.createElement("span");
    chevron.className = "tree-chevron";
    chevron.textContent = node.kind === "folder" ? (expandedPaths.has(node.path) ? "▾" : "▸") : "";
    row.append(chevron);
    if (node.kind === "folder") {
      const folderIcon = document.createElement("span");
      folderIcon.className = "tree-icon";
      folderIcon.textContent = expandedPaths.has(node.path) ? "▱" : "▰";
      row.append(folderIcon);
    } else row.append(iconForPath(node.path));
    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = node.name;
    row.append(label);
    row.addEventListener("click", () => {
      if (node.kind === "folder") onToggle(node.path);
      else onOpen(node.path);
      onFocus(node.path);
    });
    row.addEventListener("dblclick", () => node.kind === "file" && onRename(node.path));
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      onContextMenu(node.path, event.clientX, event.clientY);
    });
    row.addEventListener("keydown", (event) => {
      if (event.key === "F2") { event.preventDefault(); onRename(node.path); }
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        const bounds = row.getBoundingClientRect();
        onContextMenu(node.path, bounds.left + 12, bounds.bottom);
      }
    });
    row.draggable = true;
    row.addEventListener("dragstart", (event) => {
      onDragStart(node.path, event.dataTransfer);
    });
    row.addEventListener("dragend", () => onDragEnd());
    row.addEventListener("dragover", (event) => {
      if (node.kind !== "folder" || !isDragging()) return;
      event.preventDefault();
      row.classList.add("drop-target");
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });
    row.addEventListener("dragleave", () => row.classList.remove("drop-target"));
    row.addEventListener("drop", (event) => {
      if (node.kind !== "folder" || !isDragging()) return;
      event.preventDefault();
      event.stopPropagation();
      onMove(event.dataTransfer?.getData("text/plain"), node.path);
      row.classList.remove("drop-target");
    });

    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "tree-actions-button";
    menuButton.textContent = "⋯";
    menuButton.title = `File actions for ${node.path}`;
    menuButton.setAttribute("aria-label", `File actions for ${node.path}`);
    menuButton.addEventListener("click", (event) => {
      event.stopPropagation();
      const bounds = menuButton.getBoundingClientRect();
      onContextMenu(node.path, bounds.right, bounds.bottom);
    });
    row.append(menuButton);
    wrapper.append(row);

    if (node.kind === "folder" && expandedPaths.has(node.path)) {
      const children = document.createElement("div");
      children.className = "tree-children";
      [...node.children.values()].sort(sortNodes).forEach((child) => children.append(renderNode(child)));
      wrapper.append(children);

      wrapper.addEventListener("dragover", (event) => {
        if (!isDragging() || event.target.closest(".tree-row")) return;
        event.preventDefault();
        row.classList.add("drop-target");
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      });
      wrapper.addEventListener("dragleave", (event) => {
        if (!wrapper.contains(event.relatedTarget)) row.classList.remove("drop-target");
      });
      wrapper.addEventListener("drop", (event) => {
        if (!isDragging() || event.target.closest(".tree-row")) return;
        event.preventDefault();
        event.stopPropagation();
        onMove(event.dataTransfer?.getData("text/plain"), node.path);
        row.classList.remove("drop-target");
      });
    }
    return wrapper;
  }
}

export function normalizePath(path) {
  const parts = String(path ?? "").replaceAll("\\", "/").split("/");
  const normalized = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (normalized.length) normalized.pop();
      continue;
    }
    normalized.push(part);
  }
  return normalized.join("/");
}

export function validateWorkspacePath(value) {
  const input = String(value ?? "").replaceAll("\\", "/");
  if (!input || input.startsWith("/") || /^[a-z]:/i.test(input)) {
    throw new TypeError("Path must be relative to the workspace.");
  }

  const rawParts = input.split("/");
  if (rawParts.some((part) => part === ".." || part.includes("\0"))) {
    throw new TypeError("Path cannot contain traversal segments or null characters.");
  }
  const parts = rawParts.filter((part) => part && part !== ".");
  if (!parts.length) throw new TypeError("Path cannot be empty.");
  if (parts.length > 64) throw new TypeError("Path cannot be nested more than 64 folders deep.");
  // eslint-disable-next-line no-control-regex -- virtual paths reject ASCII controls
  if (parts.some((part) => part.length > 255 || /[\u0001-\u001f\u007f]/.test(part))) {
    throw new TypeError("Path contains a segment that is too long or contains a control character.");
  }
  if (parts.join("/").length > 1024) throw new TypeError("Path cannot be longer than 1,024 characters.");
  return parts.join("/");
}

export function fileName(path) {
  return String(path).split("/").pop() || String(path);
}

export function parentPath(path) {
  const parts = String(path).split("/");
  parts.pop();
  return parts.join("/");
}

export function extension(path) {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

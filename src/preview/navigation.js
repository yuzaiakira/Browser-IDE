import { extension, normalizePath } from "../shared/paths.js";

const HTML_EXTENSIONS = new Set(["html", "htm"]);
const PREVIEW_ORIGIN = "https://browser-ide.invalid";

/** Resolve only local workspace HTML links; external and non-page URLs stay in the frame. */
export function resolveWorkspacePage(entries, currentPath, href) {
  if (typeof href !== "string" || !href.trim()) return null;
  const reference = href.trim();
  if (reference.startsWith("#") || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(reference)) return null;
  let url;
  try { url = new URL(reference, `${PREVIEW_ORIGIN}/${currentPath || "index.html"}`); }
  catch { return null; }
  if (url.origin !== PREVIEW_ORIGIN) return null;

  let requested;
  try { requested = decodeURIComponent(url.pathname.replace(/^\//, "")); }
  catch { return null; }
  requested = normalizePath(requested);
  const candidates = [];
  if (!requested || url.pathname.endsWith("/")) candidates.push(`${requested ? `${requested}/` : ""}index.html`);
  else {
    candidates.push(requested);
    if (!extension(requested)) candidates.push(`${requested}/index.html`, `${requested}/index.htm`, `${requested}.html`, `${requested}.htm`);
  }
  if (!requested || url.pathname.endsWith("/")) candidates.push(`${requested ? `${requested}/` : ""}index.htm`);
  const pages = new Map(entries.filter((entry) => entry.kind === "file" && HTML_EXTENSIONS.has(extension(entry.path))).map((entry) => [entry.path, entry]));
  for (const candidate of candidates) {
    const path = normalizePath(candidate);
    const entry = pages.get(path);
    if (entry) return { entry, path, search: url.search, hash: url.hash };
  }
  return null;
}

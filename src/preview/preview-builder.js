import { extension, fileName, normalizePath, parentPath } from "../shared/paths.js";
import { isBinaryContent, toBase64 } from "../shared/files.js";
import { createBrowserImportMap, packageNameFromSpecifier, readWorkspacePackage } from "../workspace/browser-dependencies.js";

const isFile = (entry) => entry?.kind === "file";
const escapeAttribute = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#039;"
}[character]));

function findReference(entries, reference, basePath) {
  const raw = String(reference || "").split(/[?#]/)[0];
  if (!raw || raw.startsWith("#") || /^(?:[a-z]+:|\/\/)/i.test(raw)) return null;
  const base = raw.startsWith("/") ? raw.slice(1) : `${parentPath(basePath)}/${raw}`;
  const candidates = [normalizePath(base), normalizePath(raw), `src/${normalizePath(raw)}`].filter(Boolean);
  return candidates.map((path) => entries.find((entry) => entry.path === path && isFile(entry))).find(Boolean) || null;
}

const isExternalReference = (reference) => !reference || /^(?:#|[a-z]+:|\/\/)/i.test(reference.trim());

const ASSET_MIME_TYPES = Object.freeze({
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf"
});

function assetDataUrl(entry) {
  const ext = extension(entry.path);
  const mime = ASSET_MIME_TYPES[ext];
  if (!mime) return null;
  if (ext === "svg" && typeof entry.content === "string") return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(entry.content)}`;
  if (isBinaryContent(entry.content)) {
    const bytes = entry.content instanceof Uint8Array ? entry.content : new Uint8Array(entry.content);
    return `data:${mime};base64,${toBase64(bytes)}`;
  }
  return null;
}

function inlineCssSvgAssets(css, entries, basePath) {
  return css.replace(/url\(\s*(?:(["'])(.*?)\1|([^)]*?))\s*\)/gi, (original, _quote, quoted, unquoted) => {
    const reference = String(quoted ?? unquoted ?? "").trim();
    if (isExternalReference(reference)) return original;
    const asset = findReference(entries, reference, basePath);
    const dataUrl = asset && assetDataUrl(asset);
    return dataUrl ? `url("${dataUrl}")` : original;
  });
}

function inlineHtmlSvgAssets(html, entries, basePath) {
  return html.replace(/<(?:img|source|image|object)\b[^>]*>/gi, (tag) => tag.replace(
    /\b(src|href|data)\s*=\s*(["'])(.*?)\2/i,
    (attribute, name, quote, reference) => {
      if (isExternalReference(reference)) return attribute;
      const asset = findReference(entries, reference, basePath);
      const dataUrl = asset && assetDataUrl(asset);
      return dataUrl
        ? `${name}=${quote}${dataUrl}${quote}`
        : attribute;
    }
  ));
}

function inlineWorkspaceAssets(html, entries, basePath) {
  html = html.replace(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi, (tag, reference) => {
    if (!/\bstylesheet\b/i.test(tag)) return tag;
    const entry = findReference(entries, reference, basePath);
    if (!entry) return tag;
    const safeCss = inlineCssSvgAssets(entry.content, entries, entry.path).replace(/<\/style/gi, "<\\/style");
    return `<style data-browser-ide-source="${escapeAttribute(entry.path)}">${safeCss}</style>`;
  });
  html = html.replace(/<script\b([^>]*)\bsrc=["']([^"']+)["'][^>]*><\/script>/gi, (tag, attributes, reference) => {
    const entry = findReference(entries, reference, basePath);
    if (!entry) return tag;
    const safeScript = entry.content.replace(/<\/script/gi, "<\\/script");
    const moduleType = /\btype=["']module["']/i.test(attributes) ? " type=\"module\"" : "";
    return `<script${moduleType} data-browser-ide-source="${escapeAttribute(entry.path)}">${safeScript}</script>`;
  });
  return inlineHtmlSvgAssets(html, entries, basePath);
}

function addWorkspaceImportMap(html, entries) {
  const existing = html.match(/<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i);
  let existingImports = {};
  if (existing) {
    try { existingImports = JSON.parse(existing[1]).imports || {}; }
    catch { return html; }
  }
  const { imports } = createBrowserImportMap(entries, existingImports);
  if (!Object.keys(imports).length) return html;
  const json = JSON.stringify({ imports }).replace(/<\/script/gi, "<\\/script");
  const tag = `<script type="importmap">${json}</script>`;
  if (existing) return html.replace(existing[0], tag);
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (head) => `${head}${tag}`);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (head) => `${head}<head>${tag}</head>`);
  return `${tag}${html}`;
}

function previewPage(entries, activeEntry) {
  const activeLanguage = activeEntry ? extension(activeEntry.path) : "";
  const index = entries.find((entry) => ["index.html", "src/index.html"].includes(entry.path) && isFile(entry));
  return ["html", "htm"].includes(activeLanguage) ? activeEntry : index;
}

export function getPreviewDiagnostics(entries, activeEntry = null) {
  const page = previewPage(entries, activeEntry);
  const html = page?.content || "";
  const diagnostics = new Set();
  const cssFiles = new Map();
  const scriptFiles = new Map();
  const packageInfo = readWorkspacePackage(entries);
  if (packageInfo.error) diagnostics.add(packageInfo.error);
  diagnosticsOfPackages(entries).forEach((message) => diagnostics.add(message));
  const resourceTags = html.match(/<(?:link|script|img|source|video|audio|object|image)\b[^>]*>/gi) || [];

  for (const tag of resourceTags) {
    const isStylesheet = /<link\b/i.test(tag) && /\bstylesheet\b/i.test(tag);
    const isScript = /<script\b/i.test(tag);
    if (!isStylesheet && !isScript && !/\b(?:src|href|data)\s*=/i.test(tag)) continue;
    const attribute = isStylesheet ? "href" : isScript ? "src" : "(?:src|href|data)";
    const match = tag.match(new RegExp(`\\b${attribute}\\s*=\\s*["']([^"']+)["']`, "i"));
    if (!match || isExternalReference(match[1])) continue;
    const entry = findReference(entries, match[1], page?.path || activeEntry?.path || "index.html");
    if (!entry) {
      diagnostics.add(`Preview resource not found in this workspace: ${match[1]}`);
      continue;
    }
    if (isStylesheet) cssFiles.set(entry.path, entry);
    if (isScript) scriptFiles.set(entry.path, entry);
    if (!isStylesheet && !isScript && !assetDataUrl(entry)) {
      diagnostics.add(`Preview asset is not supported yet: ${match[1]}`);
    }
  }

  const rootCss = entries.find((entry) => ["src/styles.css", "styles.css", "style.css"].includes(entry.path) && isFile(entry));
  if (rootCss) cssFiles.set(rootCss.path, rootCss);
  if (activeEntry && ["css", "scss"].includes(extension(activeEntry.path))) cssFiles.set(activeEntry.path, activeEntry);
  for (const stylesheet of cssFiles.values()) {
    for (const match of stylesheet.content.matchAll(/url\(\s*(?:["']([^"']+)["']|([^)]*?))\s*\)/gi)) {
      const reference = String(match[1] ?? match[2] ?? "").trim();
      if (isExternalReference(reference)) continue;
      const asset = findReference(entries, reference, stylesheet.path);
      if (!asset) diagnostics.add(`CSS asset not found in this workspace: ${reference}`);
      else if (!assetDataUrl(asset)) diagnostics.add(`CSS asset is not supported yet: ${reference}`);
    }
  }

  if (activeEntry && ["js", "mjs", "jsx", "ts", "tsx"].includes(extension(activeEntry.path))) scriptFiles.set(activeEntry.path, activeEntry);
  for (const script of scriptFiles.values()) {
    if (/\bimport\s*(?:[^'";]*?\s+from\s*)?["']\.\.?\//.test(script.content)) {
      diagnostics.add("Local JavaScript module imports are not bundled in the preview yet; their imports may fail.");
      break;
    }
    const specifiers = script.content.matchAll(/\b(?:import|export)\s+(?:[^;'"`]*?\s+from\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g);
    for (const match of specifiers) {
      const specifier = match[1] || match[2];
      const packageName = packageNameFromSpecifier(specifier);
      if (packageName && !Object.hasOwn(packageInfo.dependencies, packageName)) {
        diagnostics.add(`Preview package "${packageName}" is imported but not declared in package.json.`);
      }
    }
  }
  return [...diagnostics];
}

export function buildPreviewDocument(entries, activeEntry = null) {
  const workspaceFile = (...names) => names.map((name) => entries.find((entry) => entry.path === name && isFile(entry))).find(Boolean);
  const activeLanguage = activeEntry ? extension(activeEntry.path) : "";
  const index = workspaceFile("index.html", "src/index.html");
  const page = ["html", "htm"].includes(activeLanguage) ? activeEntry : index;
  let html = page?.content || "";
  if (!html && activeEntry && ["css", "scss"].includes(activeLanguage)) {
    html = `<!doctype html><html><head><meta charset='utf-8'><title>Browser IDE preview</title><style>${inlineCssSvgAssets(activeEntry.content, entries, activeEntry.path).replace(/<\/style/gi, "<\\/style")}</style></head><body></body></html>`;
  }
  if (!html && activeEntry && ["js", "mjs", "cjs", "ts", "jsx"].includes(activeLanguage)) {
    const safeScript = activeEntry.content.replace(/<\/script/gi, "<\\/script");
    html = `<!doctype html><html><head><meta charset='utf-8'><title>Browser IDE preview</title></head><body><script type="module">${safeScript}</script></body></html>`;
  }
  if (!html) html = "<!doctype html><html><head><meta charset='utf-8'><title>Browser IDE preview</title></head><body></body></html>";
  html = inlineWorkspaceAssets(html, entries, page?.path || activeEntry?.path || "index.html");
  const cssFile = workspaceFile("src/styles.css", "styles.css", "style.css");
  const jsFile = workspaceFile("src/main.js", "main.js", "script.js");
  if (cssFile && !html.includes(`data-browser-ide-source="${cssFile.path}"`) && !html.includes(cssFile.content)) {
    const safeCss = inlineCssSvgAssets(cssFile.content, entries, cssFile.path).replace(/<\/style/gi, "<\\/style");
    html = html.replace(/<\/head>/i, `<style data-browser-ide-source="${escapeAttribute(cssFile.path)}">${safeCss}</style></head>`);
  }
  if (jsFile && !html.includes(`data-browser-ide-source="${jsFile.path}"`) && !html.includes(jsFile.content)) {
    const safeScript = jsFile.content.replace(/<\/script/gi, "<\\/script");
    html = html.replace(/<\/body>/i, `<script type="module" data-browser-ide-source="${escapeAttribute(jsFile.path)}">${safeScript}</script></body>`);
  }
  html = addWorkspaceImportMap(html, entries);
  return html;
}

function diagnosticsOfPackages(entries) {
  return createBrowserImportMap(entries).warnings;
}

export function firstWorkspaceFile(entries) {
  return entries.find(isFile) || null;
}

export function workspaceEntryName(entry) {
  return entry ? fileName(entry.path) : "";
}

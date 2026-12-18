import { extension, fileName, normalizePath, parentPath } from "../shared/paths.js";
import { isBinaryContent, toBase64 } from "../shared/files.js";
import { createBrowserImportMap, nodeBuiltinName, packageNameFromSpecifier, readWorkspacePackage } from "../workspace/browser-dependencies.js";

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
  if (typeof DOMParser !== "undefined") return inlineWorkspaceAssetsWithDom(html, entries, basePath);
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

function inlineWorkspaceAssetsWithDom(html, entries, basePath) {
  const documentObject = new DOMParser().parseFromString(html, "text/html");
  for (const link of documentObject.querySelectorAll('link[rel~="stylesheet"][href]')) {
    const entry = findReference(entries, link.getAttribute("href"), basePath);
    if (!entry || !isFile(entry)) continue;
    const style = documentObject.createElement("style");
    style.dataset.browserIdeSource = entry.path;
    style.textContent = inlineCssSvgAssets(String(entry.content || ""), entries, entry.path).replace(/<\/style/gi, "<\\/style");
    link.replaceWith(style);
  }
  for (const script of documentObject.querySelectorAll("script[src]")) {
    const entry = findReference(entries, script.getAttribute("src"), basePath);
    if (!entry || !isFile(entry)) continue;
    const type = script.getAttribute("type");
    const safeScript = String(entry.content || "").replace(/<\/script/gi, "<\\/script");
    script.removeAttribute("src");
    script.removeAttribute("integrity");
    script.dataset.browserIdeSource = entry.path;
    script.textContent = safeScript;
    if (type) script.setAttribute("type", type);
  }
  for (const element of documentObject.querySelectorAll("img[src],source[src],image[href],object[data]")) {
    for (const name of ["src", "href", "data"]) {
      const reference = element.getAttribute(name);
      if (!reference || isExternalReference(reference)) continue;
      const entry = findReference(entries, reference, basePath);
      const value = entry && assetDataUrl(entry);
      if (value) element.setAttribute(name, value);
    }
  }
  const doctype = documentObject.doctype ? `<!doctype ${documentObject.doctype.name}>` : "<!doctype html>";
  return `${doctype}${documentObject.documentElement.outerHTML}`;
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

export function findPreviewPage(entries, activeEntry) {
  const activeLanguage = activeEntry ? extension(activeEntry.path) : "";
  const index = entries.find((entry) => ["index.html", "src/index.html"].includes(entry.path) && isFile(entry));
  return ["html", "htm"].includes(activeLanguage) ? activeEntry : index;
}

export function getPreviewDiagnostics(entries, activeEntry = null, { bundled = false } = {}) {
  const page = findPreviewPage(entries, activeEntry);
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
    if (!bundled && /\bimport\s*(?:[^'";]*?\s+from\s*)?["']\.\.?\//.test(script.content)) {
      diagnostics.add("Local JavaScript module imports are not bundled in the preview yet; their imports may fail.");
      break;
    }
    const specifiers = script.content.matchAll(/\b(?:import|export)\s+(?:[^;'"`]*?\s+from\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g);
    for (const match of specifiers) {
      const specifier = match[1] || match[2];
      const builtin = nodeBuiltinName(specifier);
      if (builtin) {
        diagnostics.add(`Node.js built-in module "${builtin}" is not supported in this browser runtime.`);
        continue;
      }
      const packageName = packageNameFromSpecifier(specifier);
      if (packageName && !Object.hasOwn(packageInfo.dependencies, packageName)) {
        diagnostics.add(`Preview package "${packageName}" is imported but not declared in package.json.`);
      }
    }
  }
  return [...diagnostics];
}

export function buildPreviewDocument(entries, activeEntry = null, bundledOutput = null, bridgeNonce = "", route = null) {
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
  if (!bundledOutput?.javascript) html = addWorkspaceImportMap(html, entries);
  html = addPreviewSecurityBoundary(html, bridgeNonce, { allowRemoteModules: !bundledOutput?.javascript, route });
  if (bundledOutput?.javascript) html = injectBundledOutput(html, bundledOutput);
  return html;
}

function addPreviewSecurityBoundary(html, bridgeNonce, { allowRemoteModules = false, route = null } = {}) {
  const scriptSources = ["'unsafe-inline'", ...(allowRemoteModules ? ["https://esm.sh", "https://cdn.esm.sh"] : [])].join(" ");
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${scriptSources}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">`;
  const nonce = JSON.stringify(String(bridgeNonce || ""));
  const routeValue = JSON.stringify({ path: route?.path || "", search: route?.search || "", hash: route?.hash || "" }).replace(/</g, "\\u003c");
  const bridge = `<script>(function(){const nonce=${nonce};window.__BROWSER_IDE_ROUTE__=Object.freeze(${routeValue});const send=(type,message)=>parent.postMessage({source:"browser-ide-preview",nonce,type,message:String(message)},"*");for(const level of ["log","info","warn","error"]){const original=console[level];console[level]=(...args)=>{send(level,args.map(value=>value instanceof Error?(value.stack||value.message):String(value)).join(" "));original.apply(console,args)}}document.addEventListener("click",event=>{const anchor=event.target?.closest?.("a[href]");if(!anchor||anchor.hasAttribute("download")||(anchor.target&&anchor.target!=="_self"))return;const href=anchor.getAttribute("href");if(!href||/^(?:[a-z][a-z\\d+.-]*:|\\/\\/)/i.test(href))return;event.preventDefault();send("navigate",href)},true);addEventListener("error",event=>send("error",event.error?.stack||event.message));addEventListener("unhandledrejection",event=>send("error",event.reason?.stack||event.reason));addEventListener("securitypolicyviolation",event=>send("warn","Preview blocked "+(event.blockedURI||event.violatedDirective)+" by its network policy"));addEventListener("load",()=>{if(window.__BROWSER_IDE_ROUTE__.hash){const id=decodeURIComponent(window.__BROWSER_IDE_ROUTE__.hash.slice(1));document.getElementById(id)?.scrollIntoView()}send("ready",document.title||"Preview")},{once:true})})();</script>`;
  const head = /<head\b[^>]*>/i;
  if (head.test(html)) return html.replace(head, (value) => `${value}${policy}${bridge}`);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (value) => `${value}<head>${policy}${bridge}</head>`);
  return `<!doctype html><html><head>${policy}${bridge}</head><body>${html}</body></html>`;
}

function injectBundledOutput(html, output) {
  html = html.replace(/<script\b[^>]*\bdata-browser-ide-source=["'][^"']+["'][^>]*>[\s\S]*?<\/script\s*>/gi, "");
  const style = output.css ? `<style data-browser-ide-build>${String(output.css).replace(/<\/style/gi, "<\\/style")}</style>` : "";
  const script = `<script data-browser-ide-build>${String(output.javascript).replace(/<\/script/gi, "<\\/script")}</script>`;
  if (/<\/head\s*>/i.test(html)) html = html.replace(/<\/head\s*>/i, `${style}</head>`);
  const bodyEnd = html.toLowerCase().lastIndexOf("</body");
  if (bodyEnd >= 0) return `${html.slice(0, bodyEnd)}${script}${html.slice(bodyEnd)}`;
  return `${html}${style}${script}`;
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

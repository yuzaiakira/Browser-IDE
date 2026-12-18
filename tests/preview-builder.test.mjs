import assert from "node:assert/strict";
import test from "node:test";
import { buildPreviewDocument, getPreviewDiagnostics } from "../src/preview/preview-builder.js";
import { createProjectTemplate } from "../src/workspace/project-templates.js";

test("preview resolves nested local stylesheet and script references", () => {
  const entries = [
    { path: "site/index.html", kind: "file", content: "<html><head><link rel=\"stylesheet\" href=\"./styles.css\"></head><body><script src=\"./main.js\"></script></body></html>" },
    { path: "site/styles.css", kind: "file", content: "body { color: red; }" },
    { path: "site/main.js", kind: "file", content: "console.log('local');" }
  ];
  const html = buildPreviewDocument(entries, entries[0]);
  assert.match(html, /data-browser-ide-source="site\/styles\.css"/);
  assert.match(html, /body \{ color: red; \}/);
  assert.match(html, /data-browser-ide-source="site\/main\.js"/);
  assert.match(html, /console\.log\('local'\)/);
});

test("preview escapes closing tags in workspace CSS and JavaScript", () => {
  const entries = [
    { path: "index.html", kind: "file", content: "<html><head></head><body></body></html>" },
    { path: "src/styles.css", kind: "file", content: "x::after { content: '</style>'; }" },
    { path: "src/main.js", kind: "file", content: "const x = '</script>';" }
  ];
  const html = buildPreviewDocument(entries, entries[0]);
  assert.match(html, /<\\\/style/);
  assert.match(html, /<\\\/script/);
});

test("preview resolves nested local SVG assets and reports unsupported module imports", () => {
  const entries = [
    { path: "site/index.html", kind: "file", content: '<html><head><link rel="stylesheet" href="./styles/main.css"></head><body><img src="./icons/mark.svg"><script type="module" src="./main.js"></script></body></html>' },
    { path: "site/styles/main.css", kind: "file", content: 'body { background: url("../icons/mark.svg"); }' },
    { path: "site/icons/mark.svg", kind: "file", content: '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>' },
    { path: "site/main.js", kind: "file", content: 'import { value } from "./value.js"; console.log(value);' },
    { path: "site/value.js", kind: "file", content: "export const value = 1;" }
  ];
  const html = buildPreviewDocument(entries, entries[0]);
  assert.equal((html.match(/data:image\/svg\+xml;charset=utf-8/g) || []).length, 2);
  assert.match(html, /data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  assert.ok(getPreviewDiagnostics(entries, entries[0]).some((message) => /module imports are not bundled/.test(message)));
});

test("preview reports missing local HTML and CSS assets", () => {
  const entries = [
    { path: "site/index.html", kind: "file", content: '<html><head><link rel="stylesheet" href="./styles.css"></head><body><img src="./missing.svg"></body></html>' },
    { path: "site/styles.css", kind: "file", content: 'body { background: url("./missing-bg.svg"); }' }
  ];
  const diagnostics = getPreviewDiagnostics(entries, entries[0]);
  assert.ok(diagnostics.some((message) => /missing\.svg/.test(message)));
  assert.ok(diagnostics.some((message) => /missing-bg\.svg/.test(message)));
});

test("preview resolves declared package imports through a browser import map", () => {
  const entries = [
    ...createProjectTemplate("React Demo", "react"),
    { path: "src/other.js", kind: "file", content: 'import React from "react"; import { createRoot } from "react-dom/client";' }
  ];
  const html = buildPreviewDocument(entries, entries.find((entry) => entry.path === "index.html"));
  assert.match(html, /<script type="importmap">/);
  assert.match(html, /"react":"https:\/\/esm\.sh\/react@18\.3\.1"/);
  assert.match(html, /react-dom@18\.3\.1\/client\?external=react/);
  assert.ok(!getPreviewDiagnostics(entries, entries.find((entry) => entry.path === "index.html")).some((message) => /not declared/.test(message)));
});

test("bundled preview replaces local source modules and enforces a restricted preview policy", () => {
  const entries = [
    { path: "index.html", kind: "file", content: '<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="./src/main.jsx"></script></body></html>' },
    { path: "src/main.jsx", kind: "file", content: 'import App from "./App.jsx"; render(<App />);' },
    { path: "src/App.jsx", kind: "file", content: "export default function App() { return <h1>unbundled source</h1> }" }
  ];
  const html = buildPreviewDocument(entries, entries[0], { javascript: "document.body.dataset.built = 'true';", css: "body { color: red; }" });
  assert.match(html, /data-browser-ide-build/);
  assert.doesNotMatch(html, /<script type="module" data-browser-ide-build/, "the browser bundler emits an inline classic script because its output is an IIFE");
  assert.match(html, /document\.body\.dataset\.built/);
  assert.match(html, /body \{ color: red; \}/);
  assert.doesNotMatch(html, /unbundled source/);
  assert.match(html, /default-src 'none'/, "preview CSP denies unlisted sources by default");
  assert.match(html, /connect-src 'none'/, "preview scripts cannot send network requests");
  assert.doesNotMatch(html, /script-src 'unsafe-inline' https:\/\/esm\.sh/, "a compiled local bundle has no network script allowance");
  assert.doesNotMatch(html, /type="importmap"/, "a compiled local bundle does not retain external package import maps");
});

test("preview bridge carries a per-build nonce and reports the loaded page title", () => {
  const entries = [{ path: "index.html", kind: "file", content: "<!doctype html><title>Local page</title>" }];
  const html = buildPreviewDocument(entries, entries[0], null, "preview-token-42");
  assert.match(html, /nonce="preview-token-42"/);
  assert.match(html, /send\("ready",document\.title/);
  assert.match(html, /send\("navigate",href\)/, "local preview links are routed through the parent workspace resolver");
  assert.match(html, /event\.preventDefault\(\);send\("navigate",href\)/, "relative navigation does not leave the isolated preview frame");
});

test("preview bridge carries IDE-managed search and hash state and scrolls to the hash target", () => {
  const entries = [{ path: "index.html", kind: "file", content: '<!doctype html><h2 id="section">Section</h2>' }];
  const html = buildPreviewDocument(entries, entries[0], null, "route-nonce", { path: "index.html", search: "?view=compact", hash: "#section" });
  assert.match(html, /__BROWSER_IDE_ROUTE__=Object\.freeze\(\{"path":"index\.html","search":"\?view=compact","hash":"#section"\}\)/);
  assert.match(html, /document\.getElementById\(id\)\?\.scrollIntoView\(\)/);
  assert.match(html, /const href=anchor\.getAttribute\("href"\);if\(!href\|\|/);
});

test("bundled preview preserves framework runtime code containing HTML closing-tag text", () => {
  const entries = [{ path: "index.html", kind: "file", content: "<!doctype html><html><head></head><body><main></main></body></html>" }];
  const code = `const closingTag = "</body>"; const parser = /<\\/body>/i;`;
  const html = buildPreviewDocument(entries, entries[0], { javascript: code });
  assert.ok(html.includes(code));
  assert.match(html, /<\/script><\/body><\/html>$/);
});

test("bundled preview diagnostics accept local modules handled by the browser bundler", () => {
  const entries = [
    { path: "src/main.js", kind: "file", content: 'import App from "./App.js"; export default App;' },
    { path: "src/App.js", kind: "file", content: "export default 1;" }
  ];
  assert.ok(getPreviewDiagnostics(entries, entries[0]).some((message) => message.includes("not bundled")));
  assert.equal(getPreviewDiagnostics(entries, entries[0], { bundled: true }).some((message) => message.includes("not bundled")), false);
});

test("preview reports undeclared and invalid browser package dependencies", () => {
  const entries = [
    { path: "index.html", kind: "file", content: '<html><head></head><body><script type="module" src="./main.js"></script></body></html>' },
    { path: "main.js", kind: "file", content: 'import "missing-package";' },
    { path: "package.json", kind: "file", content: JSON.stringify({ dependencies: { "invalid-name": "workspace:*" } }) }
  ];
  const diagnostics = getPreviewDiagnostics(entries, entries[0]);
  assert.ok(diagnostics.some((message) => /not declared in package\.json/.test(message)));
  assert.ok(diagnostics.some((message) => /pinned version/.test(message)));
});

test("preview gives actionable diagnostics for Node.js built-in imports", () => {
  const entries = [
    { path: "index.html", kind: "file", content: '<!doctype html><script type="module" src="./main.js"></script>' },
    { path: "main.js", kind: "file", content: 'import { readFile } from "node:fs/promises"; console.log(readFile);' }
  ];
  assert.ok(getPreviewDiagnostics(entries, entries[0]).some((message) => message.includes('Node.js built-in module "fs/promises" is not supported')));
});

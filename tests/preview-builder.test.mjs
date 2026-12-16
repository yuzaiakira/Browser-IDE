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

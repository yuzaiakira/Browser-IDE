import assert from "node:assert/strict";
import test from "node:test";
import { resolveWorkspacePage } from "../src/preview/navigation.js";

const pages = [
  { path: "site/index.html", kind: "file" },
  { path: "site/pages/about.html", kind: "file" },
  { path: "site/contact/index.htm", kind: "file" },
  { path: "other.html", kind: "file" }
];

test("preview navigation resolves sibling, nested, root-relative, and extensionless workspace pages", () => {
  assert.equal(resolveWorkspacePage(pages, "site/index.html", "pages/about.html")?.path, "site/pages/about.html");
  assert.equal(resolveWorkspacePage(pages, "site/pages/about.html", "../contact")?.path, "site/contact/index.htm");
  assert.equal(resolveWorkspacePage(pages, "site/pages/about.html", "/other.html")?.path, "other.html");
  assert.equal(resolveWorkspacePage(pages, "site/index.html", "/site/")?.path, "site/index.html");
});

test("preview navigation rejects external, malformed, missing, and non-HTML destinations", () => {
  assert.equal(resolveWorkspacePage(pages, "site/index.html", "https://example.com/") , null);
  assert.equal(resolveWorkspacePage(pages, "site/index.html", "//example.com/") , null);
  assert.deepEqual(
    (({ path, search, hash }) => ({ path, search, hash }))(resolveWorkspacePage(pages, "site/index.html", "#section")),
    { path: "site/index.html", search: "", hash: "#section" }
  );
  assert.equal(resolveWorkspacePage([...pages, { path: "site/data.json", kind: "file" }], "site/index.html", "data.json"), null);
  assert.equal(resolveWorkspacePage(pages, "site/index.html", "missing.html"), null);
  assert.equal(resolveWorkspacePage(pages, "site/index.html", "%E0%A4%A"), null);
});

test("preview navigation returns search and hash for app-level history state", () => {
  assert.deepEqual(
    (({ path, search, hash }) => ({ path, search, hash }))(resolveWorkspacePage(pages, "site/index.html", "pages/about.html?tab=api#methods")),
    { path: "site/pages/about.html", search: "?tab=api", hash: "#methods" }
  );
});

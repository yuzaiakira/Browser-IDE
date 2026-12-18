import assert from "node:assert/strict";
import test from "node:test";
import { createPreviewController } from "../src/preview/preview-controller.js";

function createHarness({ bundle, entryPath = "src/main.js", buildPath = entryPath, entries = null, diagnostics = [] } = {}) {
  const state = {};
  const calls = { console: [], status: [], tabs: [], previews: [], builds: [], history: [] };
  const controller = createPreviewController({
    state,
    workspaceEntries: () => entries || [{ path: entryPath, kind: "file", content: "export default 1" }],
    previewBuildEntry: () => buildPath,
    buildPreviewDocument: (_entries, activeEntry, output, nonce) => `<html><head><title>Built</title></head><body data-path="${activeEntry?.path || ""}" data-nonce="${nonce}" data-output="${Boolean(output)}"></body></html>`,
    getPreviewDiagnostics: (_entries, _activeEntry, options) => { calls.diagnosticsOptions = options; return diagnostics; },
    setStatus: (...args) => calls.status.push(args),
    appendConsole: (...args) => calls.console.push(args),
    switchRightTab: (tab) => calls.tabs.push(tab),
    showPreview: (...args) => calls.previews.push(args),
    updateHistory: (history) => calls.history.push(history),
    uid: () => "preview-1",
    parseDocument: () => ({ title: "Built" }),
    loadBundler: async () => ({
      BrowserBundler: class {
        async bundle(options) {
          calls.builds.push(options);
          return bundle ? bundle(options) : { javascript: "", css: "", inputCount: 1, outputBytes: 2, warnings: [] };
        }
      }
    })
  });
  return { controller, state, calls };
}

test("preview controller builds, displays and reports the current workspace preview", async () => {
  const { controller, state, calls } = createHarness({ diagnostics: ["missing image"] });
  assert.equal(await controller.buildPreview({ path: "index.html" }), 0);
  assert.equal(state.previewNonce, "preview-1");
  assert.deepEqual(calls.tabs, ["preview"]);
  assert.deepEqual(calls.previews, [[
    '<html><head><title>Built</title></head><body data-path="index.html" data-nonce="preview-1" data-output="true"></body></html>',
    "Built",
    { path: "index.html", search: "", hash: "" }
  ]]);
  assert.deepEqual(calls.diagnosticsOptions, { bundled: true });
  assert.ok(calls.console.some(([message]) => message.includes("Built 1 modules")));
  assert.ok(calls.console.some(([message]) => message.includes("Preview warning: missing image")));
});

test("a newer preview build terminates and supersedes an older workspace build", async () => {
  let releaseFirst;
  const { controller, calls } = createHarness({ bundle: ({ signal, entryPath }) => {
    if (callsBuildCount() === 1) {
      return new Promise((resolve, reject) => {
        releaseFirst = resolve;
        signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
      });
    }
    return Promise.resolve({ javascript: entryPath, css: "", inputCount: 2, outputBytes: 4, warnings: [] });
  } });
  function callsBuildCount() { return calls.builds.length; }
  const oldBuild = controller.buildPreview({ path: "old.html" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const newBuild = controller.buildPreview({ path: "new.html" });
  assert.equal(await oldBuild, 1);
  assert.equal(await newBuild, 0);
  releaseFirst?.({ javascript: "stale", css: "", inputCount: 1, outputBytes: 1, warnings: [] });
  assert.equal(calls.previews.length, 1, "only the newest build updates the visible preview");
  assert.match(calls.previews[0][0], /data-output="true"/);
});

test("preview controller returns without starting a build when its run is already canceled", async () => {
  const { controller, calls } = createHarness();
  const abort = new AbortController();
  abort.abort();
  assert.equal(await controller.buildPreview({ path: "index.html" }, abort.signal), 1);
  assert.equal(calls.builds.length, 0);
  assert.equal(calls.previews.length, 0);
});

test("preview build failures are reported without replacing the current page", async () => {
  const { controller, calls } = createHarness({ bundle: async () => { throw new Error("compile failed"); } });
  assert.equal(await controller.buildPreview({ path: "index.html" }), 1);
  assert.equal(calls.previews.length, 0);
  assert.ok(calls.status.some(([message, level]) => message === "Preview build failed" && level === "error"));
  assert.ok(calls.console.some(([message, level]) => message.includes("compile failed") && level === "error"));
});

test("preview navigation resolves local pages and maintains back, forward, and branch history", async () => {
  const entries = [
    { path: "site/index.html", kind: "file", content: '<a href="pages/about.html">about</a>' },
    { path: "site/pages/about.html", kind: "file", content: '<a href="../contact">contact</a>' },
    { path: "site/contact/index.html", kind: "file", content: "contact page" },
    { path: "elsewhere.html", kind: "file", content: "separate page" },
    { path: "site/assets/icon.svg", kind: "file", content: "<svg/>" }
  ];
  const { controller, calls } = createHarness({ entries, buildPath: null, entryPath: "site/index.html" });
  await controller.buildPreview(entries[0]);
  assert.equal(await controller.navigate("pages/about.html"), true);
  assert.equal(await controller.navigate("../contact"), true, "extensionless folder links use its index.html");
  assert.equal(await controller.goBack(), true);
  assert.equal(calls.previews.at(-1)[0].includes('data-path="site/pages/about.html"'), true);
  assert.equal(await controller.goBack(), true);
  assert.equal(calls.previews.at(-1)[0].includes('data-path="site/index.html"'), true);
  assert.equal(await controller.goForward(), true);
  assert.equal(await controller.navigate("/elsewhere.html"), true, "root-relative links resolve from the project root");
  assert.equal(await controller.goForward(), false, "a new navigation drops the abandoned forward branch");
  assert.equal(await controller.navigate("https://example.com/"), false, "external destinations are not loaded as workspace pages");
  assert.deepEqual(calls.history.at(-1), { path: "elsewhere.html", search: "", hash: "", canGoBack: true, canGoForward: false });
});

test("query and hash navigations remain in preview history and survive back, forward, and refresh", async () => {
  const entries = [
    { path: "index.html", kind: "file", content: '<h1 id="section">Home</h1><a href="?mode=compact#section">route</a>' },
    { path: "about.html", kind: "file", content: '<h1 id="team">About</h1>' }
  ];
  const { controller, calls } = createHarness({ entries, buildPath: null, entryPath: "index.html" });
  await controller.buildPreview(entries[0]);
  assert.equal(await controller.navigate("?mode=compact#section"), true);
  assert.equal(calls.previews.at(-1)[2].search, "?mode=compact");
  assert.equal(calls.previews.at(-1)[2].hash, "#section");
  assert.equal(await controller.navigate("about.html?from=home#team"), true);
  assert.equal(await controller.goBack(), true);
  assert.equal(calls.previews.at(-1)[2].path, "index.html");
  assert.equal(calls.previews.at(-1)[2].search, "?mode=compact");
  assert.equal(await controller.goForward(), true);
  assert.equal(calls.previews.at(-1)[2].search, "?from=home");
  assert.equal(calls.previews.at(-1)[2].hash, "#team");
  await controller.refresh();
  assert.equal(calls.previews.at(-1)[2].hash, "#team", "refresh preserves the current route state");
});
